<script lang="ts">
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { Modal, Disclosure } from '@helm/ui';
  import { untrack } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { streamAccountTest } from '$lib/api/oauth.js';
  import { formatDurationMs } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // Per-account connectivity test (providers page "Test" button). Streams a single
  // short completion through ONE subscription account and shows the REAL streamed
  // reply (not a bare "ok"), with a status pill + latency. Pure consumer (Principle
  // 1): all execution is the gateway's; this dialog only POSTs and renders the SSE
  // it streams back. Closing/Stop aborts the in-flight request (not a provider fault).
  let {
    provider,
    providerName,
    account,
    models,
    onclose,
  }: {
    provider: string;
    providerName: string;
    account: string;
    models: string[];
    onclose: () => void;
  } = $props();

  type Status = 'idle' | 'running' | 'success' | 'error';

  // The dialog is remounted per open ({#if testing} in the page), so capturing the
  // first model ONCE at mount is correct (matches EditKeyDialog) — thereafter `model`
  // is the user's selection.
  let model = $state(untrack(() => models[0] ?? ''));
  let prompt = $state('');
  let status = $state<Status>('idle');
  let response = $state('');
  let errorMsg = $state('');
  // Verbatim upstream payload (HTTP status + provider body) for a failed test. Only an
  // upstream failure carries it; everything else leaves the details block hidden.
  let errorDetail = $state('');
  let durationMs = $state<number | null>(null);
  let controller: AbortController | null = null;

  const running = $derived(status === 'running');
  const canRun = $derived(model.trim().length > 0 && !running);

  // Render the upstream status + provider body as pretty JSON. Returns '' when the
  // failure carried neither (a local/config error), which hides the details block.
  function formatErrorDetail(ev: { upstreamStatus?: number; providerRaw?: unknown }): string {
    const lines: string[] = [];
    if (ev.upstreamStatus !== undefined) lines.push(`HTTP ${ev.upstreamStatus}`);
    if (ev.providerRaw !== undefined && ev.providerRaw !== null) {
      try {
        lines.push(JSON.stringify(ev.providerRaw, null, 2));
      } catch {
        lines.push(String(ev.providerRaw));
      }
    }
    return lines.join('\n');
  }

  async function run(): Promise<void> {
    if (!canRun) return;
    controller?.abort();
    controller = new AbortController();
    status = 'running';
    response = '';
    errorMsg = '';
    errorDetail = '';
    durationMs = null;
    const startedAt = performance.now();
    try {
      for await (const ev of streamAccountTest(
        provider,
        { account, model: model.trim(), prompt: prompt.trim() || undefined },
        controller.signal,
      )) {
        if (ev.type === 'content') {
          response += ev.text;
        } else if (ev.type === 'error') {
          status = 'error';
          errorMsg = ev.error;
          errorDetail = formatErrorDetail(ev);
          void invalidateAll();
        } else if (ev.type === 'done') {
          durationMs = ev.durationMs ?? Math.round(performance.now() - startedAt);
          // A `done` that arrives after an `error` keeps the failed status.
          if (status === 'running') {
            status = 'success';
            void invalidateAll();
          }
        }
      }
      // Stream ended without a terminal event (e.g. an abort) — settle to idle.
      if (status === 'running') status = 'idle';
    } finally {
      controller = null;
    }
  }

  function stop(): void {
    controller?.abort();
    controller = null;
    if (status === 'running') status = 'idle';
  }

  function close(): void {
    controller?.abort();
    onclose();
  }
</script>

