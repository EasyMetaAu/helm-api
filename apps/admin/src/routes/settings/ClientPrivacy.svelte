<script lang="ts">
  import { onMount } from 'svelte';
  import { Callout, Checkbox, CodeBlock, Modal, Select, SettingRow, Switch, Tabs } from '@helm/ui';
  import { t } from '$lib/i18n';

  type Mode = 'off' | 'mask' | 'block';
  type HistoryChoice = 'reject' | 'omit' | 'original';
  type Policy = {
    images?: HistoryChoice;
    signedHistory?: HistoryChoice;
    revision: string | null;
    mode: Mode;
    minimum: Mode;
    contacts: boolean;
    projects: boolean;
    termCount: number;
    encrypted: boolean;
  };
  type Preview = {
    masked: string;
    count: number;
    roundTrip: boolean;
    categories: Record<string, number>;
  };

  const endpoint = '/admin/api/settings/client-privacy';
  const example = 'cd /Users/alice/Projects/demo\nHostname: studio-mac\nTimezone: Asia/Shanghai';
  const uid = $props.id();
  const labels = $derived({
    off: $t('Off'),
    mask: $t('Mask and restore'),
    block: $t('Block request'),
  });
  const categories = $derived<Record<string, string>>({
    username: $t('User'),
    hostname: $t('Host'),
    timezone: $t('Timezone'),
    secret: $t('Credentials'),
    contact: $t('Email and phone numbers'),
    project: $t('Project'),
    custom: $t('Custom terms'),
  });
  let current = $state<Policy>();
  let draft = $state<Policy>();
  let tab = $state('settings');
  let words = $state('');
  let clear = $state(false);
  let sample = $state(example);
  let preview = $state<Preview>();
  let pending = $state<'load' | 'preview' | 'save'>();
  let saved = $state(false);
  let error = $state('');
  let conflict = $state(false);
  const busy = $derived(!!pending);
  const terms = $derived(
    clear
      ? []
      : words.trim()
        ? words
            .split('\n')
            .map((w) => w.trim())
            .filter(Boolean)
        : undefined,
  );
  const dirty = $derived(
    !!draft &&
      (draft.mode !== current?.mode ||
        draft.contacts !== current?.contacts ||
        (draft.images ?? 'reject') !== (current?.images ?? 'reject') ||
        (draft.signedHistory ?? 'reject') !== (current?.signedHistory ?? 'reject') ||
        draft.projects !== current?.projects ||
        terms !== undefined),
  );

  function effective(policy: Policy): Mode {
    return policy.minimum === 'block' || policy.mode === 'block'
      ? 'block'
      : policy.minimum === 'mask'
        ? 'mask'
        : policy.mode;
  }

  function resetResult() {
    preview = undefined;
    if (!conflict) error = '';
  }

  function edit(policy?: Policy) {
    draft = policy ? { images: 'reject', signedHistory: 'reject', ...policy } : undefined;
    tab = 'settings';
    words = '';
    clear = false;
    sample = example;
    saved = false;
    conflict = false;
    resetResult();
  }

  function close() {
    const stale = conflict;
    edit();
    if (stale) {
      current = undefined;
      void run('load');
    }
  }

  async function run(action: 'load' | 'preview' | 'save') {
    if (busy || (action !== 'load' && (!draft || conflict))) return;
    pending = action;
    error = '';
    preview = undefined;
    try {
      const response = await fetch(endpoint + (action === 'preview' ? '/preview' : ''), {
        method: action === 'load' ? 'GET' : action === 'save' ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        body:
          action === 'load' || !draft
            ? undefined
            : JSON.stringify({
                revision: draft.revision,
                mode: draft.mode,
                images: draft.images === 'reject' ? undefined : draft.images,
                signedHistory: draft.signedHistory === 'reject' ? undefined : draft.signedHistory,
                projects: draft.projects,
                contacts: draft.contacts,
                terms,
                sample: action === 'preview' ? sample : undefined,
              }),
      });
      if (response.status === 409) {
        conflict = true;
        error = $t(
          'The settings changed elsewhere. Reload to discard this draft and see the latest version.',
        );
        return;
      }
      if (response.status === 400 && terms?.length) {
        error = $t(
          'Use up to 32 terms of 3–96 characters. Only letters, numbers, spaces and . _ @ + - are allowed.',
        );
        return;
      }
      if (!response.ok) throw new Error();
      if (action === 'preview') {
        preview = await response.json();
      } else {
        current = await response.json();
        // Reloading a conflict keeps the editor open. A successful save
        // clears the draft and returns to the updated status in Settings.
        edit(action === 'load' && draft ? current : undefined);
        saved = action === 'save';
      }
    } catch {
      error =
        action === 'save'
          ? $t('Failed to save settings')
          : action === 'preview'
            ? $t('Test failed')
            : $t('Could not load privacy settings.');
    } finally {
      pending = undefined;
    }
  }
  onMount(() => {
    void run('load');
  });
