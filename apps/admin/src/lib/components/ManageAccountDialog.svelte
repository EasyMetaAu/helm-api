<script lang="ts">
  import { untrack } from 'svelte';
  import { errorText } from '$lib/errors';
  import { Checkbox, Select } from '@helm/ui';
  import { PROXY_TYPE_OPTIONS } from '$lib/select-options';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { tooltip } from '$lib/tooltip';
  import {
    type AccountModelsMode,
    type AccountProxyInput,
    type ProxyType,
    getAccountModels,
    getAccountTimezone,
    setAccountTimezone,
    getAccountProxy,
    getAccountSchedule,
    setAccountModels,
    setAccountProxy,
    setAccountSchedule,
  } from '$lib/api/oauth.js';
  import Modal from '$lib/components/Modal.svelte';
  import { t } from '$lib/i18n';

  // Per-account management dialog (account-pool feature, issue #38 follow-up).
  // Groups every per-account control of ONE connected subscription account into a
  // single sectioned card — Models / Proxy / Schedule — instead of three separate
  // inline panels on the table. Pure consumer (CLAUDE.md Principle 1): the gateway
  // owns the encrypted settings; this dialog only reads/writes via the admin API.
  // It bubbles a `onsaved` once any section persisted (the page invalidates so the
  // Lanes catalog reflects the new exposure / pool membership) and `onclose` to
  // dismiss. The dialog is remounted per account ({#if} in the page), so the per-
  // section state below is a fresh editing buffer each time.
  let {
    providerId,
    providerName,
    account,
    initialSection = 'models',
    onsaved,
    onclose,
  }: {
    providerId: string;
    providerName: string;
    account: string;
    /** The tab to open first (the account page links straight to proxy, schedule, …). */
    initialSection?: 'models' | 'proxy' | 'schedule' | 'timezone';
    onsaved: () => void;
    onclose: () => void;
  } = $props();

  type Section = 'models' | 'proxy' | 'schedule' | 'timezone';
  let section = $state<Section>(untrack(() => initialSection));
  // Set once a section persists, so the parent invalidates exactly when needed.
  let dirty = false;

  function close(): void {
    if (dirty) onsaved();
    else onclose();
  }

  let timezone = $state('');
  let timezoneEffective = $state<string | null>(null);
  let timezoneSource = $state('');
  let timezoneBusy = $state(false);
  let timezoneError = $state<string | null>(null);
  let timezoneSaved = $state(false);
  async function loadTimezone(): Promise<void> {
    timezoneBusy = true;
    timezoneError = null;
    try {
      const result = await getAccountTimezone(providerId, account);
      timezone = result.override ?? '';
      timezoneEffective = result.effective;
      timezoneSource = result.source;
    } catch (e) {
      timezoneError = errorText(e, String(e));
    } finally {
      timezoneBusy = false;
    }
  }
  // Opened straight on the timezone tab (from the account page): it has to load now.
  if (untrack(() => initialSection) === 'timezone') void loadTimezone();
  async function saveTimezone(): Promise<void> {
    timezoneBusy = true;
    timezoneSaved = false;
    timezoneError = null;
    try {
      await setAccountTimezone(providerId, account, timezone.trim() || null);
      dirty = true;
      timezoneSaved = true;
      await loadTimezone();
    } catch (e) {
      timezoneError = errorText(e, String(e));
    } finally {
      timezoneBusy = false;
    }
  }

  // ── Models ──────────────────────────────────────────────────────────────────
  // Auto follows the account's live remote directory and receives new models.
  // Manual exposes an explicit operator-curated list and is the only editable mode.
  let modelsLoading = $state<boolean>(true);
  let modelsSaving = $state<boolean>(false);
  let modelsSaved = $state<boolean>(false); // transient "Saved" confirmation next to Save
  let modelsError = $state<string | null>(null);
  let suggestions = $state<string[]>([]); // discovered — offered via "Pull"
  let models = $state<string[]>([]); // the authoritative, editable list
  let modelsMode = $state<AccountModelsMode>('auto');
  let newModel = $state<string>('');
  // Whether this provider has a live list-models API. Codex now does.
  let canPull = $state<boolean>(false);

  async function loadModels(): Promise<void> {
    modelsError = null;
    modelsSaved = false;
    modelsLoading = true;
    suggestions = [];
    models = [];
    modelsMode = 'auto';
    canPull = false;
    try {
      const res = await getAccountModels(providerId, account);
      suggestions = res.available;
      models = [...res.enabled];
      modelsMode = res.modelsMode;
      canPull = res.canPull;
    } catch (e) {
      modelsError = errorText(e, $t('Failed to load models'));
    } finally {
      modelsLoading = false;
    }
  }

  function addModel(): void {
    const id = newModel.trim();
    if (id && !models.includes(id)) models = [...models, id];
    newModel = '';
  }

  function removeModel(index: number): void {
    models = models.filter((_, i) => i !== index);
  }

  // Merge any discovered suggestion not already in the list (keeps the operator's
  // edits, just tops up with what the provider currently reports).
  function pullFromProvider(): void {
    const merged = [...models];
    for (const s of suggestions) if (!merged.includes(s.trim())) merged.push(s);
    models = merged;
  }

  async function saveModels(): Promise<void> {
    modelsError = null;
    modelsSaved = false;
    modelsSaving = true;
    try {
      const clean = [...new Set(models.map((m) => m.trim()).filter((m) => m.length > 0))];
      await setAccountModels(providerId, account, { mode: modelsMode, models: clean });
      models = clean;
      dirty = true;
      modelsSaved = true;
    } catch (e) {
      modelsError = errorText(e, $t('Failed to save models'));
    } finally {
      modelsSaving = false;
    }
  }

  // ── Proxy ─────────────────────────────────────────────────────────────────────
  // Pin an http/https/socks5 proxy so this account's upstream traffic egresses from
  // a distinct IP (avoids ban-correlation when several accounts share a host).
  // `proxyHasStored` reflects a password the gateway redacted from the read; leaving
  // the field blank on save preserves it.
  let proxyLoading = $state<boolean>(true);
  let proxySaving = $state<boolean>(false);
  let proxySaved = $state<boolean>(false); // transient "Saved" confirmation next to Save
  let proxyError = $state<string | null>(null);
  let proxyType = $state<ProxyType>('http');
  let proxyHost = $state<string>('');
  let proxyPort = $state<string>('');
  let proxyUser = $state<string>('');
  let proxyPass = $state<string>('');
  let proxyHasStored = $state<boolean>(false);
  let proxyConfigured = $state<boolean>(false);

  async function loadProxy(): Promise<void> {
    proxyError = null;
    proxySaved = false;
    proxyLoading = true;
    proxyType = 'http';
    proxyHost = '';
    proxyPort = '';
    proxyUser = '';
    proxyPass = '';
    proxyHasStored = false;
    proxyConfigured = false;
    try {
      const p = await getAccountProxy(providerId, account);
      if (p) {
        proxyType = p.type;
        proxyHost = p.host;
        proxyPort = String(p.port);
        proxyUser = p.username ?? '';
        proxyHasStored = p.hasPassword;
        proxyConfigured = true;
      }
    } catch (e) {
      proxyError = errorText(e, $t('Failed to load proxy'));
    } finally {
      proxyLoading = false;
    }
  }

  async function saveProxy(): Promise<void> {
    proxyError = null;
    proxySaved = false;
    const port = Number(proxyPort);
    if (!proxyHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
      proxyError = $t('Enter a host and a port between 1 and 65535.');
      return;
    }
    proxySaving = true;
    try {
      const input: AccountProxyInput = {
        type: proxyType,
        host: proxyHost.trim(),
        port,
        ...(proxyUser.trim() ? { username: proxyUser.trim() } : {}),
        // Send the password ONLY when the operator typed one (blank preserves the
        // stored secret the gateway redacted from the read).
        ...(proxyPass ? { password: proxyPass } : {}),
      };
      await setAccountProxy(providerId, account, input);
      proxyConfigured = true;
      proxyHasStored = proxyHasStored || proxyPass.length > 0;
      proxyPass = '';
      dirty = true;
      proxySaved = true;
    } catch (e) {
      proxyError = errorText(e, $t('Failed to save proxy'));
    } finally {
      proxySaving = false;
    }
  }

  async function clearProxy(): Promise<void> {
    proxyError = null;
    proxySaving = true;
    try {
      await setAccountProxy(providerId, account, null);
      proxyConfigured = false;
      proxyHasStored = false;
      proxyHost = '';
      proxyPort = '';
      proxyUser = '';
      proxyPass = '';
      dirty = true;
    } catch (e) {
      proxyError = errorText(e, $t('Failed to clear proxy'));
    } finally {
      proxySaving = false;
    }
  }

  // ── Schedule ──────────────────────────────────────────────────────────────────
  // Account scheduling settings apply within the provider's selected strategy.
  let scheduleLoading = $state<boolean>(true);
  let scheduleSaving = $state<boolean>(false);
  let scheduleSaved = $state<boolean>(false); // transient "Saved" confirmation next to Save
  let scheduleError = $state<string | null>(null);
  let priority = $state<string>('50');
  let schedulable = $state<boolean>(true);
  // Codex only: auto-consume a reset credit the moment the weekly window saturates.
  const isCodex = $derived(providerId === 'openai-codex');
  const supportsFast = $derived(providerId === 'anthropic' || providerId === 'openai-codex');
  let autoReset = $state<boolean>(false);
  let allowSpendRemainingCredits = $state<boolean>(false);
  let fastMode = $state<boolean>(false);

  async function loadSchedule(): Promise<void> {
    scheduleError = null;
    scheduleSaved = false;
    scheduleLoading = true;
    priority = '50';
    schedulable = true;
    autoReset = false;
    allowSpendRemainingCredits = false;
    fastMode = false;
    try {
      const s = await getAccountSchedule(providerId, account);
      priority = String(s.priority);
      schedulable = s.schedulable;
      autoReset = s.autoReset;
      allowSpendRemainingCredits = s.allowSpendRemainingCredits;
      fastMode = s.fastMode;
    } catch (e) {
      scheduleError = errorText(e, $t('Failed to load schedule'));
    } finally {
      scheduleLoading = false;
    }
  }

  async function saveSchedule(): Promise<void> {
    scheduleError = null;
    scheduleSaved = false;
    const p = Number(priority);
    if (!Number.isInteger(p) || p < 0) {
      scheduleError = $t('Priority must be a whole number ≥ 0.');
      return;
    }
    scheduleSaving = true;
    try {
      await setAccountSchedule(providerId, account, {
        priority: p,
        schedulable,
        autoReset,
        allowSpendRemainingCredits,
        fastMode,
      });
      dirty = true;
      scheduleSaved = true;
    } catch (e) {
      scheduleError = errorText(e, $t('Failed to save schedule'));
    } finally {
      scheduleSaving = false;
    }
  }

  // (Re)load every section whenever the TARGET ACCOUNT changes — not just at mount.
  // The page may reuse this dialog for a different account without unmounting it, so
  // a one-shot load would leave the previous account's models/proxy/schedule on
  // screen. Tracking providerId+account here re-fetches on every switch.
  $effect(() => {
    void providerId;
    void account;
    void loadModels();
    void loadProxy();
    void loadSchedule();
  });
