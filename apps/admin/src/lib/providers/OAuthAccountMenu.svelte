<script lang="ts">
  // The "⋯" menu of a subscription account — the same list in the providers table row and
  // on the account home page. Frequent actions (test, enable) sit outside it; everything
  // rare or destructive is here, destructive last.
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';
  import type { OAuthAccount, OAuthProviderStatus, OAuthQuotaSnapshot } from '$lib/api/oauth.js';
  import type OAuthAccountDialogs from './OAuthAccountDialogs.svelte';
  import { activeCodexQuota, canUseCodexResetCredit, usageLimitStatus } from './quota';
  import { codexWeeklyUsedPercent, CODEX_RESET_MIN_WEEKLY_USED_PERCENT } from './quota';

  let {
    provider,
    account,
    quota: rawQuota,
    dialogs,
    class: panelClass = 'w-56',
  }: {
    provider: OAuthProviderStatus;
    account: OAuthAccount;
    quota: OAuthQuotaSnapshot | undefined;
    dialogs: OAuthAccountDialogs | undefined;
    class?: string;
  } = $props();

  const isCodex = $derived(provider.id === 'openai-codex');
  const quota = $derived(isCodex ? activeCodexQuota(rawQuota) : rawQuota);
  const codexCredits = $derived(isCodex ? (quota?.resetCredits ?? null) : null);
  const retryable = $derived(usageLimitStatus(quota, isCodex, () => '')?.retryable === true);

  function resetCreditTitle(): string {
    const weekly = codexWeeklyUsedPercent(quota);
    if (codexCredits == null) return $t('Reset-credit count unavailable');
    if (codexCredits <= 0) return $t('No reset credits available');
    if (
      quota?.rateLimitReachedType != null &&
      quota.rateLimitReachedType !== 'rate_limit_reached'
    ) {
      return $t('This limit cannot be restored with a Codex reset credit');
    }
    if (weekly == null) return $t('Weekly quota snapshot unavailable');
    if (weekly < CODEX_RESET_MIN_WEEKLY_USED_PERCENT) {
      return $t('Weekly usage must reach 90% before reset credits can be used');
    }
    return $t('Consume one credit to restore the rate-limit window');
  }
</script>

<details data-testid="provider-actions" class="menu">
  <summary class="menu-trigger" use:tooltip={$t('More actions')}>
    <span aria-hidden="true">⋯</span>
    <span class="sr-only">{$t('More actions')}</span>
  </summary>
  <div class="menu-panel {panelClass}">
    <button
      type="button"
      class="menu-item"
      onclick={() => dialogs?.manage(provider, account.account)}>{$t('Manage')}</button
    >
    {#if retryable && isCodex}
      <button
        type="button"
        class="menu-item"
        disabled={dialogs?.isRetrying(provider.id, account.account) === true}
        title={$t('Clear Helm local cooldown and try this account again')}
        onclick={() => dialogs?.retry(provider.id, account.account)}
        >{dialogs?.isRetrying(provider.id, account.account) === true
          ? $t('Retrying…')
          : $t('Retry account')}</button
      >
    {/if}
    {#if isCodex}
      <button
        type="button"
        class="menu-item"
        disabled={!canUseCodexResetCredit(quota, codexCredits)}
        title={resetCreditTitle()}
        onclick={() => dialogs?.resetCodex(provider.id, account, quota)}
        >{codexCredits != null && codexCredits > 0
          ? $t('Reset limit ({n})', { n: codexCredits })
          : $t('Reset limit')}</button
      >
    {/if}
    {#if provider.id === 'anthropic'}
      <button
        type="button"
        class="menu-item"
        disabled={dialogs?.isBusy() === true}
        onclick={() => dialogs?.resetAnthropic(account.account)}
        >{dialogs?.anthropicResetAction(
          account.account,
        )}{#if dialogs?.anthropicResetMeta(account.account)}
          <span class="text-xs opacity-80" data-testid="anthropic-reset-meta"
            >({dialogs.anthropicResetMeta(account.account)})</span
          >{/if}</button
      >
    {/if}
    <button
      type="button"
      class="menu-item-danger"
      disabled={dialogs?.isDisconnecting() === true}
      onclick={() => dialogs?.disconnect(provider.id, account.account)}>{$t('Disconnect')}</button
    >
  </div>
</details>
