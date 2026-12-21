<script lang="ts">
  import { errorText } from '$lib/errors';
  import { countFieldChanges, PageHeader, Select, SettingRow, Switch } from '@helm/ui';
  import { plainOptions } from '$lib/select-options';
  import { onMount, tick, untrack } from 'svelte';
  import { base } from '$app/paths';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/stores';
  import {
    archiveDownloadUrl,
    type CleanupArchiveEntry,
    type CleanupReport,
    getCleanupStatus,
    runCleanupNow,
    vacuumDatabase,
  } from '$lib/api/cleanup.js';
  import {
    LOG_LEVEL_OPTIONS,
    VISUAL_CONTEXT_COMPRESSION_OPTIONS,
    type LogLevel,
    type RuntimeSettings,
    saveSettings,
  } from '$lib/api/settings.js';
  import EditSaveBar from '$lib/components/EditSaveBar.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import { formatBytes, formatTimestamp } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import {
    activeSection,
    parseSection,
    SETTINGS_SECTIONS,
    type SettingsSection,
    sectionSearch,
  } from '$lib/settings-sections';

  // System Settings — runtime-mutable config that applies WITHOUT a restart
  // (capture_payloads, payload_retention_days, rate_limit_enabled, log_level).
  // Pure consumer (Principle 1): edits a local working copy, PUTs the whole object on Save;
  // the gateway validates + applies it live.
  let {
    data,
  }: { data: { settings: RuntimeSettings | null; lanes?: string[]; loadError?: string } } =
    $props();

  const DEFAULTS: RuntimeSettings = {
    capture_payloads: false,
    capture_sessions: true,
    payload_retention_days: 30,
    // Native protocol passthrough (issue #217): default ON. No longer surfaced as
    // a toggle (UI removed in #236) — kept in the working copy so it round-trips
    // through Save unchanged and is never reset to false (the #225 lesson).
    native_protocol_passthrough: true,
    tool_call_xml_recovery: true,
    codex_buffered_stream_recovery: false,
    visual_context_compression: 'off',
    rate_limit_enabled: false,
    rate_limit_default_rpm: 0,
    rate_limit_default_tpm: 0,
    log_level: 'info' as LogLevel,
    default_lane: 'balanced',
    concurrency_queue_enabled: false,
    global_concurrency_limit: 0,
    concurrency_queue_min_size: 5,
    concurrency_queue_size_multiplier: 0,
    concurrency_queue_wait_timeout_ms: 10000,
    user_message_queue_enabled: false,
    user_message_queue_delay_ms: 200,
    user_message_queue_wait_timeout_ms: 5000,
    cleanup_enabled: true,
    cleanup_interval_hours: 24,
    cleanup_archive_enabled: true,
    telemetry_cleanup_enabled: true,
    telemetry_retention_days: 90,
    payloads_cleanup_enabled: true,
    oauth_usage_cleanup_enabled: true,
    oauth_usage_retention_days: 180,
    memory_jobs_cleanup_enabled: true,
    memory_jobs_retention_days: 30,
    memory_messages_cleanup_enabled: false,
    memory_messages_retention_days: 180,
    memory_derived_cleanup_enabled: false,
    memory_derived_retention_days: 365,
    vacuum_enabled: false,
    vacuum_hour: 4,
  };
  // Local working copy (snapshot the loaded settings into a NEW object so the
  // $state initializer doesn't capture the reactive `data` prop reference).
  let form = $state<RuntimeSettings>(untrack(() => ({ ...(data.settings ?? DEFAULTS) })));
  // The settings as last saved: the save bar counts the fields that differ from this, and
  // Discard goes back to it.
  let savedForm = $state.raw<RuntimeSettings>(untrack(() => ({ ...(data.settings ?? DEFAULTS) })));
  const changeCount = $derived(
    countFieldChanges(
      savedForm as unknown as Record<string, unknown>,
      form as unknown as Record<string, unknown>,
    ),
  );

  const loadError = untrack(() => data.loadError ?? null);
  let error = $state<string | null>(null);
  let saving = $state(false);
  let saved = $state(false);

  // Lane options for the default-lane dropdown: only configured lanes plus the
  // current value (so a stale manually-edited value remains visible and can be
  // corrected). No lane name is special-cased here.
  // Stored values (`warn`, `enabled` …) never show: plain-language labels.
  const logLevelLabels = $derived<Record<(typeof LOG_LEVEL_OPTIONS)[number], string>>({
    debug: $t('Debug'),
    info: $t('Info'),
    warn: $t('Warning'),
    error: $t('Error'),
  });
  const visualCompressionLabels = $derived<
    Record<(typeof VISUAL_CONTEXT_COMPRESSION_OPTIONS)[number], string>
  >({
    off: $t('Off'),
    observe: $t('Observe only'),
    enabled: $t('On'),
  });
  const laneOptions = $derived(Array.from(new Set([...(data.lanes ?? []), form.default_lane])));

  async function handleSave(): Promise<void> {
    error = null;
    saved = false;
    saving = true;
    try {
      form = await saveSettings(form);
      savedForm = { ...form };
      saved = true;
    } catch (e) {
      error = errorText(e, $t('Failed to save settings'));
    } finally {
      saving = false;
    }
  }

  function handleDiscard(): void {
    form = { ...savedForm };
    error = null;
    saved = false;
  }

  function captureMode(): 'none' | 'payload' | 'session' {
    if (form.capture_payloads) return 'payload';
    if (form.capture_sessions) return 'session';
    return 'none';
  }

  function setCaptureMode(mode: string): void {
    form.capture_payloads = mode === 'payload';
    form.capture_sessions = mode === 'session';
  }

  // ——— Section index (`?section=`) ———
  // The index highlights the section being read. Clicking an entry scrolls there; scrolling
  // updates the entry. Both write `?section=` with `replaceState` (no history entry, no
  // navigation, so the leave-without-saving guard stays quiet).
  const sectionTitle = $derived<Record<SettingsSection, string>>({
    traffic: $t('Traffic controls'),
    privacy: $t('Privacy and content recording'),
    logging: $t('Logging'),
    retention: $t('Data retention & cleanup'),
    maintenance: $t('Maintenance actions'),
  });
  let current = $state<SettingsSection>(
    untrack(() => parseSection($page.url.searchParams.get('section'))),
  );
  // Ignore scroll-driven updates while a click is scrolling the page there.
  let scrollLockUntil = 0;
  let seenSearch = untrack(() => $page.url.search);

  function writeSection(id: SettingsSection): void {
    replaceState(sectionSearch($page.url.search, id), {});
  }

  function goToSection(id: SettingsSection, event: MouseEvent): void {
    event.preventDefault();
    current = id;
    scrollLockUntil = Date.now() + 900;
    writeSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // A pasted link or back/forward changes the address for real: follow it.
  $effect(() => {
    const search = $page.url.search;
    if (search === seenSearch) return;
    seenSearch = search;
    const id = parseSection($page.url.searchParams.get('section'));
    if (id === untrack(() => current)) return;
    current = id;
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  });

  onMount(() => {
    // Opening `/settings?section=retention` lands on that section.
    if ($page.url.searchParams.has('section') && current !== SETTINGS_SECTIONS[0]) {
      void tick().then(() => document.getElementById(current)?.scrollIntoView({ block: 'start' }));
    }
    if (typeof IntersectionObserver === 'undefined') return;
    const inView = new Set<string>();
    // A thin reading band near the top of the screen decides which section is current.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inView.add(entry.target.id);
          else inView.delete(entry.target.id);
        }
        if (Date.now() < scrollLockUntil) return;
        const next = activeSection(inView, current);
        if (next === current) return;
        current = next;
        writeSection(next);
      },
      { rootMargin: '-10% 0px -75% 0px' },
    );
    for (const id of SETTINGS_SECTIONS) {
      const element = document.getElementById(id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  });

  // ——— Data cleanup runtime actions (independent of the settings form Save) ———
  let lastRun = $state<CleanupReport | null>(null);
  let archives = $state<CleanupArchiveEntry[]>([]);
  let cleaning = $state(false);
  let vacuuming = $state(false);
  let cleanupError = $state<string | null>(null);
  // Both maintenance actions are destructive/disruptive, so they run only after an
  // explicit confirm (mirrors the revoke/disconnect confirm pattern elsewhere). The
  // flag holds the dialog open; the real work runs from the dialog's confirm button.
  let confirmingClean = $state(false);
  let confirmingVacuum = $state(false);

  async function refreshCleanupStatus(): Promise<void> {
    try {
      const status = await getCleanupStatus();
      lastRun = status.lastRun;
      archives = status.archives;
    } catch {
      // Status is best-effort; the card still renders the form controls.
    }
  }

  onMount(refreshCleanupStatus);

  async function handleCleanNow(): Promise<void> {
    cleanupError = null;
    cleaning = true;
    try {
      lastRun = await runCleanupNow();
      await refreshCleanupStatus();
    } catch (e) {
      cleanupError = errorText(e, $t('Cleanup failed'));
    } finally {
      cleaning = false;
      confirmingClean = false;
    }
  }

  async function handleVacuum(): Promise<void> {
    cleanupError = null;
    vacuuming = true;
    try {
      await vacuumDatabase();
    } catch (e) {
      cleanupError = errorText(e, $t('Compaction failed'));
    } finally {
      vacuuming = false;
      confirmingVacuum = false;
    }
  }

  // Retention windows: one row per data kind — an on/off switch, and (where the kind has
  // its own window) the number of days. Same fields and bounds as before.
  type WindowRow = {
    title: () => string;
    enabled:
      | 'telemetry_cleanup_enabled'
      | 'payloads_cleanup_enabled'
      | 'memory_messages_cleanup_enabled'
      | 'oauth_usage_cleanup_enabled'
      | 'memory_jobs_cleanup_enabled'
      | 'memory_derived_cleanup_enabled';
    days?:
      | 'telemetry_retention_days'
      | 'memory_messages_retention_days'
      | 'oauth_usage_retention_days'
      | 'memory_jobs_retention_days'
      | 'memory_derived_retention_days';
    note: () => string;
  };
  const windows: WindowRow[] = [
    {
      title: () => $t('Decision records (routing/cost telemetry)'),
      enabled: 'telemetry_cleanup_enabled',
      days: 'telemetry_retention_days',
      note: () => $t('days · archived'),
    },
    {
      title: () => $t('Request payloads and session transcripts'),
      enabled: 'payloads_cleanup_enabled',
      note: () =>
        $t('uses the content window above · full payloads archived, inactive sessions deleted'),
    },
    {
      title: () => $t('Raw conversation messages'),
      enabled: 'memory_messages_cleanup_enabled',
      days: 'memory_messages_retention_days',
      note: () => $t('days · archived · highest training value (opt-in)'),
    },
    {
      title: () => $t('OAuth usage counters'),
      enabled: 'oauth_usage_cleanup_enabled',
      days: 'oauth_usage_retention_days',
      note: () => $t('days · deleted'),
    },
    {
      title: () => $t('Finished memory jobs'),
      enabled: 'memory_jobs_cleanup_enabled',
      days: 'memory_jobs_retention_days',
      note: () => $t('days · deleted'),
    },
    {
      title: () => $t('Derived memory (observations & facts)'),
      enabled: 'memory_derived_cleanup_enabled',
      days: 'memory_derived_retention_days',
      note: () => $t('days · deleted (opt-in)'),
    },
  ];
