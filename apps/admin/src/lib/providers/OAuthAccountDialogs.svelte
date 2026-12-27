<script lang="ts">
  // The dialogs and confirmed actions of subscription accounts, shared by the providers
  // list and the account home page. It renders nothing by itself: a page mounts ONE
  // instance outside any table (a fixed dialog nested in a container-query frame would
  // be positioned against the frame) and calls the exported methods from its row menus.
  // Every irreversible action (disconnect, spending a reset credit) still goes through
  // its own confirmation dialog, exactly as before.
  import { agyProvider, type AgyConnections } from './agy.svelte';
  import { Modal, Checkbox } from '@helm/ui';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { errorText } from '$lib/errors';
  import { locale, t } from '$lib/i18n';
  import { formatDate, formatTimestamp } from '$lib/format';
  import { type ResetKind, resetKind, summarizeResetGrants } from '$lib/anthropic-reset-kinds';
  import {
    consumeAnthropicReset,
    consumeCodexResetCredit,
    getAnthropicResetStatus,
    logoutOAuth,
    resetUsageLimit,
    setAccountSchedule,
    type OAuthAccount,
    type OAuthProviderStatus,
    type OAuthQuotaSnapshot,
  } from '$lib/api/oauth.js';
  import {
    type AnthropicResetGrant,
    type AnthropicResetStatus,
    usableAnthropicResetGrant,
  } from '@helm/shared';
  import ConnectProviderDialog from '$lib/components/ConnectProviderDialog.svelte';
  import ManageAccountDialog from '$lib/components/ManageAccountDialog.svelte';
  import TestAccountDialog from '$lib/components/TestAccountDialog.svelte';
  import { untrack } from 'svelte';
  import { canUseCodexResetCredit } from './quota';

  let {
    providers,
    agy,
    quotaFor,
    onchanged,
    ondisconnected,
    onerror,
    onnotice,
  }: {
    providers: OAuthProviderStatus[];
    agy?: AgyConnections;
    /** The account's quota snapshot as the page shows it (Codex: without retired limits). */
    quotaFor: (providerId: string, account: string) => OAuthQuotaSnapshot | undefined;
    /** Something was saved: the page reloads its data. */
    onchanged: () => void | Promise<void>;
    /** After a disconnect; defaults to `onchanged`. (The account page leaves instead of reloading.) */
    ondisconnected?: () => void | Promise<void>;
    onerror: (message: string | null) => void;
    onnotice: (message: string | null) => void;
  } = $props();

  type ManageSection = 'models' | 'proxy' | 'schedule' | 'timezone';

  const keyOf = (providerId: string, account: string): string => `${providerId}/${account}`;

  let showConnect = $state(false);
  let reconnecting = $state<{ providerId: string; account: string } | null>(null);
  let managing = $state<{
    providerId: string;
    providerName: string;
    account: string;
    section: ManageSection;
  } | null>(null);
  // The account whose connectivity-test dialog is open. Carries the account's chat
  // models; media creates are paid, non-streaming operations and must never be
  // triggered by this short-message test.
  let testing = $state<{
    providerId: string;
    providerName: string;
    account: string;
    models: string[];
  } | null>(null);
  let confirming = $state<{ providerId: string; account: string } | null>(null);
  let disconnecting = $state(false);
  // Accounts whose local retry click is in flight — clears Helm's local auto-park
  // cooldown (#291). Upstream 5h/7d windows are not operator-resettable.
  let retrying = $state<Record<string, boolean>>({});
  // The Codex account whose "Reset limit" consume awaits confirmation. A reset spends a
  // scarce, irreversible credit AND restores the WHOLE upstream ChatGPT account, so it is
  // never fired on a single click. `autoReset` pre-fills the opt-in checkbox.
  let confirmingReset = $state<{
    providerId: string;
    account: string;
    credits: number;
    autoReset: boolean;
    creditId?: string;
    creditTitle?: string;
    idempotencyKey: string;
  } | null>(null);
  let confirmingAnthropicReset = $state<{
    account: string;
    status: AnthropicResetStatus;
    grant: AnthropicResetGrant;
  } | null>(null);
  // Cached read-only Claude grant status keeps the reset action informative without
  // changing the consume boundary: the POST still only runs from the confirmation modal.
  let anthropicResetStatusByAccount = $state<Record<string, AnthropicResetStatus>>({});
  const anthropicResetRequests = new Set<string>();
  let resettingLimit = $state(false);

  $effect(() => {
    const anthropicAccounts = providers
      .filter((provider) => provider.id === 'anthropic')
      .flatMap((provider) => provider.accounts.map((account) => account.account));
    untrack(() => {
      for (const account of anthropicAccounts) {
        const key = keyOf('anthropic', account);
        if (anthropicResetRequests.has(key)) continue;
        anthropicResetRequests.add(key);
        void Promise.resolve()
          .then(() => getAnthropicResetStatus(account))
          .then((status) => {
            if (status) anthropicResetStatusByAccount[key] = status;
          })
          .catch(() => {
            anthropicResetRequests.delete(key);
          });
      }
    });
  });

  // What each kind of Claude reset restores, in the user's words.
  const RESET_KIND_ACTION: Record<ResetKind, string> = {
    week: 'Reset weekly limit',
    fable: 'Reset Fable allowance',
    other: 'Reset Claude usage',
  };
  const RESET_KIND_EFFECT: Record<ResetKind, string> = {
    week: 'Resets the whole 7-day limit for this Claude account.',
    fable:
      'Refills the Fable allowance and gives back what Fable used of the weekly limit. It does not reset the whole week.',
    other: 'Restores the Claude limits listed below.',
  };

  function resetRequestId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `reset-${Date.now().toString(36)}`;
  }

  // ── Reads for the menus ────────────────────────────────────────────────────────
  export function anthropicSummary(account: string) {
    const status = anthropicResetStatusByAccount[keyOf('anthropic', account)];
    return status ? summarizeResetGrants(status, Date.now()) : null;
  }
  export function anthropicResetMeta(account: string): string {
    const next = anthropicSummary(account)?.next;
    if (!next) return '';
    return `${$t('{n} resets remaining', { n: next.left })} · ${$t('Expires')}: ${formatDate(next.endsAt, $locale)}`;
  }
  export function anthropicResetAction(account: string): string {
    return $t(RESET_KIND_ACTION[anthropicSummary(account)?.next?.kind ?? 'other']);
  }
  export function isRetrying(providerId: string, account: string): boolean {
    return retrying[keyOf(providerId, account)] === true;
  }
  export function isBusy(): boolean {
    return resettingLimit;
  }
  export function isDisconnecting(): boolean {
    return disconnecting;
  }

  // ── Openers ────────────────────────────────────────────────────────────────────
  export function connect(): void {
    reconnecting = null;
    showConnect = true;
  }
  export function reconnect(providerId: string, account: string): void {
    reconnecting = { providerId, account };
    showConnect = true;
  }
  export function test(provider: OAuthProviderStatus, account: OAuthAccount): void {
    const isMedia = (model: string) =>
      model === 'grok-imagine-image' ||
      model === 'grok-imagine-image-quality' ||
      model === 'grok-imagine-video-1.5-preview' ||
      model === 'grok-imagine-video';
    testing = {
      providerId: provider.id,
      providerName: provider.name,
      account: account.account,
      models: account.models.filter((model) => !isMedia(model)),
    };
  }
  export function manage(
    provider: { id: string; name: string },
    account: string,
    section: ManageSection = 'models',
  ): void {
    managing = { providerId: provider.id, providerName: provider.name, account, section };
  }
  export function disconnect(providerId: string, account: string): void {
    confirming = { providerId, account };
  }
  export function resetCodex(
    providerId: string,
    account: OAuthAccount,
    quota: OAuthQuotaSnapshot | undefined,
  ): void {
    const credit = quota?.resetCreditDetails?.find(
      (item) => item.status === 'available' && item.resetType === 'codexRateLimits',
    );
    confirmingReset = {
      providerId,
      account: account.account,
      credits: quota?.resetCredits ?? 0,
      autoReset: account.autoReset ?? false,
      ...(credit?.id ? { creditId: credit.id } : {}),
      ...(credit?.title ? { creditTitle: credit.title } : {}),
      idempotencyKey: resetRequestId(),
    };
  }

  // ── Actions ────────────────────────────────────────────────────────────────────
  // "Retry account": clear Helm's local auto-park cooldown so the account rejoins the
  // pool on the next request. Cooldown-only — upstream quota windows and the operator's
  // schedulable park are untouched.
  export async function retry(providerId: string, account: string): Promise<void> {
    const k = keyOf(providerId, account);
    retrying = { ...retrying, [k]: true };
    onerror(null);
    try {
      await resetUsageLimit(providerId, account);
      await onchanged();
    } catch (e) {
      onerror(errorText(e, $t('Failed to retry account')));
    } finally {
      retrying = { ...retrying, [k]: false };
    }
  }

  // "Reset limit" (Codex only): consume one rate-limit reset credit AFTER explicit
  // confirmation. FAIL-CLOSED on the server, so a rejection means the reset did NOT
  // happen — surface it as an error.
  async function confirmResetLimit(): Promise<void> {
    if (!confirmingReset) return;
    const { providerId, account, autoReset, creditId, idempotencyKey } = confirmingReset;
    resettingLimit = true;
    onerror(null);
    onnotice(null);
    try {
      if (!canUseCodexResetCredit(quotaFor(providerId, account), confirmingReset.credits)) {
        onerror($t('Reset limit requires weekly usage of at least 90%'));
        return;
      }
      const result = await consumeCodexResetCredit(providerId, account, {
        ...(creditId === undefined ? {} : { creditId }),
        idempotencyKey,
      });
      if (result.outcome === 'nothingToReset') {
        onerror($t('No rate-limit window needed resetting'));
        return;
      }
      if (result.outcome === 'noCredit') {
        onerror($t('No reset credits available'));
        confirmingReset = null;
        await onchanged();
        return;
      }
      if (result.outcome !== 'reset' && result.outcome !== 'alreadyRedeemed') {
        onerror($t('Unexpected reset-credit outcome'));
        return;
      }
      // Persist the auto-reset opt-in only after the scarce reset-credit consume
      // succeeds. A failed manual reset must not silently enable future auto-spends.
      try {
        await setAccountSchedule(providerId, account, { autoReset });
      } catch {
        /* non-fatal: the manual reset is the primary action */
      }
      confirmingReset = null;
      await onchanged();
      onnotice(
        result.outcome === 'alreadyRedeemed'
          ? $t('Reset completed successfully')
          : result.windowsReset != null
            ? $t('Reset {n} window(s)', { n: result.windowsReset })
            : $t('Reset limit consumed'),
      );
    } catch (e) {
      onerror(errorText(e, $t('Failed to reset limit')));
    } finally {
      resettingLimit = false;
    }
  }

  export async function resetAnthropic(account: string): Promise<void> {
    try {
      const status = await getAnthropicResetStatus(account);
      anthropicResetStatusByAccount[keyOf('anthropic', account)] = status;
      const grant = usableAnthropicResetGrant(status, Date.now());
      if (!grant)
        throw new Error(
          status.pending
            ? $t('A previous Claude reset is still unconfirmed')
            : $t('No Claude reset is currently available'),
        );
      confirmingAnthropicReset = { account, status, grant };
    } catch (e) {
      onerror(errorText(e, $t('Failed to read Claude reset status')));
    }
  }
  async function confirmAnthropicReset(): Promise<void> {
    if (!confirmingAnthropicReset) return;
    resettingLimit = true;
    onerror(null);
    try {
      const { account, grant } = confirmingAnthropicReset;
      const result = await consumeAnthropicReset({
        account,
        grantId: grant.id,
        expectedResetsLeft: grant.resets_left,
      });
      confirmingAnthropicReset = null;
      if (result.status) anthropicResetStatusByAccount[keyOf('anthropic', account)] = result.status;
      if (result.result === 'unknown')
        throw new Error($t('Claude reset outcome is unconfirmed; refresh usage before retrying'));
      await onchanged();
      onnotice(
        result.result === 'reset' ? $t('Claude usage reset') : $t('Claude reset was not applied'),
      );
    } catch (e) {
      onerror(errorText(e, $t('Failed to reset Claude usage')));
    } finally {
      resettingLimit = false;
    }
  }

  async function confirmDisconnect(): Promise<void> {
    if (!confirming) return;
    onerror(null);
    disconnecting = true;
    try {
      if (confirming.providerId === 'agy' && agy) {
        await agy.disconnect(confirming.account);
        confirming = null;
        return;
      }
      await logoutOAuth(confirming.providerId, confirming.account);
      confirming = null;
      await (ondisconnected ?? onchanged)();
    } catch (e) {
      onerror(errorText(e, $t('Failed to disconnect')));
    } finally {
      disconnecting = false;
    }
  }

  function providerName(id: string): string {
    if (id === 'agy') return agyProvider.name;
    return providers.find((p) => p.id === id)?.name ?? id;
  }
