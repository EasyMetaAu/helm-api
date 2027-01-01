<script lang="ts">
  import ClientPrivacy from './ClientPrivacy.svelte';
  import { errorText } from '$lib/errors';
  import {
    Modal,
    Callout,
    Card,
    CardGrid,
    countFieldChanges,
    FactGrid,
    Page,
    SectionNav,
    Select,
    SettingRow,
    Switch,
  } from '@helm/ui';
  import { plainOptions } from '$lib/select-options';
  import { onMount, untrack } from 'svelte';
  import { base } from '$app/paths';
  import { pushState, replaceState } from '$app/navigation';
  import { page } from '$app/stores';
  import {
    archiveDownloadUrl,
    type CleanupArchiveEntry,
    type CleanupReport,
    getCleanupStatus,
    runCleanupNow,
    type StorageStatus,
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
  import { formatBytes, formatTimestamp } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import {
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
  // The index under the header names the section being read. Clicking an entry scrolls there
  // and adds a history entry; scrolling moves the highlight and rewrites the address (no
  // history entry). Both go through `pushState` / `replaceState`, which are not navigations,
  // so the leave-without-saving guard stays quiet.
  const sectionTitle = $derived<Record<SettingsSection, string>>({
    traffic: $t('Traffic controls'),
    privacy: $t('Privacy and content recording'),
    logging: $t('Logging'),
    retention: $t('Data retention & cleanup'),
    maintenance: $t('Maintenance actions'),
  });
  const sectionItems = $derived(
    SETTINGS_SECTIONS.map((id) => ({ id, label: sectionTitle[id], testid: `settings-nav-${id}` })),
  );
  // The address bar (`location`), not `$page.url`, is the source of truth: the shallow
  // `pushState` / `replaceState` write it at once but never move `page.url`, so after them
  // `$page.url` is stale (a Back that lands on the search it last saw would look unchanged).
  const addressSection = (): SettingsSection =>
    parseSection(new URLSearchParams(location.search).get('section'));
  let activeSection = $state<SettingsSection>(addressSection());
  // The top of the page needs no scroll; a section named in the address does.
  const linkedSection = $derived(
    activeSection === SETTINGS_SECTIONS[0] ? undefined : activeSection,
  );

  function pushSection(id: string): void {
    activeSection = parseSection(id);
    pushState(sectionSearch(location.search, activeSection), {});
  }
  function replaceSection(id: string): void {
    activeSection = parseSection(id);
    replaceState(sectionSearch(location.search, activeSection), {});
  }

  // Back/forward, a pasted link and the sidebar entry change the address: follow it. Our own
  // writes already match `activeSection`, so they re-emit `$page` without a change here.
  $effect(() => {
    void $page; // fires after every navigation, shallow or real
    const id = addressSection();
    if (id === untrack(() => activeSection)) return;
    activeSection = id;
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  });

  // ——— Data cleanup runtime actions (independent of the settings form Save) ———
  let lastRun = $state<CleanupReport | null>(null);
  let archives = $state<CleanupArchiveEntry[]>([]);
  let storage = $state<StorageStatus>();
  const storageMetrics = $derived(
    storage
      ? [
          { label: $t('Database file'), value: formatBytes(storage.databaseBytes) },
          { label: $t('Write-ahead log'), value: formatBytes(storage.walBytes) },
          { label: $t('Free disk space'), value: formatBytes(storage.freeBytes) },
          {
            label: storage.incremental
              ? $t('Reusable pages · incremental reclamation supported')
              : $t('Reusable pages'),
            value: formatBytes(storage.reusableBytes),
          },
          {
            label: $t('Session transcripts · logical size'),
            value: formatBytes(storage.sessionBytes),
          },
          {
            label: $t('Expired transcripts · logical size'),
            value: formatBytes(storage.expiredSessionBytes),
          },
          {
            label: $t('Largest session · logical size'),
            value: formatBytes(storage.largestSessionBytes),
          },
          {
            label: $t('Rolling target per session'),
            value: formatBytes(storage.sessionLimitBytes),
          },
          { label: $t('Sessions'), value: storage.sessionCount },
          { label: $t('Payload records'), value: storage.payloadRows },
          { label: $t('Memory messages'), value: storage.memoryMessages },
          { label: $t('Memory jobs'), value: storage.memoryJobs },
        ]
      : [],
  );
  let overdue = $state(false);
  let running = $state(false);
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
      storage = status.storage;
      overdue = status.overdue ?? false;
      running = status.running ?? false;
    } catch {
      // Status is best-effort; the card still renders the form controls.
    }
  }

  onMount(() => {
    void refreshCleanupStatus();
  });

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

  // Every card is a form of about 34-48rem: one column on a phone, two on a laptop, three and
  // then four on wide and ultrawide pages (page widths 64 / 96 / 128rem). The archive list is
  // a plain list, so on a laptop it takes a whole row.
  const CARD_SPAN = { base: 12, lg: 6, xl: 4, xxl: 3 };
  const ARCHIVES_SPAN = { base: 12, lg: 12, xl: 4, xxl: 3 };