</script>

<SettingRow
  title={$t('Claude Messages privacy')}
  testid="client-privacy"
  help={$t('Mask sensitive data in messages and token counts before sending them upstream.')}
>
  {#snippet control({ id, describedby })}
    <div class="flex min-w-0 max-w-64 flex-wrap items-center gap-2 [justify-content:inherit]">
      {#if current}
        {@const mode = effective(current)}
        <span
          class={mode === 'off' ? 'badge-neutral' : mode === 'block' ? 'badge-warning' : 'badge-ok'}
          data-testid="privacy-effective">{labels[mode]}</span
        >
        <button
          {id}
          aria-label={$t('Configure masking')}
          aria-describedby={describedby}
          type="button"
          class="btn-secondary"
          data-testid="privacy-open"
          onclick={() => edit(current)}>{$t('Configure masking')}</button
        >
        {#if saved}<span
            role="status"
            class="text-caption text-success-fg"
            data-testid="privacy-saved">{$t('Privacy settings saved')}</span
          >{/if}
      {:else if error}
        <span class="field-error" role="alert">{error}</span>
        <button
          {id}
          aria-label={$t('Retry')}
          type="button"
          class="btn-secondary"
          onclick={() => run('load')}>{$t('Retry')}</button
        >
      {:else}
        <button {id} disabled type="button" class="btn-secondary" data-testid="privacy-open"
          >{$t('Loading…')}</button
        >
      {/if}
    </div>
  {/snippet}
</SettingRow>

{#if draft}
  {@const policy = draft}
  {@const mode = effective(policy)}
  {#snippet header()}
    <h2 class="section-header">{$t('Claude Messages privacy')}</h2>
    <div class="mt-2">
      <Tabs
        idPrefix={uid}
        label={$t('Claude Messages privacy')}
        active={tab}
        items={[
          { id: 'settings', label: $t('Settings') },
          { id: 'test', label: $t('Test') },
        ]}
        onselect={(id) => {
          if (!busy) tab = id;
        }}
      />
    </div>
  {/snippet}

  {#snippet footer()}
    <div class="flex flex-col gap-3">
      {#if error}
        <Callout tone="warn">{error}</Callout>
      {/if}
      <div class="flex flex-wrap items-center justify-end gap-2">
        <button type="button" class="btn-secondary" disabled={busy} onclick={close}>
          {dirty ? $t('Discard') : $t('Close')}
        </button>
        {#if conflict}
          <button
            type="button"
            class="btn-secondary"
            data-testid="privacy-reload"
            disabled={busy}
            onclick={() => run('load')}>{$t('Reload settings')}</button
          >
        {/if}
        <button
          type="button"
          class="btn-primary"
          data-testid="privacy-save"
          disabled={busy || conflict || !dirty}
          onclick={() => run('save')}>{pending === 'save' ? $t('Saving…') : $t('Save')}</button
        >
      </div>
    </div>
  {/snippet}

  <Modal
    height="h-[min(38rem,calc(100dvh-2rem))] touch:h-[min(46rem,calc(100dvh-2rem))]"
    label={$t('Claude Messages privacy')}
    closeLabel={$t('Close')}
    onclose={close}
    dismissible={!busy && !dirty}
    {header}
    {footer}
  >
    <div
      id="{uid}-panel"
      role="tabpanel"
      aria-labelledby="{uid}-tab-{tab}"
      aria-busy={busy}
      class="flex min-w-0 flex-col gap-4"
    >
      {#if tab === 'settings'}
        <div class="field">
          <label class="field-label" for="{uid}-mode">{$t('Sensitive data')}</label>
          <Select
            id="{uid}-mode"
            data-testid="privacy-mode"
            fullWidth
            aria-describedby="{uid}-help"
            disabled={busy}
            bind:value={policy.mode}
            onchange={resetResult}
            options={[
              { value: 'off', label: $t('Use server policy') + ' · ' + labels[policy.minimum] },
              { value: 'mask', label: labels.mask, disabled: policy.minimum === 'block' },
              { value: 'block', label: labels.block },
            ]}
          />
          {#if policy.minimum !== 'off'}
            <p class="field-help" data-testid="privacy-minimum">
              {$t('Server minimum')} · {labels[policy.minimum]}
            </p>
          {/if}
          <p id="{uid}-help" class="field-help">
            {$t(
              'Protect usernames, hosts, secrets and environment time zones. Requests over 1 MiB use available gateway memory.',
            )}
          </p>
        </div>
        {#if policy.mode === 'mask' && policy.minimum === 'off'}
          <div class="field">
            <label class="field-label" for="{uid}-images">{$t('Images')}</label>
            <Select
              id="{uid}-images"
              data-testid="privacy-images"
              fullWidth
              disabled={busy}
              bind:value={policy.images}
              onchange={resetResult}
              options={[
                { value: 'reject', label: $t('Reject request') },
                { value: 'omit', label: $t('Replace with a text placeholder') },
                { value: 'original', label: $t('Send originals to Claude') },
              ]}
            />
            {#if policy.images === 'original'}
              <Callout tone="warn"
                >{$t(
                  'Claude receives unmasked pixels and metadata from inline images, including past screenshots.',
                )}</Callout
              >
            {:else if policy.images === 'omit'}
              <p class="field-help">
                {$t('Claude cannot see images in this request or its history.')}
              </p>
            {/if}
          </div>
          <div class="field">
            <label class="field-label" for="{uid}-history">{$t('Sensitive thinking history')}</label
            >
            <Select
              id="{uid}-history"
              data-testid="privacy-history"
              fullWidth
              disabled={busy}
              bind:value={policy.signedHistory}
              onchange={resetResult}
              options={[
                { value: 'reject', label: $t('Reject request') },
                { value: 'omit', label: $t('Omit from completed turns') },
                { value: 'original', label: $t('Send originals to Claude') },
              ]}
            />
            {#if policy.signedHistory === 'original'}
              <Callout tone="warn"
                >{$t(
                  'Claude receives signed thinking unchanged. This can include private paths and secrets.',
                )}</Callout
              >
            {:else if policy.signedHistory === 'omit'}
              <p class="field-help">
                {$t('Sensitive thinking in an active tool round still blocks the request.')}
              </p>
            {/if}
          </div>
          {#if policy.images === 'original' || policy.signedHistory === 'original'}
            <p class="field-help">
              {$t(
                'Originals require a native Claude subscription route. Text preview does not test these options.',
              )}
            </p>
          {/if}
        {/if}
        <div class="setting-rows">
          <SettingRow title={$t('Email and phone numbers')}>
            {#snippet control({ id, label })}
              <Switch
                {id}
                {label}
                disabled={busy}
                checked={policy.contacts}
                onchange={(v) => {
                  policy.contacts = v;
                  resetResult();
                }}
              />
            {/snippet}
          </SettingRow>
          <SettingRow title={$t('Project folder names')}>
            {#snippet control({ id, label })}
              <Switch
                {id}
                {label}
                disabled={busy}
                checked={policy.projects}
                onchange={(v) => {
                  policy.projects = v;
                  resetResult();
                }}
              />
            {/snippet}
          </SettingRow>
        </div>
        <div class="field border-t border-border-hair pt-4">
          {#if policy.encrypted}
            <label class="field-label" for="{uid}-terms"
              >{$t('Custom terms')} · {policy.termCount}</label
            >
            <textarea
              id="{uid}-terms"
              data-testid="privacy-terms"
              class="input resize-y"
              aria-describedby="{uid}-terms-help"
              rows="3"
              disabled={busy || clear}
              bind:value={words}
              oninput={resetResult}
              autocomplete="off"
              spellcheck="false"
            ></textarea>
            <p class="field-help" id="{uid}-terms-help">
              {$t('Replace private terms, one per line. Leave blank to keep saved terms.')}
            </p>
            {#if policy.termCount}
              <Checkbox
                label={$t('Clear saved terms') + ' (' + policy.termCount + ')'}
                disabled={busy}
                bind:checked={clear}
                onchange={resetResult}
              />
            {/if}
          {:else}
            <p class="field-label">{$t('Custom terms')}</p>
            <p class="field-help">{$t('Custom terms require the server encryption key.')}</p>
          {/if}
        </div>
      {:else}
        <div class="field">
          <label class="field-label" for="{uid}-sample"
            >{$t('Masking preview · use sample data only')}</label
          >
          <textarea
            id="{uid}-sample"
            data-testid="privacy-sample"
            class="input resize-y font-mono"
            rows="4"
            maxlength="8192"
            disabled={busy}
            bind:value={sample}
            oninput={resetResult}
            spellcheck="false"
            autocomplete="off"
            aria-describedby="{uid}-sample-help"
          ></textarea>
          <p class="field-help" id="{uid}-sample-help">
            {$t('This tests the draft on the gateway without saving or calling a model.')}
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-caption text-ink-body">{$t('Sensitive data')} · {labels[mode]}</span>
          <button
            type="button"
            class="btn-secondary"
            data-testid="privacy-preview"
            disabled={busy || conflict || !sample.trim()}
            onclick={() => run('preview')}
          >
            {pending === 'preview' ? $t('Testing…') : $t('Preview')}
          </button>
        </div>
        <div class="flex min-w-0 flex-col gap-3" aria-live="polite">
          {#if preview}
            <div class="flex flex-wrap items-center gap-2">
              <span class={preview.roundTrip ? 'badge-ok' : 'badge-warning'}
                >{preview.roundTrip ? $t('Restored exactly') : $t('Restoration incomplete')}</span
              >
              <span class="text-caption text-ink-muted"
                >{$t('Distinct values')} · {preview.count}</span
              >
            </div>
            {#if mode === 'block' && preview.count}
              <Callout tone="warn">{$t('This request would be blocked.')}</Callout>
            {:else if mode === 'off'}
              <p class="field-help">
                {$t('Masking is off. This preview only shows what would be masked.')}
              </p>
            {/if}
            <CodeBlock
              label={$t('Preview')}
              code={preview.masked}
              testid="privacy-output"
              copyLabel={$t('Copy')}
              copiedLabel={$t('Copied')}
              copyTone="secondary"
            />
            {#if preview.count}
              <div class="flex flex-wrap gap-2" data-testid="privacy-counts">
                {#each Object.entries(preview.categories) as [category, count]}
                  <span class="badge-neutral"
                    >{categories[category] ?? $t('Unknown')} · {count}</span
                  >
                {/each}
              </div>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  </Modal>
{/if}
