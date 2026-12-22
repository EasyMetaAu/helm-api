<script lang="ts">
  import { onMount } from 'svelte';
  import { Card, EmptyState, StatStrip } from '@helm/ui';
  import { base } from '$app/paths';
  import { getMemoryStats, type MemoryStats, resolveKey } from '$lib/api/memory.js';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { formatNumber, formatTimestamp } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';

  // The "Memory" part of the key page: a read-only summary of what the gateway remembers for this
  // key (its account and default project scope) plus the way into the memory page, already
  // filtered to this key. Both reads are existing admin APIs; a failed read shows a short
  // note instead of breaking the page (the link still works).
  let {
    key,
    span,
  }: {
    key: ApiKeyView;
    span?: { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };
  } = $props();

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
  const items = $derived(
    stats
      ? [
          {
            key: 'facts',
            label: $t('Remembered facts'),
            value: formatNumber(stats.storage.activeFacts, $locale),
            testid: 'memory-facts',
          },
          {
            key: 'reflections',
            label: $t('Summaries'),
            value: formatNumber(stats.storage.activeReflections, $locale),
            testid: 'memory-reflections',
          },
          {
            key: 'threads',
            label: $t('Conversations'),
            value: formatNumber(stats.storage.threads, $locale),
          },
        ]
      : [],
  );
</script>

<!-- One card on the key page's grid (the page picks its width). It is the target of the section
     bar's "Memory" link. -->
{#snippet openMemory()}
  <a class="btn-secondary" data-testid="open-memory" href={memoryHref}
    >{$t('View memory for this key')} →</a
  >
{/snippet}

<Card id="memory" title={$t('Memory')} {span} actions={openMemory} testid="key-memory-section">
  <!-- A wide card puts the sentence and the numbers on one row; a narrow one stacks them. The
       way in sits on the card header. -->
  <div
    class="flex flex-col gap-4 @3xl:flex-row @3xl:items-center @3xl:justify-between @3xl:gap-10"
    data-testid="key-memory"
  >
    <div class="flex min-w-0 flex-col gap-1.5 @3xl:max-w-md">
      <p class="text-body text-ink-muted">
        {$t(
          'What the gateway has remembered for this key. Memory is shared by everything that uses the same account and project.',
        )}
      </p>
      {#if stats}
        <p class="text-caption text-ink-muted">
          {$t('Last learned')}: {lastLearned ? formatTimestamp(lastLearned, $locale) : '—'}
        </p>
      {/if}
    </div>

    {#if loading}
      <div class="text-body text-ink-muted" role="status">{$t('Loading…')}</div>
    {:else if failed}
      <p class="alert-error" data-testid="key-memory-error">
        {$t('Could not load the memory summary.')}
      </p>
    {:else if stats}
      <div class="@3xl:w-[32rem] @3xl:shrink-0">
        <StatStrip {items} min="8rem" />
      </div>
    {/if}
  </div>
  {#if empty}
    <div class="mt-4" data-testid="key-memory-empty">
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
