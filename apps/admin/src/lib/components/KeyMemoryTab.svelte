<script lang="ts">
  import { onMount } from 'svelte';
  import { base } from '$app/paths';
  import { getMemoryStats, type MemoryStats, resolveKey } from '$lib/api/memory.js';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { formatNumber, formatTimestamp } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';

  // The "Memory" tab of a key: a read-only summary of what the gateway remembers for this
  // key (its account and default project scope) plus the way into the memory page, already
  // filtered to this key. Both reads are existing admin APIs; a failed read shows a short
  // note instead of breaking the page (the link still works).
  let { key }: { key: ApiKeyView } = $props();

  let stats = $state<MemoryStats | null>(null);
  let loading = $state(true);
  let failed = $state(false);

  onMount(() => {
    void (async () => {
      try {
        const scope = await resolveKey(key.key_id);
        stats = await getMemoryStats({
          accountId: scope.accountId,
          ...(scope.projectId ? { projectId: scope.projectId } : {}),
        });
      } catch {
        failed = true;
      } finally {
        loading = false;
      }
    })();
  });

  const memoryHref = $derived(`${base}/memory?key=${encodeURIComponent(key.key_id)}`);
  const lastLearned = $derived(
    stats?.activity.lastFactUpdatedAt ?? stats?.activity.lastReflectionUpdatedAt ?? null,
  );
  const empty = $derived(
    stats !== null && stats.storage.activeFacts === 0 && stats.storage.activeReflections === 0,
  );
</script>

<section class="flex flex-col gap-4" data-testid="key-memory">
  <p class="section-desc">
    {$t(
      'What the gateway has remembered for this key. Memory is shared by everything that uses the same account and project.',
    )}
  </p>

  {#if loading}
    <div class="text-sm text-ink-muted" role="status">{$t('Loading…')}</div>
  {:else if failed}
    <p class="alert-error" data-testid="key-memory-error">
      {$t('Could not load the memory summary.')}
    </p>
  {:else if stats}
    <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4 lg:gap-4">
      <div class="card kpi" data-testid="memory-facts">
        <div class="kpi-label">{$t('Remembered facts')}</div>
        <div class="kpi-value">{formatNumber(stats.storage.activeFacts, $locale)}</div>
      </div>
      <div class="card kpi" data-testid="memory-reflections">
        <div class="kpi-label">{$t('Summaries')}</div>
        <div class="kpi-value">{formatNumber(stats.storage.activeReflections, $locale)}</div>
      </div>
      <div class="card kpi">
        <div class="kpi-label">{$t('Conversations')}</div>
        <div class="kpi-value">{formatNumber(stats.storage.threads, $locale)}</div>
      </div>
      <div class="card kpi">
        <div class="kpi-label">{$t('Last learned')}</div>
        <div class="kpi-value text-base">
          {lastLearned ? formatTimestamp(lastLearned, $locale) : '—'}
        </div>
      </div>
    </div>
    {#if empty}
      <div class="empty-state" data-testid="key-memory-empty">
        {key.memory_mode === 'off'
          ? $t('Memory is off for this key and nothing has been remembered yet.')
          : $t(
              'Nothing remembered yet. Facts appear here after this key has had a few conversations.',
            )}
      </div>
    {/if}
  {/if}

  <p class="text-sm text-ink-muted">
    {$t('Memory mode')}:
    <span class="text-ink-body">{$t(enumLabel('memoryMode', key.memory_mode))}</span
    >{#if key.memory_project_id}
      · {$t('Project')}: <span class="font-mono text-ink-body">{key.memory_project_id}</span>{/if}
  </p>
  <div>
    <a class="btn-secondary" data-testid="open-memory" href={memoryHref}
      >{$t('View memory for this key')} →</a
    >
  </div>
</section>