</script>

{#if showConnect}
  <ConnectProviderDialog
    providers={agy?.configured && !reconnecting ? [...providers, agyProvider] : providers}
    {agy}
    reconnect={reconnecting}
    onconnected={() => {
      showConnect = false;
      reconnecting = null;
      void onchanged();
    }}
    onclose={() => {
      reconnecting = null;
      showConnect = false;
    }}
  />
{/if}

{#if managing}
  <ManageAccountDialog
    providerId={managing.providerId}
    providerName={managing.providerName}
    account={managing.account}
    initialSection={managing.section}
    onsaved={() => {
      managing = null;
      void onchanged();
    }}
    onclose={() => (managing = null)}
  />
{/if}

{#if testing}
  <TestAccountDialog
    provider={testing.providerId}
    providerName={testing.providerName}
    account={testing.account}
    models={testing.models}
    onclose={() => (testing = null)}
  />
{/if}

{#if confirming}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Confirm disconnect')}
    onclose={() => {
      if (!disconnecting) confirming = null;
    }}
  >
    <h2 class="section-header">{$t('Confirm disconnect')}</h2>
    <p class="mt-3 text-body text-ink-body">
      {$t('Disconnect')}
      <code class="font-mono text-ink-strong"
        >{confirming.providerId === 'agy' && !$accountPrivacy
          ? agy?.accounts.find((a) => a.slot === confirming?.account)?.name
          : displayAccount($accountPrivacy, confirming.providerId, confirming.account)}</code
      >
      {$t('from')}
      {providerName(confirming.providerId)}{$t('? Helm will forget its stored tokens.')}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        disabled={disconnecting}
        onclick={() => (confirming = null)}>{$t('Cancel')}</button
      >
      <button type="button" class="btn-danger" disabled={disconnecting} onclick={confirmDisconnect}
        >{disconnecting ? $t('Disconnecting…') : $t('Disconnect')}</button
      >
    </div>
  </Modal>
{/if}

{#if confirmingReset}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Confirm reset limit')}
    onclose={() => {
      if (!resettingLimit) confirmingReset = null;
    }}
  >
    <h2 class="section-header">{$t('Confirm reset limit')}</h2>
    <p class="mt-3 text-body text-ink-body">
      {$t('Consume one of {n} reset credits for', { n: confirmingReset.credits })}
      <code class="font-mono text-ink-strong"
        >{displayAccount(
          $accountPrivacy,
          confirmingReset.providerId,
          confirmingReset.account,
        )}</code
      >?
    </p>
    <p class="mt-2 text-body text-ink-muted">
      {$t(
        'This restores the rate-limit window for the entire ChatGPT account. Any other connected account using the same ChatGPT login will also be reset.',
      )}
    </p>
    {#if confirmingReset.creditTitle}
      <p class="mt-2 text-body font-medium text-ink-body">{confirmingReset.creditTitle}</p>
    {/if}
    <label class="checkbox-field mt-4" data-testid="reset-auto-reset-toggle">
      <Checkbox bind:checked={confirmingReset.autoReset} />
      <span class="text-body text-ink-body"
        >{$t('Also auto-reset this account in the future (at most once per hour)')}</span
      >
    </label>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        disabled={resettingLimit}
        onclick={() => (confirmingReset = null)}>{$t('Cancel')}</button
      >
      <button
        type="button"
        class="btn-primary"
        disabled={resettingLimit}
        onclick={confirmResetLimit}>{resettingLimit ? $t('Resetting…') : $t('Reset limit')}</button
      >
    </div>
  </Modal>
{/if}

{#if confirmingAnthropicReset}
  <Modal
    closeLabel={$t('Close')}
    label={$t('Confirm {action}', {
      action: $t(RESET_KIND_ACTION[resetKind(confirmingAnthropicReset.grant)]),
    })}
    dismissible={false}
    onclose={() => {
      if (!resettingLimit) confirmingAnthropicReset = null;
    }}
  >
    <h2 class="section-header">
      {$t('Confirm {action}', {
        action: $t(RESET_KIND_ACTION[resetKind(confirmingAnthropicReset.grant)]),
      })}
    </h2>
    <p class="mt-3 text-body text-ink-body">
      {$t('Use one Claude reset for')}
      <code class="font-mono text-ink-strong"
        >{displayAccount($accountPrivacy, 'anthropic', confirmingAnthropicReset.account)}</code
      >?
    </p>
    <p class="mt-2 text-body text-ink-body" data-testid="anthropic-reset-effect">
      {$t(RESET_KIND_EFFECT[resetKind(confirmingAnthropicReset.grant)])}
    </p>
    <p class="mt-2 text-body text-ink-muted">
      {confirmingAnthropicReset.grant.label ?? confirmingAnthropicReset.grant.id}; {$t(
        '{n} resets remaining',
        { n: confirmingAnthropicReset.grant.resets_left },
      )}
    </p>
    <p class="mt-2 text-body text-ink-muted">
      {$t('Scope')}: {confirmingAnthropicReset.grant.clears.join(', ')} · {$t('Expires')}: {formatTimestamp(
        confirmingAnthropicReset.grant.ends_at,
        $locale,
      )}
    </p>
    <p class="mt-2 text-body text-ink-muted">
      {$t('Claude reset affects every connected token in the same Claude organization')}
    </p>
    {#if confirmingAnthropicReset.status.cooldown_until}<p class="mt-2 text-body text-ink-muted">
        {$t('Claude reset is currently cooling down')}
      </p>{/if}
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        disabled={resettingLimit}
        onclick={() => (confirmingAnthropicReset = null)}>{$t('Cancel')}</button
      ><button
        type="button"
        class="btn-primary"
        disabled={resettingLimit}
        onclick={confirmAnthropicReset}
        >{resettingLimit
          ? $t('Resetting…')
          : $t(RESET_KIND_ACTION[resetKind(confirmingAnthropicReset.grant)])}</button
      >
    </div>
  </Modal>
{/if}