</script>

<Page
  title={$t('Settings')}
  description={$t('Runtime settings that take effect immediately, no restart needed.')}
  canvas
  testid="settings-page"
>
  {#if loadError}
    <Callout tone="danger">{loadError}</Callout>
  {/if}

  {#if data.settings}
    <SectionNav
      items={sectionItems}
      active={linkedSection}
      label={$t('Settings sections')}
      onpush={pushSection}
      onreplace={replaceSection}
      testid="settings-sections"
    />

    <!-- One flowing grid of form cards: 1 column on a phone, 2 on a laptop, 3 and then 4 on
         wide screens, so a card stays about 34-48rem wide and its label sits beside its control.
         The index above points at the first card of each of its sections. -->
    <CardGrid testid="settings-cards">
      <!-- ——— Traffic controls ——— -->
      <Card id="traffic" title={$t('Routing')} span={CARD_SPAN}>
        <div class="setting-rows">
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
                class="w-52"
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
                class="w-52"
                bind:value={form.visual_context_compression}
                options={VISUAL_CONTEXT_COMPRESSION_OPTIONS.map((mode) => ({
                  value: mode,
                  label: visualCompressionLabels[mode],
                }))}
              />
            {/snippet}
          </SettingRow>
        </div>
      </Card>

      <Card title={$t('Rate limiting')} span={CARD_SPAN}>
        <div class="setting-rows">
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
                class="input-sm w-28"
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
                class="input-sm w-28"
                bind:value={form.rate_limit_default_tpm}
              />
            {/snippet}
          </SettingRow>
        </div>
      </Card>

      <Card title={$t('Request queueing')} span={CARD_SPAN}>
        <div class="setting-rows">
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
                class="input-sm w-28"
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
                class="input-sm w-28"
                bind:value={form.concurrency_queue_min_size}
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            title={$t('Queue size multiplier')}
            help={$t(
              'The line can hold this many times the key’s limit, but never fewer than the minimum above. 0 always uses the minimum.',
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
                class="input-sm w-28"
                bind:value={form.concurrency_queue_size_multiplier}
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            title={$t('Key queue wait timeout (ms)')}
            help={$t('A request that waits longer than this is turned away as too busy.')}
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
                class="input-sm w-28"
                bind:value={form.concurrency_queue_wait_timeout_ms}
              />
            {/snippet}
          </SettingRow>
        </div>
      </Card>

      <Card title={$t('Subscription account queue')} span={CARD_SPAN}>
        <div class="setting-rows">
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
                class="input-sm w-28"
                bind:value={form.user_message_queue_delay_ms}
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            title={$t('Account queue wait timeout (ms)')}
            help={$t(
              'A request that waits longer than this is turned away as temporarily unavailable.',
            )}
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
                class="input-sm w-28"
                bind:value={form.user_message_queue_wait_timeout_ms}
              />
            {/snippet}
          </SettingRow>
        </div>
      </Card>

      <!-- ——— Privacy and content recording ——— -->
      <Card
        id="privacy"
        title={$t('Privacy and content recording')}
        meta={$t('What the gateway keeps about each request, and for how long.')}
        span={CARD_SPAN}
      >
        <div class="flex flex-col gap-4">
          <div class="setting-rows">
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
                  class="input-sm w-28"
                  bind:value={form.payload_retention_days}
                />
              {/snippet}
            </SettingRow>
            <ClientPrivacy />
          </div>
          <Callout tone="warn">
            {$t(
              'Privacy note: full payload and session modes store request and response content, which may include tool arguments, reasoning, and media. Choose metadata only to store no bodies.',
            )}
          </Callout>
          <div class="flex flex-col gap-1 text-caption text-ink-muted">
            <p>{$t('Only affects requests made after you save.')}</p>
            <p>
              {$t('A single key can have its own setting.')}
              <a class="link-inline" href={`${base}/keys`}>{$t('API Keys')}</a>
            </p>
          </div>
        </div>
      </Card>

      <!-- ——— Logging ——— -->
      <Card id="logging" title={$t('Logging')} span={CARD_SPAN} fit>
        <div class="setting-rows">
          <SettingRow
            title={$t('Log level')}
            help={$t('How much detail the gateway writes to its logs.')}
          >
            {#snippet control({ id, describedby })}
              <Select
                {id}
                aria-describedby={describedby}
                data-testid="log-level"
                class="w-52"
                bind:value={form.log_level}
                options={LOG_LEVEL_OPTIONS.map((level) => ({
                  value: level,
                  label: logLevelLabels[level],
                }))}
              />
            {/snippet}
          </SettingRow>
        </div>
      </Card>

      <!-- ——— Data retention & cleanup ——— -->
      <Card id="retention" title={$t('Cleanup schedule')} span={CARD_SPAN}>
        <div class="flex flex-col gap-4">
          <p class="text-body text-ink-muted">
            {$t(
              'A scheduled sweep deletes old data per the windows below. Training/audit data is archived to a compressed file before deletion; you can download those archives or clean up immediately.',
            )}
          </p>
          <div class="setting-rows">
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
              help={$t(
                'Changes apply after saving. Overdue runs resume automatically after restart.',
              )}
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
                  class="input-sm w-28"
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
                'Once a day, frees the disk space that deleted data still takes up. The database is briefly locked while it runs.',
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
                  class="input-sm w-28"
                  bind:value={form.vacuum_hour}
                  disabled={!form.vacuum_enabled}
                />
              {/snippet}
            </SettingRow>
          </div>
        </div>
      </Card>

      <Card title={$t('Retention windows')} span={CARD_SPAN}>
        <div class="setting-rows">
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
        </div>
      </Card>

      <!-- ——— Maintenance: runs now, never part of the save bar ——— -->
      {#if storage || running || overdue || (lastRun && !lastRun.ok)}
        <Card title={$t('Storage and cleanup')} span={CARD_SPAN} testid="cleanup-storage">
          <div class="flex flex-col gap-4">
            {#if running}<p role="status">{$t('Cleanup is running.')}</p>{/if}
            {#if overdue}<Callout tone="danger">{$t('Automatic cleanup is overdue.')}</Callout>{/if}
            {#if lastRun && !lastRun.ok}<Callout tone="danger"
                >{$t('The last cleanup reported errors.')}</Callout
              >{/if}
            {#if storage}
              {#if storage.pressure === 'paused'}
                <Callout tone="danger"
                  >{$t('Low disk space. Body capture is paused until space recovers.')}</Callout
                >
              {:else if storage.pressure === 'warning'}
                <Callout tone="danger">{$t('Disk space is running low.')}</Callout>
              {/if}
              <FactGrid items={storageMetrics} min="22rem" />
            {/if}
            <button type="button" class="btn-secondary self-start" onclick={refreshCleanupStatus}
              >{$t('Refresh')}</button
            >
          </div>
        </Card>
      {/if}
      <Card id="maintenance" title={$t('Maintenance actions')} span={CARD_SPAN}>
        <div class="flex flex-col gap-4">
          <p class="text-body text-ink-muted">
            {$t(
              'These actions run immediately. They do not use the save bar, and changes you have not saved are not applied.',
            )}
          </p>
          {#if cleanupError}
            <Callout tone="danger">{cleanupError}</Callout>
          {/if}
          <div class="setting-rows">
            <SettingRow
              title={$t('Delete old data now')}
              help={$t(
                'This deletes old data immediately using the retention windows above. Categories set to archive are saved to a compressed file first, but the deletion itself cannot be undone.',
              )}
            >
              {#snippet control({ id, describedby })}
                <button
                  {id}
                  aria-describedby={describedby}
                  type="button"
                  class="btn-danger-outline"
                  data-testid="cleanup-run-now"
                  onclick={() => (confirmingClean = true)}
                  disabled={cleaning}
                >
                  {cleaning ? $t('Cleaning…') : $t('Clean now')}
                </button>
              {/snippet}
            </SettingRow>
            <SettingRow
              title={$t('Free up disk space')}
              help={$t(
                'This frees up disk space that deleted data still takes up. The database is briefly locked while it runs, so requests in progress may pause until it finishes.',
              )}
            >
              {#snippet control({ id, describedby })}
                <button
                  {id}
                  aria-describedby={describedby}
                  type="button"
                  class="btn-secondary"
                  data-testid="cleanup-vacuum"
                  onclick={() => (confirmingVacuum = true)}
                  disabled={vacuuming}
                >
                  {vacuuming ? $t('Compacting…') : $t('Compact database')}
                </button>
              {/snippet}
            </SettingRow>
          </div>
        </div>
      </Card>

      {#if lastRun}
        <Card
          title={$t('Last run')}
          meta={`${formatTimestamp(lastRun.finishedAtMs, $locale)} · ${lastRun.trigger} · ${lastRun.ok ? $t('ok') : $t('with errors')}`}
          span={CARD_SPAN}
          testid="cleanup-last-run"
        >
          <ul class="divide-y divide-border-hair">
            {#each lastRun.tables as row (row.table)}
              <li
                class="flex flex-wrap justify-between gap-x-4 py-2 text-body first:pt-0 last:pb-0"
              >
                <span class="font-mono text-ink">{row.table}</span>
                <span class="text-ink-muted">
                  {#if row.skipped}
                    {$t('skipped')}{row.error ? ` (${row.error})` : ''}
                  {:else}
                    {row.deletedRows}
                    {$t('deleted')}{row.archived ? `, ${row.archivedRows} ${$t('archived')}` : ''}
                  {/if}
                </span>
              </li>
            {/each}
          </ul>
        </Card>
      {/if}

      {#if archives.length > 0}
        <Card title={$t('Archives')} span={ARCHIVES_SPAN}>
          <ul class="divide-y divide-border-hair">
            {#each archives as a (a.runId + a.file)}
              <li
                class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-body first:pt-0 last:pb-0"
              >
                <a class="link-inline break-all" href={archiveDownloadUrl(a)} download
                  >{a.runId}/{a.file}</a
                >
                <span class="text-caption text-ink-muted"
                  >{formatBytes(a.bytes)} · {formatTimestamp(a.modifiedMs, $locale)}</span
                >
              </li>
            {/each}
          </ul>
        </Card>
      {/if}
    </CardGrid>

    {#if confirmingClean}
      <Modal
        closeLabel={$t('Close')}
        label={$t('Clean now')}
        onclose={() => (confirmingClean = false)}
        dismissible={!cleaning}
      >
        <h2 class="text-heading font-semibold text-ink">{$t('Run cleanup now?')}</h2>
        <p class="mt-2 text-body text-warning-fg">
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
          <button type="button" class="btn-danger" disabled={cleaning} onclick={handleCleanNow}>
            {cleaning ? $t('Cleaning…') : $t('Clean now')}
          </button>
        </div>
      </Modal>
    {/if}

    {#if confirmingVacuum}
      <Modal
        closeLabel={$t('Close')}
        label={$t('Compact database')}
        onclose={() => (confirmingVacuum = false)}
        dismissible={!vacuuming}
      >
        <h2 class="text-heading font-semibold text-ink">{$t('Compact database now?')}</h2>
        <p class="mt-2 text-body text-warning-fg">
          {$t(
            'This frees up disk space that deleted data still takes up. The database is briefly locked while it runs, so requests in progress may pause until it finishes.',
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
</Page>
