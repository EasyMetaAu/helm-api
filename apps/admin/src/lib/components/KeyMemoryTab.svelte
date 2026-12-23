<script lang="ts">
  import { onMount } from 'svelte';
  import { Card, EmptyState, MemoryStats, SkeletonRows } from '@helm/ui';
  import { base } from '$app/paths';
  import {
    getMemoryStats,
    type MemoryStats as MemoryStatsData,
    resolveKey,
  } from '$lib/api/memory.js';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { formatNumber, formatTimestamp } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import { memoryStatsLabels } from '$lib/memory-labels.js';

  // The "Memory" part of the key page: a read-only summary of what the gateway remembers for this
  // key (its account and default project memory) plus the way into the memory page, already
  // filtered to this key. Both reads are existing admin APIs; a failed read shows a short
  // note instead of breaking the page (the link still works).
  let {
    key,
    span,
  }: {
    key: ApiKeyView;
    span?: { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };
  } = $props();

  let stats = $state<MemoryStatsData | null>(null);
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
  const empty = $derived(
    stats !== null && stats.storage.activeFacts === 0 && stats.storage.activeReflections === 0,
  );
  // Nothing at all, not even a recorded conversation: a row of zeros adds nothing to the
  // sentence that says so.
  const nothing = $derived(empty && stats !== null && stats.storage.threads === 0);
</script>

<!-- One card on the key page's grid (the page picks its width). It is the target of the section
     bar's "Memory" link. -->
{#snippet openMemory()}
  <a class="btn-secondary" data-testid="open-memory" href={memoryHref}
    >{$t("View this key's memory")} →</a
  >
{/snippet}

<Card
  id="memory"
  title={$t('Memory')}
  {span}
  actions={openMemory}
  padding="none"
  testid="key-memory-section"
>
  <div class="flex flex-col gap-3" data-testid="key-memory">
    <p class="px-[var(--space-card)] text-body text-ink-muted">
      {$t(
        'What Helm has remembered for this key. Everything in the same project shares this memory.',
      )}
    </p>
    {#if loading}
      <div role="status" aria-label={$t('Loading…')}>
        <SkeletonRows rows={1} lines={1} />
      </div>
    {:else if failed}
      <p class="alert-error mx-[var(--space-card)] mb-4" data-testid="key-memory-error">
        {$t('Could not load the memory summary.')}
      </p>
    {:else if stats && !nothing}
      <div class="px-[var(--space-card)] pb-[var(--space-card)]">
        <MemoryStats
          {stats}
          labels={memoryStatsLabels($t)}
          formatNumber={(value) => formatNumber(value, $locale)}
          formatTime={(iso) => formatTimestamp(iso, $locale, { seconds: false })}
          testid="key-memory-stats"
        />
      </div>
    {/if}
  </div>
  {#if empty}
    <div data-testid="key-memory-empty">
      <EmptyState
        title={key.memory_mode === 'off'
          ? $t('Memory is off for this key and nothing has been remembered yet.')
          : $t(
              'Nothing remembered yet. Facts appear here after this key has had a few conversations.',
            )}
      />
    </div>
  {/if}
</Card>