</script>

<section class="page gap-6">
  <PageHeader
    title={$t('Settings')}
    description={$t('Runtime settings that take effect immediately, no restart needed.')}
  />

  {#if loadError}
    <p class="alert-error" role="alert">{loadError}</p>
  {/if}

  {#if data.settings}
    <div class="@container">
      <div
        class="grid grid-cols-1 items-start gap-x-8 gap-y-4 @4xl:grid-cols-[13rem_minmax(0,1fr)]"
      >
        <!-- Section index: horizontal tabs on a phone, a sticky list beside the sections on
             wider screens. The current section is also in the address (?section=). -->
        <nav
          aria-label={$t('Settings sections')}
          class="sticky top-0 z-10 -mx-4 flex gap-1 overflow-x-auto border-b border-border-hair bg-canvas/95 px-4 py-2 backdrop-blur md:-mx-8 md:px-8 @4xl:top-4 @4xl:mx-0 @4xl:flex-col @4xl:overflow-visible @4xl:border-b-0 @4xl:bg-transparent @4xl:p-0 @4xl:backdrop-blur-none"
        >
          {#each SETTINGS_SECTIONS as id (id)}
            <a
              href={`?section=${id}`}
              aria-current={current === id ? 'true' : undefined}
              onclick={(event) => goToSection(id, event)}
              class="flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-control px-3 text-sm transition-colors fine:min-h-8 {current ===
              id
                ? 'bg-brand-soft font-semibold text-ink'
                : 'text-ink-muted hover:bg-slate-100 hover:text-ink'}">{sectionTitle[id]}</a
            >
          {/each}
        </nav>

        <div class="flex min-w-0 flex-col gap-10">
          <!-- ——— Traffic controls ——— -->
          <section id="traffic" class="@container flex scroll-mt-16 flex-col gap-3">
            <div class="flex flex-col gap-1">
              <h2 class="section-header">{$t('Traffic controls')}</h2>
              <p class="section-desc">{$t('Routing, limits, queues, and request shaping.')}</p>
            </div>

            <div
              class="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-2 @min-[100rem]:grid-cols-3"
            >
              <section class="card @container flex flex-col gap-3 text-sm">
                <h3 class="text-base font-semibold text-slate-900">{$t('Routing')}</h3>
                <SettingRow
                  title={$t('Default fallback lane')}
                  help={$t(
                    'Where a request lands when the classifier cannot decide or nothing else matches. Complexity tiers (simple/medium/complex) are unaffected. Defaults to balanced.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <Select
                      {id}
                      aria-describedby={describedby}
                      data-testid="default-lane"
                      class="w-64"
                      bind:value={form.default_lane}
                      options={plainOptions(laneOptions)}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Visual context compression')}
                  help={$t(
                    'Off by default. Observe records would-apply telemetry without changing requests.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <Select
                      {id}
                      aria-describedby={describedby}
                      data-testid="visual-context-compression"
                      class="w-64"
                      bind:value={form.visual_context_compression}
                      options={VISUAL_CONTEXT_COMPRESSION_OPTIONS.map((mode) => ({
                        value: mode,
                        label: visualCompressionLabels[mode],
                      }))}
                    />
                  {/snippet}
                </SettingRow>
              </section>

              <section class="card @container flex flex-col gap-3 text-sm">
                <h3 class="text-base font-semibold text-slate-900">{$t('Rate limiting')}</h3>
                <SettingRow
                  title={$t('Enable rate limiting')}
                  help={$t('Apply the configured per-key request and token limits.')}
                >
                  {#snippet control({ id, describedby, label })}
                    <Switch
                      {id}
                      aria-describedby={describedby}
                      {label}
                      data-testid="rate-limit-enabled"
                      bind:checked={form.rate_limit_enabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Default requests per minute (RPM)')}
                  help={$t(
                    'The fallback limit for any key without its own per-key value. 0 means unlimited.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="0"
                      step="1"
                      data-testid="rate-limit-default-rpm"
                      class="input-sm w-40"
                      bind:value={form.rate_limit_default_rpm}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Default tokens per minute (TPM)')}
                  help={$t(
                    'The fallback limit for any key without its own per-key value. 0 means unlimited.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="0"
                      step="1"
                      data-testid="rate-limit-default-tpm"
                      class="input-sm w-40"
                      bind:value={form.rate_limit_default_tpm}
                    />
                  {/snippet}
                </SettingRow>
              </section>

              <section class="card @container flex flex-col gap-3 text-sm">
                <h3 class="text-base font-semibold text-slate-900">{$t('Request queueing')}</h3>
                <SettingRow
                  title={$t('Queue requests over a key’s concurrency limit')}
                  help={$t(
                    'When an API key exceeds its max concurrent requests, extra requests wait in line instead of being rejected immediately. Suits agents that fire parallel tool calls.',
                  )}
                >
                  {#snippet control({ id, describedby, label })}
                    <Switch
                      {id}
                      aria-describedby={describedby}
                      {label}
                      data-testid="concurrency-queue-enabled"
                      bind:checked={form.concurrency_queue_enabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Process-wide concurrent requests')}
                  help={$t(
                    '0 disables the process-wide cap. The queue toggle above remains the master switch.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="0"
                      max="1000"
                      step="1"
                      data-testid="global-concurrency-limit"
                      class="input-sm w-40"
                      bind:value={form.global_concurrency_limit}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Minimum queue size')}
                  help={$t('Fixed lower bound on how many requests may wait.')}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="1"
                      max="100"
                      step="1"
                      data-testid="concurrency-queue-min-size"
                      class="input-sm w-40"
                      bind:value={form.concurrency_queue_min_size}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Queue size multiplier')}
                  help={$t(
                    'Max queue = MAX(multiplier × key limit, minimum). 0 uses the minimum only.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="0"
                      step="0.5"
                      data-testid="concurrency-queue-multiplier"
                      class="input-sm w-40"
                      bind:value={form.concurrency_queue_size_multiplier}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Key queue wait timeout (ms)')}
                  help={$t('Waiting longer than this returns 429.')}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="5000"
                      max="300000"
                      step="1000"
                      data-testid="concurrency-queue-timeout"
                      class="input-sm w-40"
                      bind:value={form.concurrency_queue_wait_timeout_ms}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Serialize user messages per subscription account')}
                  help={$t(
                    'Runs user-message requests to the same OAuth account one at a time with a minimum gap, to avoid tripping upstream rate limits. Tool results and assistant continuations are never queued.',
                  )}
                >
                  {#snippet control({ id, describedby, label })}
                    <Switch
                      {id}
                      aria-describedby={describedby}
                      {label}
                      data-testid="user-message-queue-enabled"
                      bind:checked={form.user_message_queue_enabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Gap between requests (ms)')}
                  help={$t('Minimum time between one request finishing and the next starting.')}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="0"
                      max="10000"
                      step="50"
                      data-testid="user-message-queue-delay"
                      class="input-sm w-40"
                      bind:value={form.user_message_queue_delay_ms}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Account queue wait timeout (ms)')}
                  help={$t('Waiting longer than this returns 503.')}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="1000"
                      max="300000"
                      step="500"
                      data-testid="user-message-queue-timeout"
                      class="input-sm w-40"
                      bind:value={form.user_message_queue_wait_timeout_ms}
                    />
                  {/snippet}
                </SettingRow>
              </section>
            </div>
          </section>

          <!-- ——— Privacy and content recording ——— -->
          <section id="privacy" class="@container flex scroll-mt-16 flex-col gap-3">
            <div class="flex flex-col gap-1">
              <h2 class="section-header">{$t('Privacy and content recording')}</h2>
              <p class="section-desc">
                {$t('What the gateway keeps about each request, and for how long.')}
              </p>
            </div>

            <div class="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-2">
              <section class="card @container flex flex-col gap-3 text-sm">
                <SettingRow
                  title={$t('Request content storage')}
                  help={$t(
                    'Session mode stores repeated conversation history once, reconstructs each request semantically, and keeps available response snapshots.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <Select
                      {id}
                      aria-describedby={describedby}
                      data-testid="capture-mode"
                      class="w-64"
                      value={captureMode()}
                      options={[
                        { value: 'none', label: $t(enumLabel('payloadMode', 'none')) },
                        { value: 'payload', label: $t(enumLabel('payloadMode', 'payload')) },
                        { value: 'session', label: $t(enumLabel('payloadMode', 'session')) },
                      ]}
                      onchange={(value) => setCaptureMode(value)}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Keep request/session content for (days)')}
                  help={$t(
                    'Full payloads expire by request age; whole session transcripts expire after their last activity.',
                  )}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="1"
                      max="3650"
                      data-testid="retention-days"
                      class="input-sm w-40"
                      bind:value={form.payload_retention_days}
                    />
                  {/snippet}
                </SettingRow>
              </section>
              <section class="card flex flex-col gap-1 text-sm">
                <div class="flex flex-col gap-1">
                  <p class="field-help text-amber-600">
                    {$t(
                      'Privacy note: full payload and session modes store request and response content, which may include tool arguments, reasoning, and media. Choose metadata only to store no bodies.',
                    )}
                  </p>
                  <p class="field-help">{$t('Only affects requests made after you save.')}</p>
                  <p class="field-help">
                    {$t('A single key can have its own setting.')}
                    <a class="link-inline" href={`${base}/keys`}>{$t('API Keys')}</a>
                  </p>
                </div>
              </section>
            </div>
          </section>

          <!-- ——— Logging ——— -->
          <section id="logging" class="@container flex scroll-mt-16 flex-col gap-3">
            <div class="flex flex-col gap-1">
              <h2 class="section-header">{$t('Logging')}</h2>
            </div>
            <div class="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-2">
              <section class="card @container flex flex-col gap-3 text-sm">
                <SettingRow
                  title={$t('Log level')}
                  help={$t('How much detail the gateway writes to its logs.')}
                >
                  {#snippet control({ id, describedby })}
                    <Select
                      {id}
                      aria-describedby={describedby}
                      data-testid="log-level"
                      class="w-64"
                      bind:value={form.log_level}
                      options={LOG_LEVEL_OPTIONS.map((level) => ({
                        value: level,
                        label: logLevelLabels[level],
                      }))}
                    />
                  {/snippet}
                </SettingRow>
              </section>
            </div>
          </section>

          <!-- ——— Data retention & cleanup ——— -->
          <section id="retention" class="@container flex scroll-mt-16 flex-col gap-3">
            <div class="flex flex-col gap-1">
              <h2 class="section-header">{$t('Data retention & cleanup')}</h2>
              <p class="section-desc">
                {$t(
                  'A scheduled sweep deletes old data per the windows below. Training/audit data is archived to a compressed file before deletion; you can download those archives or clean up immediately.',
                )}
              </p>
            </div>

            <div class="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-2">
              <section class="card @container flex flex-col gap-3 text-sm">
                <h3 class="text-base font-semibold text-slate-900">{$t('Cleanup schedule')}</h3>
                <SettingRow
                  title={$t('Enable automatic cleanup')}
                  help={$t('Master switch. When off, nothing is deleted automatically.')}
                >
                  {#snippet control({ id, describedby, label })}
                    <Switch
                      {id}
                      aria-describedby={describedby}
                      {label}
                      data-testid="cleanup-enabled"
                      bind:checked={form.cleanup_enabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Run every (hours)')}
                  help={$t('Interval changes take effect on the next restart.')}
                >
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="1"
                      max="168"
                      step="1"
                      data-testid="cleanup-interval-hours"
                      class="input-sm w-40"
                      bind:value={form.cleanup_interval_hours}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow title={$t('Archive before deleting')}>
                  {#snippet control({ id, describedby, label })}
                    <Switch
                      {id}
                      aria-describedby={describedby}
                      {label}
                      data-testid="cleanup-archive-enabled"
                      bind:checked={form.cleanup_archive_enabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  title={$t('Compact database automatically')}
                  help={$t(
                    'Runs VACUUM once a day to reclaim deleted disk space. The database is briefly locked while it runs.',
                  )}
                >
                  {#snippet control({ id, describedby, label })}
                    <Switch
                      {id}
                      aria-describedby={describedby}
                      {label}
                      data-testid="vacuum-enabled"
                      bind:checked={form.vacuum_enabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow title={$t('Run at hour (0-23, server local time)')}>
                  {#snippet control({ id, describedby })}
                    <input
                      {id}
                      aria-describedby={describedby}
                      type="number"
                      min="0"
                      max="23"
                      step="1"
                      data-testid="vacuum-hour"
                      class="input-sm w-40"
                      bind:value={form.vacuum_hour}
                      disabled={!form.vacuum_enabled}
                    />
                  {/snippet}
                </SettingRow>
              </section>

              <section class="card @container flex flex-col gap-3 text-sm">
                <h3 class="text-base font-semibold text-slate-900">{$t('Retention windows')}</h3>
                {#each windows as row (row.enabled)}
                  <SettingRow title={row.title()} help={row.note()}>
                    {#snippet control({ id, describedby, label })}
                      <Switch
                        {id}
                        aria-describedby={describedby}
                        {label}
                        bind:checked={form[row.enabled]}
                      />
                      {#if row.days}
                        <input
                          type="number"
                          min="1"
                          max="3650"
                          aria-label={row.title()}
                          class="input-sm w-28"
                          bind:value={form[row.days]}
                        />
                      {/if}
                    {/snippet}
                  </SettingRow>
                {/each}
              </section>
            </div>
          </section>

          <!-- ——— Maintenance: runs now, never part of the save bar ——— -->
          <section id="maintenance" class="@container flex scroll-mt-16 flex-col gap-3">
            <div class="flex flex-col gap-1">
              <h2 class="section-header">{$t('Maintenance actions')}</h2>
              <p class="section-desc">
                {$t(
                  'These actions run immediately. They do not use the save bar, and changes you have not saved are not applied.',
                )}
              </p>
            </div>

            <section class="card flex flex-col gap-3 text-sm">
              {#if cleanupError}
                <p class="alert-error" role="alert">{cleanupError}</p>
              {/if}

              <div class="flex flex-wrap items-center gap-3">
                <button
                  class="btn-secondary"
                  data-testid="cleanup-run-now"
                  onclick={() => (confirmingClean = true)}
                  disabled={cleaning}
                >
                  {cleaning ? $t('Cleaning…') : $t('Clean now')}
                </button>
                <button
                  class="btn-secondary"
                  data-testid="cleanup-vacuum"
                  onclick={() => (confirmingVacuum = true)}
                  disabled={vacuuming}
                >
                  {vacuuming ? $t('Compacting…') : $t('Compact database')}
                </button>
                <span class="field-help"
                  >{$t(
                    '“Clean now” runs immediately; “Compact database” reclaims disk (briefly locks).',
                  )}</span
                >
              </div>

              {#if lastRun}
                <div class="rounded border border-slate-100 p-3 text-xs">
                  <div class="font-medium">
                    {$t('Last run')}: {formatTimestamp(lastRun.finishedAtMs, $locale)}
                    · {lastRun.trigger}
                    · {lastRun.ok ? $t('ok') : $t('with errors')}
                  </div>
                  <ul class="mt-1 flex flex-col gap-0.5">
                    {#each lastRun.tables as row (row.table)}
                      <li>
                        <span class="font-mono">{row.table}</span>:
                        {#if row.skipped}
                          {$t('skipped')}{row.error ? ` (${row.error})` : ''}
                        {:else}
                          {row.deletedRows}
                          {$t('deleted')}{row.archived
                            ? `, ${row.archivedRows} ${$t('archived')}`
                            : ''}
                        {/if}
                      </li>
                    {/each}
                  </ul>
                </div>
              {/if}

              {#if archives.length > 0}
                <div class="flex flex-col gap-1 text-xs">
                  <span class="font-medium">{$t('Archives')}</span>
                  <ul class="flex flex-col gap-0.5">
                    {#each archives as a (a.runId + a.file)}
                      <li class="flex flex-wrap items-center gap-2">
                        <a class="link" href={archiveDownloadUrl(a)} download>{a.runId}/{a.file}</a>
                        <span class="field-help"
                          >{formatBytes(a.bytes)} · {formatTimestamp(a.modifiedMs, $locale)}</span
                        >
                      </li>
                    {/each}
                  </ul>
                </div>
              {/if}
            </section>
          </section>
        </div>
      </div>
    </div>

    {#if confirmingClean}
      <Modal
        label={$t('Clean now')}
        onclose={() => (confirmingClean = false)}
        dismissible={!cleaning}
      >
        <h2 class="section-header">{$t('Run cleanup now?')}</h2>
        <p class="mt-2 text-sm text-amber-800">
          {$t(
            'This deletes old data immediately using the retention windows above. Categories set to archive are saved to a compressed file first, but the deletion itself cannot be undone.',
          )}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            class="btn-secondary"
            disabled={cleaning}
            onclick={() => (confirmingClean = false)}>{$t('Cancel')}</button
          >
          <button type="button" class="btn-primary" disabled={cleaning} onclick={handleCleanNow}>
            {cleaning ? $t('Cleaning…') : $t('Clean now')}
          </button>
        </div>
      </Modal>
    {/if}

    {#if confirmingVacuum}
      <Modal
        label={$t('Compact database')}
        onclose={() => (confirmingVacuum = false)}
        dismissible={!vacuuming}
      >
        <h2 class="section-header">{$t('Compact database now?')}</h2>
        <p class="mt-2 text-sm text-amber-800">
          {$t(
            'This runs VACUUM to reclaim disk space. The database is briefly locked while it runs, so in-flight requests may pause until it finishes.',
          )}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            class="btn-secondary"
            disabled={vacuuming}
            onclick={() => (confirmingVacuum = false)}>{$t('Cancel')}</button
          >
          <button type="button" class="btn-primary" disabled={vacuuming} onclick={handleVacuum}>
            {vacuuming ? $t('Compacting…') : $t('Compact database')}
          </button>
        </div>
      </Modal>
    {/if}

    <EditSaveBar
      count={changeCount}
      {saving}
      {saved}
      {error}
      onsave={handleSave}
      ondiscard={handleDiscard}
    />
  {/if}
</section>
