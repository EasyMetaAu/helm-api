<script lang="ts">
  import { errorText } from '$lib/errors';
  import { Modal, Checkbox, Select } from '@helm/ui';
  import { PROXY_TYPE_OPTIONS } from '$lib/select-options';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { onDestroy, onMount, untrack } from 'svelte';
  import {
    type AccountProxyInput,
    completeManualPaste,
    type OAuthProviderStatus,
    pollDeviceCode,
    type ProxyType,
    startDeviceCode,
    startManualPaste,
  } from '$lib/api/oauth.js';
  import type { AgyConnections } from '$lib/providers/agy.svelte';
  import { t } from '$lib/i18n';

  // Connect-subscription dialog (issue #38). Mirrors CreateKeyDialog's shape so the
  // OAuth flow feels native to the admin UI. Pick a provider + an account label,
  // then run the provider's flow: manual_paste (Claude / Codex — open sign-in,
  // paste the redirect URL) or device_code (Copilot — show a code, poll). You can
  // connect several accounts per provider; each is keyed by its label.
  let {
    providers,
    agy,
    reconnect,
    onconnected,
    onclose,
  }: {
    providers: OAuthProviderStatus[];
    agy?: AgyConnections;
    reconnect?: { providerId: string; account: string } | null;
    onconnected: () => void;
    onclose: () => void;
  } = $props();

  let providerId = $state<string>(untrack(() => reconnect?.providerId ?? providers[0]?.id ?? ''));
  let account = $state<string>(untrack(() => reconnect?.account ?? ''));
  let enterprise = $state<string>('');
  let error = $state<string | null>(null);
  let busy = $state<boolean>(false);
  let step = $state<'form' | 'manual' | 'device'>('form');
  let deviceStatus = $state<'waiting' | 'expired' | 'denied' | 'failed'>('waiting');

  // flow state
  let sessionId = $state<string>('');
  let authorizeUrl = $state<string>('');
  let paste = $state<string>('');
  let userCode = $state<string>('');
  let verificationUri = $state<string>('');

  // Optional egress proxy entered up-front (issue #38). Pinned to the login session
  // server-side so the VERY FIRST network call of the flow — and the persisted
  // account — already egress through it, never the operator's real IP. Off ⇒ direct.
  let timezone = $state('');
  let useProxy = $state<boolean>(false);
  let proxyType = $state<ProxyType>('http');
  let proxyHost = $state<string>('');
  let proxyPort = $state<string>('');
  let proxyUser = $state<string>('');
  let proxyPass = $state<string>('');

  let closed = false;
  let pendingWindow: Window | null = null;

  function closePendingWindow(): void {
    pendingWindow?.close();
    pendingWindow = null;
  }

  function openSignIn(url: string): void {
    if (pendingWindow && !pendingWindow.closed) {
      pendingWindow.location.replace(url);
      pendingWindow = null;
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  onDestroy(() => {
    closed = true;
    closePendingWindow();
    sessionId = '';
  });

  onMount(() => {
    if (reconnect) void start();
  });

  // Build the AccountProxyInput from the form, or null when proxy is off. Returns
  // `false` when ON but the host/port are invalid (caller surfaces an error and
  // aborts BEFORE any network call — fail-closed, no silent real-IP fallback).
  function buildProxy(): AccountProxyInput | null | false {
    if (!useProxy) return null;
    const port = Number(proxyPort);
    if (!proxyHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) return false;
    return {
      type: proxyType,
      host: proxyHost.trim(),
      port,
      ...(proxyUser.trim() ? { username: proxyUser.trim() } : {}),
      ...(proxyPass ? { password: proxyPass } : {}),
    };
  }

  let selected = $derived(providers.find((p) => p.id === providerId));

  // Anthropic's manual-paste flow lands on a hosted console page that SHOWS the auth
  // code to copy (no dead-localhost redirect), so its copy/paste wording differs from
  // the other manual-paste provider (Codex), which still pastes a redirect URL.
  let isAnthropic = $derived(providerId === 'anthropic');
  let isAgy = $derived(providerId === 'agy');
  // Bind the code to the exact worker that issued this challenge, even after a refresh.
  let loginSlot = $state('');
  let duplicate = $derived(isAgy && agy?.accounts.some((a) => a.name === account.trim()));
  let isXai = $derived(providerId === 'xai');

  // Suggest a unique label for the chosen provider: first is "default", then
  // account-2, account-3… (used when the operator leaves the field blank).
  let suggestion = $derived.by(() => {
    const used = new Set(
      isAgy ? agy?.accounts.map((a) => a.name) : selected?.accounts.map((a) => a.account),
    );
    if (!used.has('default')) return 'default';
    let i = 2;
    while (used.has(`account-${i}`)) i += 1;
    return `account-${i}`;
  });

  function msg(e: unknown): string {
    return errorText(e, String(e));
  }

  function oauthErrorCode(e: unknown): unknown {
    return typeof e === 'object' && e !== null ? Reflect.get(e, 'code') : undefined;
  }

  function resetDeviceFlow(): void {
    // Invalidating the id also stops any old async polling loop at its next boundary.
    sessionId = '';
    userCode = '';
    verificationUri = '';
    deviceStatus = 'waiting';
    error = null;
    step = 'form';
  }

  function close(): void {
    closed = true;
    closePendingWindow();
    sessionId = '';
    onclose();
  }

  async function start(): Promise<void> {
    if (busy || closed) return;
    error = null;
    if (isAgy && (!agy?.free || duplicate)) return;
    const proxy = isAgy ? null : buildProxy();
    if (proxy === false) {
      error = $t('Enter a proxy host and a port between 1 and 65535.');
      return;
    }
    busy = true;
    // Reserve the tab before awaiting the gateway, while the click still has activation.
    if (reconnect) {
      pendingWindow = window.open('about:blank', '_blank');
      if (pendingWindow) pendingWindow.opener = null;
    }
    const acct = reconnect?.account ?? (account.trim() || suggestion);
    const bindOptions: [timezone?: string, createOnly?: boolean] = reconnect
      ? timezone.trim()
        ? [timezone.trim()]
        : []
      : [timezone.trim() || undefined, true];
    try {
      if (isAgy && agy?.free) {
        loginSlot = agy.free;
        const flow = await agy.start(loginSlot);
        if (closed) return;
        sessionId = flow.challenge;
        authorizeUrl = flow.url;
        account = acct;
        step = 'manual';
        window.open(authorizeUrl, '_blank', 'noopener,noreferrer');
      } else if (selected?.flow === 'manual_paste') {
        const s = await startManualPaste(providerId, proxy ?? undefined, acct, ...bindOptions);
        if (closed) return;
        sessionId = s.sessionId;
        authorizeUrl = s.authorizeUrl;
        account = acct;
        step = 'manual';
        openSignIn(s.authorizeUrl);
      } else {
        const s = await startDeviceCode(
          providerId,
          enterprise.trim() || undefined,
          proxy ?? undefined,
          acct,
          ...bindOptions,
        );
        if (closed) return;
        sessionId = s.sessionId;
        userCode = s.userCode;
        verificationUri = s.verificationUri;
        account = acct;
        step = 'device';
        deviceStatus = 'waiting';
        openSignIn(s.verificationUri);
        // Convert the server-clock absolute expiry into a browser-clock deadline.
        // This remains correct when the browser and gateway clocks differ.
        const ttlMs = Math.max(0, s.expiresAt - s.serverNowMs);
        void poll(s.sessionId, s.intervalMs, Date.now() + ttlMs);
      }
    } catch (e) {
      closePendingWindow();
      if (!closed) error = isAgy ? $t('Authorization failed. Start again to retry.') : msg(e);
      if (isAgy && !closed) void agy?.load();
    } finally {
      busy = false;
    }
  }

  async function finishManual(): Promise<void> {
    error = null;
    busy = true;
    try {
      if (isAgy && agy) {
        const code = paste.trim();
        paste = '';
        await agy.bind(loginSlot, sessionId, code, account);
        onclose();
        return;
      }
      await completeManualPaste(providerId, { sessionId, redirectInput: paste.trim(), account });
      onconnected();
      onclose();
    } catch (e) {
      if (isAgy) {
        step = 'form';
        error = $t('Authorization failed. Start again to retry.');
        if (!closed) void agy?.load();
      } else error = msg(e);
    } finally {
      busy = false;
    }
  }

  async function poll(sid: string, initialDelayMs: number, expiresAt: number): Promise<void> {
    let delayMs = initialDelayMs;
    while (step === 'device' && sessionId === sid) {
      const remainingMs = expiresAt - Date.now();
      if (remainingMs <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(delayMs, remainingMs)));
      if (step !== 'device' || sessionId !== sid) break;
      if (Date.now() >= expiresAt) break;
      try {
        const { status } = await pollDeviceCode(providerId, { sessionId: sid, account });
        if (closed || sessionId !== sid) return;
        if (status === 'done') {
          onconnected();
          close();
          break;
        }
        if (status === 'slow_down') delayMs += 5000;
      } catch (e) {
        const detail = msg(e);
        const code = oauthErrorCode(e);
        if (code === 'device_authorization_denied') {
          error = null;
          deviceStatus = 'denied';
        } else if (code === 'device_code_expired') {
          error = null;
          deviceStatus = 'expired';
        } else {
          error = detail;
          deviceStatus = 'failed';
        }
        break;
      }
    }
    if (step === 'device' && sessionId === sid && deviceStatus === 'waiting') {
      deviceStatus = 'expired';
    }
  }
</script>

{#snippet header()}
  <h2 class="section-header">
    {reconnect ? $t('Reconnect subscription') : $t('Connect a subscription')}
  </h2>

  {#if error}
    <p class="alert-error mt-2" role="alert">{$accountPrivacy ? $t('Failed') : error}</p>
  {/if}

  {#if reconnect}
    <p class="mt-2 text-body text-ink-body">
      {selected?.name} · <code>{displayAccount($accountPrivacy, providerId, account)}</code>
    </p>
  {/if}
{/snippet}

<!-- The buttons of the current step stay put while the form above scrolls. -->
{#snippet footer()}
  {#if step === 'form'}
    <div class="flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={close}>{$t('Cancel')}</button>
      <button
        type="button"
        class="btn-primary"
        disabled={busy || !providerId || (isAgy && (!agy?.free || duplicate))}
        onclick={start}
      >
        {busy ? $t('Starting…') : $t('Start sign-in')}
      </button>
    </div>
  {:else if step === 'manual'}
    <div class="flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={close}>{$t('Cancel')}</button>
      <button
        type="button"
        class="btn-success"
        disabled={busy || !paste.trim()}
        onclick={finishManual}
      >
        {busy ? $t('Finishing…') : $t('Finish')}
      </button>
    </div>
  {:else}
    <div class="flex items-center justify-between gap-3">
      {#if deviceStatus === 'waiting'}
        <span class="inline-flex items-center gap-2 text-caption text-ink-muted" role="status">
          <span class="h-2 w-2 animate-pulse rounded-full bg-blue-500"></span>
          {$t('Waiting for authorization…')}
        </span>
        <button type="button" class="btn-secondary" onclick={close}>{$t('Cancel')}</button>
      {:else}
        <span class="flex-1 text-caption text-danger-fg" role="alert">
          {deviceStatus === 'expired'
            ? $t('This device code has expired.')
            : deviceStatus === 'denied'
              ? $t('Authorization was denied.')
              : $t('Authorization failed. Start again to retry.')}
        </span>
        <button type="button" class="btn-primary shrink-0" onclick={resetDeviceFlow}>
          {$t('Start again')}
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

<Modal
  closeLabel={$t('Close')}
  label={reconnect ? $t('Reconnect subscription') : $t('Connect a subscription')}
  onclose={close}
  fit
  {header}
  {footer}
>
  {#if step === 'form'}
    {#if !reconnect}
      <div class="mt-3 flex flex-col gap-3">
        <label class="flex flex-col gap-1 text-body">
          <span class="field-label">{$t('Provider')}</span>
          <Select
            disabled={busy}
            bind:value={providerId}
            fullWidth
            aria-label={$t('Provider')}
            options={providers.map((p) => ({ value: p.id, label: p.name }))}
          />
          <span class="field-help">
            {#if selected?.flow !== 'manual_paste'}
              {isXai
                ? $t('Authorize xAI with a one-time device code.')
                : $t('Enter a one-time device code on GitHub to authorize.')}
            {:else if isAnthropic || isAgy}
              {$t('Sign in in your browser, then paste the authorization code back here.')}
            {:else}
              {$t('Sign in in your browser, then paste the redirect URL back here.')}
            {/if}
          </span>
        </label>

        {#if isXai}
          <p
            class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-caption leading-relaxed text-amber-900"
            role="note"
          >
            {$t(
              'Experimental: use only with your own subscription. xAI does not publish a third-party OAuth contract for this flow.',
            )}
          </p>
        {/if}

        {#if isAgy && !agy?.free}
          <p class="field-help" role="status">
            {agy?.unavailable
              ? $t('Unavailable')
              : $t('All Agy connections are in use. Disconnect an account or add another worker.')}
          </p>
        {:else}
          <label class="flex flex-col gap-1 text-body">
            <span class="field-label">{$t('Account label')}</span>
            <input
              class="input"
              type={$accountPrivacy ? 'password' : 'text'}
              bind:value={account}
              maxlength={isAgy ? 80 : undefined}
              disabled={busy}
              placeholder={suggestion}
              autocomplete="off"
            />
            <span class="field-help">
              {$t(
                'A name to tell multiple accounts of the same provider apart (e.g. work, personal).',
              )}
            </span>
          </label>

          {#if duplicate}<p role="alert" class="text-caption text-danger-fg">
              {$t('Choose another account label.')}
            </p>{/if}
        {/if}
        {#if selected?.flow === 'device_code' && providerId === 'github-copilot'}
          <label class="flex flex-col gap-1 text-body">
            <span class="field-label">{$t('GitHub Enterprise domain (optional)')}</span>
            <input
              class="input"
              bind:value={enterprise}
              placeholder="github.com"
              autocomplete="off"
            />
          </label>
        {/if}

        {#if ['anthropic', 'openai-codex', 'xai'].includes(providerId) && !reconnect}
          <label class="flex flex-col gap-1 text-body">
            <span class="field-label">{$t('Timezone override')}</span>
            <input
              class="input"
              bind:value={timezone}
              placeholder="America/Los_Angeles"
              autocomplete="off"
            />
          </label>
          <p class="text-caption text-ink-muted">
            {$t(
              'Leave blank to detect the outbound IP timezone. A manual IANA timezone takes priority.',
            )}
          </p>
          <p class="text-caption text-ink-muted">
            {$t(
              'Automatic detection uses IPWho.is and ipapi.is through this account’s proxy. No account credentials or messages are sent.',
            )}
          </p>
        {/if}

        {#if !isAgy}
          <!-- Egress proxy (issue #38): collected up-front so the FIRST sign-in call
           already tunnels through it — the operator's real IP is never exposed. -->
          <div class="flex flex-col gap-2">
            <label class="flex items-center gap-2 text-body">
              <Checkbox bind:checked={useProxy} />
              <span class="field-label">{$t('Use a proxy (optional)')}</span>
            </label>
            {#if useProxy}
              <span class="field-help">
                {$t(
                  "Routes the gateway's calls to this provider (token exchange, refresh, API traffic) and is saved to this account. The sign-in page you open in your browser is not proxied.",
                )}
              </span>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label class="flex flex-col gap-1 text-body">
                  <span class="field-label">{$t('Type')}</span>
                  <Select fullWidth bind:value={proxyType} options={PROXY_TYPE_OPTIONS} />
                </label>
                <label class="flex flex-col gap-1 text-body">
                  <span class="field-label">{$t('Host')}</span>
                  <input class="input" type="text" placeholder="10.0.0.1" bind:value={proxyHost} />
                </label>
                <label class="flex flex-col gap-1 text-body">
                  <span class="field-label">{$t('Port')}</span>
                  <input
                    class="input"
                    type="number"
                    min="1"
                    max="65535"
                    placeholder="1080"
                    bind:value={proxyPort}
                  />
                </label>
                <label class="flex flex-col gap-1 text-body">
                  <span class="field-label">{$t('Username (optional)')}</span>
                  <input class="input" type="text" autocomplete="off" bind:value={proxyUser} />
                </label>
                <label class="flex flex-col gap-1 text-body">
                  <span class="field-label">{$t('Password (optional)')}</span>
                  <input class="input" type="password" autocomplete="off" bind:value={proxyPass} />
                </label>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  {:else if step === 'manual'}
    <ol class="ml-4 list-decimal text-body text-ink-body">
      <li>{$t('A sign-in page opened in a new tab — approve access there.')}</li>
      <li>
        {isAnthropic || isAgy
          ? $t('Copy the authorization code shown on the page, and paste it below.')
          : $t('Copy the full URL it redirects to, and paste it below.')}
      </li>
    </ol>
    <a
      class="mt-1 inline-block text-caption text-blue-600 hover:underline"
      href={authorizeUrl}
      target="_blank"
      rel="noopener noreferrer"
    >
      {$t("Didn't open? Reopen the sign-in page")}
    </a>
    {#if isAgy}
      <input
        class="input mt-2"
        type="password"
        autocomplete="off"
        maxlength="4096"
        bind:value={paste}
        aria-label={$t('Paste the authorization code')}
        placeholder={$t('Paste the authorization code')}
      />
    {:else}
      <textarea
        class="input mt-2 font-mono text-caption"
        rows="2"
        bind:value={paste}
        placeholder={isAnthropic
          ? $t('Paste the authorization code')
          : 'http://localhost/...?code=…&state=…'}
      ></textarea>
    {/if}
  {:else}
    <p class="text-body text-ink-body">
      {$t('Enter this code at')}
      <a class="text-blue-600 hover:underline" href={verificationUri} target="_blank" rel="noopener"
        >{verificationUri}</a
      >:
    </p>
    <p
      class="mt-2 select-all text-center font-mono text-display font-semibold tracking-[0.3em] text-ink-strong"
    >
      {userCode}
    </p>
  {/if}
</Modal>
