<script lang="ts" module>
  export type MemoryStatsInput = {
    storage: { activeFacts: number; reflections: number; threads: number };
    queue: { pending: number; running: number; staleRunning: number };
    activity: { lastFactUpdatedAt: string | null; lastReflectionUpdatedAt: string | null };
  };
  export type MemoryStatsLabels = {
    facts: string;
    factsUnit: string;
    summary: string;
    summaryUnit: string;
    conversations: string;
    conversationsUnit: string;
    lastLearned: string;
    /** Shown instead of a time when nothing was learned yet. */
    nothingYet: string;
    background: string;
    backgroundUnit: string;
    /** Under the count while jobs are running. */
    busy: string;
    /** Under the count when jobs are stuck. */
    stuck: string;
  };
</script>

<script lang="ts">
  import StatStrip from './StatStrip.svelte';
  import { stuckOrBusy } from './memory.js';

  // The memory numbers as ONE flat strip (label above, value under it, a number and a time in
  // the same size), the same on the admin list, a memory space, a key page and the key
  // holder's portal. Put it in a card with no title. Every number carries its unit and is
  // written in full (no 10.4K). The background-work cell exists only while there is work, so
  // a healthy gateway shows four cells and nothing about queues.
  let {
    stats,
    labels,
    formatNumber,
    formatTime,
    testid,
  }: {
    /** `null` while the numbers load: the same four cells are drawn as grey bars. */
    stats: MemoryStatsInput | null;
    labels: MemoryStatsLabels;
    formatNumber: (value: number) => string;
    formatTime: (iso: string) => string;
    testid?: string;
  } = $props();

  const lastLearned = $derived.by(() => {
    if (stats === null) return null;
    const times = [stats.activity.lastFactUpdatedAt, stats.activity.lastReflectionUpdatedAt].filter(
      (value): value is string => value !== null,
    );
    if (times.length === 0) return null;
    return times.reduce((a, b) => (new Date(b).getTime() > new Date(a).getTime() ? b : a));
  });

  const items = $derived.by(() => {
    if (stats === null) return [];
    const cells: Array<{
      key: string;
      label: string;
      value: string;
      unit?: string;
      hint?: string;
      tone?: 'warn';
      testid?: string;
    }> = [
      {
        key: 'facts',
        label: labels.facts,
        value: formatNumber(stats.storage.activeFacts),
        unit: labels.factsUnit,
        testid: 'memory-stat-facts',
      },
      {
        key: 'summary',
        label: labels.summary,
        value: formatNumber(stats.storage.reflections),
        unit: labels.summaryUnit,
        testid: 'memory-stat-summary',
      },
      {
        key: 'conversations',
        label: labels.conversations,
        value: formatNumber(stats.storage.threads),
        unit: labels.conversationsUnit,
        testid: 'memory-stat-conversations',
      },
      {
        key: 'last',
        label: labels.lastLearned,
        value: lastLearned === null ? labels.nothingYet : formatTime(lastLearned),
        testid: 'memory-stat-last',
      },
    ];
    const work = stuckOrBusy(stats.queue);
    if (work.state !== 'idle') {
      cells.push({
        key: 'background',
        label: labels.background,
        value: formatNumber(work.count),
        unit: labels.backgroundUnit,
        hint: work.state === 'stuck' ? labels.stuck : labels.busy,
        ...(work.state === 'stuck' ? { tone: 'warn' as const } : {}),
        testid: 'memory-stat-background',
      });
    }
    return cells;
  });
</script>

<!-- While the numbers load, the strip draws its four cells as grey bars in its own grid and
     text sizes, so the card keeps its height when the numbers arrive. -->
<StatStrip {items} placeholders={stats === null ? 4 : 0} density="compact" min="8.5rem" {testid} />