</script>

{#snippet header()}
  <div class="flex flex-col gap-4">
    <header class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h2 class="section-header">{$t('Manage account')}</h2>
        <p class="field-help">
          {providerName} ·
          <code class="font-mono">{displayAccount($accountPrivacy, providerId, account)}</code>
        </p>
      </div>
      <button
        type="button"
        class="btn-icon shrink-0"
        aria-label={$t('Close')}
        use:tooltip={$t('Close')}
        onclick={close}
      >
        <svg
          class="h-5 w-5"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.8"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
        </svg>
      </button>
    </header>

    <!-- Section switcher: one tab per control group so the dialog stays compact. -->
    <div
      class="flex gap-2 overflow-x-auto border-b border-border [scrollbar-width:thin]"
      role="tablist"
      aria-label={$t('Manage account')}
    >
      <button
        type="button"
        role="tab"
        class="tab-btn"
        aria-selected={section === 'models'}
        onclick={() => (section = 'models')}>{$t('Models')}</button
      >
      <button
        type="button"
        role="tab"
        class="tab-btn"
        aria-selected={section === 'proxy'}
        onclick={() => (section = 'proxy')}>{$t('Proxy')}</button
      >
      <button
        type="button"
        role="tab"
        class="tab-btn"
        aria-selected={section === 'schedule'}
        onclick={() => (section = 'schedule')}>{$t('Schedule')}</button
      >
      {#if ['anthropic', 'openai-codex', 'xai'].includes(providerId)}
        <button
          type="button"
          role="tab"
          class="tab-btn"
          aria-selected={section === 'timezone'}
          onclick={() => {
            section = 'timezone';
            timezoneSaved = false;
            void loadTimezone();
          }}>{$t('Timezone')}</button
        >
      {/if}
    </div>
  </div>
{/snippet}

<!-- Each tab's Save (and its Saved / Clear / Pull companions) lives in the fixed footer. -->
{#snippet footer()}
  <div class="flex items-center justify-end gap-2">
    {#if section === 'timezone'}
      <button type="button" class="btn-primary-sm" disabled={timezoneBusy} onclick={saveTimezone}
        >{timezoneBusy ? $t('Saving…') : $t('Save')}</button
      >
      {#if timezoneSaved}<span class="badge-ok" role="status">{$t('Saved')}</span>{/if}
    {:else if section === 'models'}
      {#if !modelsError && !modelsLoading}
        {#if modelsMode === 'manual' && canPull}
          <button
            type="button"
            class="btn-secondary"
            disabled={suggestions.length === 0}
            onclick={pullFromProvider}
            >{$t('Pull from provider ({n})', { n: suggestions.length })}</button
          >
        {/if}
        {#if modelsSaved}
          <span class="badge-ok" role="status">{$t('Saved')}</span>
        {/if}
        <button type="button" class="btn-primary-sm" disabled={modelsSaving} onclick={saveModels}
          >{modelsSaving ? $t('Saving…') : $t('Save')}</button
        >
      {/if}
    {:else if section === 'proxy'}
      {#if !proxyLoading}
        {#if proxyConfigured}
          <button
            type="button"
            class="btn-danger-outline"
            disabled={proxySaving}
            onclick={clearProxy}>{$t('Clear proxy')}</button
          >
        {/if}
        {#if proxySaved}
          <span class="badge-ok" role="status">{$t('Saved')}</span>
        {/if}
        <button type="button" class="btn-primary-sm" disabled={proxySaving} onclick={saveProxy}
          >{proxySaving ? $t('Saving…') : $t('Save')}</button
        >
      {/if}
    {:else if !scheduleLoading}
      {#if scheduleSaved}
        <span class="badge-ok" role="status">{$t('Saved')}</span>
      {/if}
      <button type="button" class="btn-primary-sm" disabled={scheduleSaving} onclick={saveSchedule}
        >{scheduleSaving ? $t('Saving…') : $t('Save')}</button
      >
    {/if}
  </div>
{/snippet}

<!-- Four tabs of different heights: a fixed-height dialog, so switching never resizes it. -->
<Modal label={$t('Manage account')} onclose={close} {header} {footer}>
  <div class="flex flex-col gap-4">
    {#if section === 'timezone'}
      <div class="flex flex-col gap-3">
        {#if timezoneError}<p role="alert" class="text-body text-danger">
            {$accountPrivacy ? $t('Failed') : timezoneError}
          </p>{/if}
        <label class="flex flex-col gap-1 text-body">
          <span class="field-label">{$t('Timezone override')}</span>
          <input
            class="input"
            bind:value={timezone}
            disabled={timezoneBusy}
            placeholder="America/Los_Angeles"
            autocomplete="off"
            oninput={() => (timezoneSaved = false)}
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
        <p class="text-body" role="status">
          {$t('Effective timezone')}: {timezoneBusy
            ? $t('Loading…')
            : (timezoneEffective ?? $t('Not detected'))}{timezoneSource &&
          timezoneSource !== 'unknown'
            ? ` (${timezoneSource})`
            : ''}
        </p>
        <p class="text-caption text-ink-muted">
          {$t(
            'Only verified client environment fields are converted. Business times and generated responses stay unchanged.',
          )}
        </p>
      </div>
    {:else if section === 'models'}
      <div class="flex flex-col gap-3">
        {#if modelsError}
          <p class="alert-error" role="alert">{$accountPrivacy ? $t('Failed') : modelsError}</p>
        {:else if modelsLoading}
          <p class="text-body text-ink-muted">{$t('Loading models…')}</p>
        {:else}
          <fieldset class="flex flex-col gap-2">
            <legend class="field-label">{$t('Model selection')}</legend>
            <label
              class="flex cursor-pointer items-start gap-2 rounded-md border border-border-frame px-3 py-2"
            >
              <input
                type="radio"
                name="models-mode"
                value="auto"
                class="mt-0.5 h-4 w-4"
                bind:group={modelsMode}
                onchange={() => (modelsSaved = false)}
              />
              <span class="min-w-0">
                <span class="block text-body font-medium text-ink-body">{$t('Automatic')}</span>
                <span class="field-help">
                  {$t(
                    'Always use this account’s remote model catalog and include newly available models automatically.',
                  )}
                </span>
              </span>
            </label>
            <label
              class="flex cursor-pointer items-start gap-2 rounded-md border border-border-frame px-3 py-2"
            >
              <input
                type="radio"
                name="models-mode"
                value="manual"
                class="mt-0.5 h-4 w-4"
                bind:group={modelsMode}
                onchange={() => (modelsSaved = false)}
              />
              <span class="min-w-0">
                <span class="block text-body font-medium text-ink-body">{$t('Manual')}</span>
                <span class="field-help">
                  {$t(
                    'Use an explicit model list. New remote models are not added until you choose them.',
                  )}
                </span>
              </span>
            </label>
          </fieldset>

          {#if modelsMode === 'auto'}
            <div class="flex flex-col gap-2">
              <p class="field-help">
                {$t('Models currently reported by this account’s remote catalog.')}
              </p>
              {#if suggestions.length > 0}
                <div class="flex flex-wrap gap-1.5">
                  {#each suggestions as model (model)}
                    <span class="badge-neutral font-mono text-[10px]">{model}</span>
                  {/each}
                </div>
              {:else}
                <p class="text-body text-ink-muted">{$t('No models reported yet.')}</p>
              {/if}
            </div>
          {:else}
            <p class="field-help">
              {$t(
                'Only these models are exposed to Lanes. Add, edit, or remove ids, or pull the latest remote catalog into the list.',
              )}
            </p>
            <div class="flex flex-col gap-0.5">
              {#each models as _model, i (i)}
                <div
                  class="-mx-2 flex items-center gap-2 rounded-md px-2 py-1 transition-colors hover:bg-surface-300"
                >
                  <input
                    type="text"
                    class="input flex-1 font-mono text-caption"
                    bind:value={models[i]}
                    spellcheck="false"
                    autocomplete="off"
                  />
                  <button
                    type="button"
                    class="btn-danger-outline shrink-0"
                    aria-label={$t('Remove model')}
                    onclick={() => removeModel(i)}>{$t('Remove')}</button
                  >
                </div>
              {/each}
              {#if models.length === 0}
                <p class="text-body text-ink-muted">
                  {$t('No models yet. Add one below or pull from the provider.')}
                </p>
              {/if}
            </div>

            <div class="flex items-center gap-2">
              <input
                type="text"
                class="input flex-1 font-mono text-caption"
                placeholder={$t('Add a model id…')}
                bind:value={newModel}
                spellcheck="false"
                autocomplete="off"
                onkeydown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addModel();
                  }
                }}
              />
              <button type="button" class="btn-secondary shrink-0" onclick={addModel}
                >{$t('Add')}</button
              >
            </div>
          {/if}
        {/if}
      </div>
    {:else if section === 'proxy'}
      <div class="flex flex-col gap-3">
        <p class="field-help">
          {$t(
            'Route this account’s upstream traffic through a proxy so it egresses from a distinct IP. Leave unset for a direct connection.',
          )}
        </p>
        {#if proxyError}
          <p class="alert-error" role="alert">{$accountPrivacy ? $t('Failed') : proxyError}</p>
        {/if}
        {#if proxyLoading}
          <p class="text-body text-ink-muted">{$t('Loading proxy…')}</p>
        {:else}
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="field">
              <span class="field-label">{$t('Type')}</span>
              <Select fullWidth bind:value={proxyType} options={PROXY_TYPE_OPTIONS} />
            </label>
            <label class="field">
              <span class="field-label">{$t('Host')}</span>
              <input
                class="input"
                type={$accountPrivacy ? 'password' : 'text'}
                placeholder="10.0.0.1"
                bind:value={proxyHost}
              />
            </label>
            <label class="field">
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
            <label class="field">
              <span class="field-label">{$t('Username (optional)')}</span>
              <input
                class="input"
                type={$accountPrivacy ? 'password' : 'text'}
                bind:value={proxyUser}
              />
            </label>
            <label class="field">
              <span class="field-label">{$t('Password (optional)')}</span>
              <input
                class="input"
                type="password"
                placeholder={proxyHasStored ? $t('•••••• (unchanged)') : ''}
                bind:value={proxyPass}
              />
            </label>
          </div>
        {/if}
      </div>
    {:else}
      <div class="flex flex-col gap-3">
        <p class="field-help">
          {$t(
            'The account strategy controls how traffic is shared. Parking an account keeps it connected and pauses routing to it.',
          )}
        </p>
        {#if scheduleError}
          <p class="alert-error" role="alert">{$accountPrivacy ? $t('Failed') : scheduleError}</p>
        {/if}
        {#if scheduleLoading}
          <p class="text-body text-ink-muted">{$t('Loading schedule…')}</p>
        {:else}
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="field">
              <span class="field-label">{$t('Priority (lower = preferred)')}</span>
              <input
                class="input"
                type="number"
                min="0"
                step="1"
                placeholder="50"
                bind:value={priority}
              />
            </label>
            <label class="checkbox-field self-end pb-2">
              <Checkbox bind:checked={schedulable} />
              <span class="text-body text-ink-body">{$t('Schedulable (in rotation)')}</span>
            </label>
          </div>
          {#if isCodex}
            <label class="checkbox-field" data-testid="auto-reset-toggle">
              <Checkbox bind:checked={autoReset} />
              <span class="text-body text-ink-body"
                >{$t('Auto-reset the weekly limit when it hits 100%')}</span
              >
            </label>
            <p class="field-help">
              {$t(
                'When the weekly limit saturates, Helm automatically spends one reset credit to restore it (at most once per hour). Reset credits are limited, so leave this off if you want to spend them manually.',
              )}
            </p>
          {/if}
          {#if supportsFast}
            <label class="checkbox-field" data-testid="fast-mode-toggle">
              <Checkbox bind:checked={fastMode} />
              <span class="text-body text-ink-body">{$t('Fast mode')}</span>
            </label>
            <p class="field-help">
              {$t(
                'When enabled, Helm forces this account to use the provider’s fast serving tier for every request it serves.',
              )}
            </p>
          {/if}
          <label class="checkbox-field" data-testid="allow-spend-remaining-credits-toggle">
            <Checkbox bind:checked={allowSpendRemainingCredits} />
            <span class="text-body text-ink-body"
              >{$t('Keep spending remaining credits when rate-limited')}</span
            >
          </label>
          <p class="field-help">
            {$t(
              'When enabled, Helm keeps routing to this account even after it is rate-limited, so its remaining credits are used instead of the account sitting idle until reset. If the account is truly out of budget the provider still refuses and Helm fails over to another account.',
            )}
          </p>
        {/if}
      </div>
    {/if}
  </div>
</Modal>