{#snippet header()}
  <h2 class="section-header">{$t('Test connection')}</h2>
  <p class="section-desc mt-1">
    {$t('Send a short message through this account and stream the reply.')}
  </p>
{/snippet}

{#snippet footer()}
  <div class="flex flex-wrap justify-end gap-2">
    {#if running}
      <button type="button" class="btn-secondary" onclick={stop}>{$t('Stop')}</button>
    {:else}
      <button type="button" class="btn-secondary" onclick={close}>{$t('Close')}</button>
    {/if}
    <button type="button" class="btn-primary" disabled={!canRun} onclick={run}>
      {running ? $t('Testing…') : $t('Run test')}
    </button>
  </div>
{/snippet}

<!-- The reply grows the dialog body, the ONE scroll area; the title and buttons stay put. -->
<Modal
  closeLabel={$t('Close')}
  label={$t('Test connection')}
  onclose={close}
  dismissible={!running}
  fit
  {header}
  {footer}
>
  <div class="flex flex-col gap-3">
    <!-- Which account is under test (read-only context). -->
    <div class="flex flex-wrap items-baseline gap-x-4 gap-y-2 text-body">
      <div class="flex flex-col gap-1">
        <span class="field-label">{$t('Provider')}</span>
        <span class="text-ink-body">{providerName}</span>
      </div>
      <div class="flex flex-col gap-1">
        <span class="field-label">{$t('Account')}</span>
        <code class="font-mono text-caption text-ink-strong [overflow-wrap:anywhere]"
          >{displayAccount($accountPrivacy, provider, account)}</code
        >
      </div>
    </div>

    <div class="flex flex-col gap-1 text-body">
      <label class="field-label" for="account-test-model">{$t('Model')}</label>
      <input
        id="account-test-model"
        type="text"
        class="input font-mono"
        list="account-test-models"
        aria-describedby="account-test-model-help"
        placeholder={$t('Enter a model ID')}
        bind:value={model}
        disabled={running}
        spellcheck="false"
        autocomplete="off"
      />
      <span id="account-test-model-help" class="field-help">
        {$t('Choose an account model or enter a custom model ID for this test only.')}
      </span>
      <datalist id="account-test-models">
        {#each models as m (m)}
          <option value={m}></option>
        {/each}
      </datalist>
    </div>

    <label class="flex flex-col gap-1 text-body">
      <span class="field-label">{$t('Message')}</span>
      <input
        type="text"
        class="input"
        placeholder={$t('Optional')}
        bind:value={prompt}
        disabled={running}
      />
    </label>

    <!-- Result: status pill + latency + live char count, then the streamed reply. -->
    <div class="flex flex-col gap-1">
      <div class="flex flex-wrap items-center justify-between gap-2 text-caption">
        <span class="flex items-center gap-2">
          {#if status === 'idle'}
            <span class="text-ink-muted">{$t('Ready')}</span>
          {:else if status === 'running'}
            <span class="badge-neutral">{$t('Testing…')}</span>
          {:else if status === 'success'}
            <span class="badge-ok">{$t('Success')}</span>
          {:else}
            <span class="badge-error">{$t('Failed')}</span>
          {/if}
          {#if durationMs !== null}
            <span class="text-ink-muted"
              >{$t('Done in {duration}', { duration: formatDurationMs(durationMs) })}</span
            >
          {/if}
        </span>
        <span class="text-ink-muted">{$t('{n} chars', { n: response.length })}</span>
      </div>
      <!-- prettier-ignore -->
      <div
        class="min-h-16 rounded border border-border-frame bg-canvas p-2 font-mono text-caption break-words whitespace-pre-wrap text-ink-body"
        data-testid="test-response"
      >{response}{#if running}<span class="animate-pulse">▋</span>{/if}{#if !response && !running}<span class="text-ink-muted">{$t('Waiting for response…')}</span>{/if}</div>
      {#if errorMsg}
        <p class="alert-error [overflow-wrap:anywhere]" role="alert">
          {$accountPrivacy ? $t('Failed') : errorMsg}
        </p>
      {/if}
      {#if errorDetail && !$accountPrivacy}
        <!-- Verbatim upstream payload: the only way to tell a ban from a quota stop
             when the provider returns a failure with no message of its own. -->
        <Disclosure kind="raw" label={$t('Upstream details')} testid="test-error-detail">
          <pre
            class="rounded border border-border-frame bg-canvas p-2 font-mono text-caption break-words whitespace-pre-wrap text-ink-body">{errorDetail}</pre>
        </Disclosure>
      {/if}
    </div>
  </div>
</Modal>
