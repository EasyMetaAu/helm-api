<script lang="ts" module>
  export type MemoryTraceInput = {
    mode?: 'off' | 'observe' | 'inject';
    memory_hydrated: boolean;
    skip_reason?: string;
    thread_source?: string | null;
    candidates?: number;
    facts_injected?: number;
    memory_tokens_injected: number;
    inbound_status?: string;
    memory_writeback_status?: string;
    degraded?: boolean;
    evidence_refs?: Array<{ kind: string; id: string; version: string }>;
  };
  export type MemoryEvidenceRef = { kind: 'fact' | 'message' | 'agentcrew'; id: string; version: string };
  export type MemoryTraceLabels = {
    title: string;
    modes: { off: string; observe: string; inject: string };
    /** `{mode} · 1 fact used, {tokens} extra tokens` */
    usedOne: string;
    /** `{mode} · {count} facts used, {tokens} extra tokens` */
    used: string;
    /** `{mode} · Not used: {reason}` */
    skipped: string;
    /** `{mode} · Not used` */
    skippedPlain: string;
    /** Raw skip reason → one sentence. An unknown reason shows as it is. */
    reasons: Record<string, string>;
    /** Raw thread source → where the conversation id came from. */
    threadSources: Record<string, string>;
    notRecognized: string;
    inbound: Record<string, string>;
    writeback: Record<string, string>;
    rowThread: string;
    rowFacts: string;
    /** The label of the chips of the facts that were added to the request. */
    rowUsedFacts: string;
    /** `{candidates} considered, {used} used` */
    factsValue: string;
    rowTokens: string;
    /** `{tokens} tokens` */
    tokensValue: string;
    rowInbound: string;
    rowWriteback: string;
    rowDegraded: string;
    degraded: string;
    caption: string;
    evidenceKinds: { fact: string; message: string; agentcrew: string };
    /** `{kind} · {id} · version {version}` */
    evidenceChip: string;
    unavailable: string;
  };
</script>

<script lang="ts">
  import Disclosure from './Disclosure.svelte';
  import FactGrid from './FactGrid.svelte';

  // What memory did for ONE request, in words: a sentence in the fold header ("Record and use
  // · 1 fact used, 43 extra tokens" or "Record only · Not used: …"), the details as plain
  // rows when opened, and the sources it used as small chips. A viewer that can read sources
  // (the key holder's portal) gets buttons that open the source text under the chips.
  let {
    memory,
    labels,
    formatNumber,
    read,
  }: {
    memory: MemoryTraceInput;
    labels: MemoryTraceLabels;
    formatNumber: (value: number) => string;
    read?: (ref: MemoryEvidenceRef) => Promise<{ text: string }>;
  } = $props();

  let expanded = $state(false);
  let excerpt = $state('');
  let unavailable = $state(false);
  let current = 0;

  $effect(() => {
    if (!expanded) {
      current++;
      excerpt = '';
      unavailable = false;
    }
  });

  async function open(ref: MemoryEvidenceRef): Promise<void> {
    const id = ++current;
    excerpt = '';
    unavailable = false;
    if (!read) return;
    try {
      const result = await read(ref);
      if (current === id) excerpt = result.text;
    } catch {
      if (current === id) unavailable = true;
    }
  }

  const pick = (map: Record<string, string>, value: string | null | undefined): string =>
    value === null || value === undefined || value === ''
      ? '—'
      : Object.hasOwn(map, value)
        ? (map[value] as string)
        : value;

  const modeWord = $derived(memory.mode ? labels.modes[memory.mode] : '—');
  const summary = $derived.by(() => {
    if (memory.memory_hydrated) {
      const count = memory.facts_injected ?? 0;
      return (count === 1 ? labels.usedOne : labels.used)
        .replace('{mode}', modeWord)
        .replace('{count}', formatNumber(count))
        .replace('{tokens}', formatNumber(memory.memory_tokens_injected));
    }
    if (!memory.skip_reason) return labels.skippedPlain.replace('{mode}', modeWord);
    return labels.skipped
      .replace('{mode}', modeWord)
      .replace('{reason}', pick(labels.reasons, memory.skip_reason));
  });

  // Only rows that tell something: a skipped request has no facts and no extra tokens to report.
  const rows = $derived([
    {
      label: labels.rowThread,
      value: memory.thread_source ? pick(labels.threadSources, memory.thread_source) : labels.notRecognized,
    },
    ...(memory.memory_hydrated || (memory.candidates ?? 0) > 0 || (memory.facts_injected ?? 0) > 0
      ? [
          {
            label: labels.rowFacts,
            value: labels.factsValue
              .replace('{candidates}', formatNumber(memory.candidates ?? 0))
              .replace('{used}', formatNumber(memory.facts_injected ?? 0)),
          },
        ]
      : []),
    ...(memory.memory_hydrated || memory.memory_tokens_injected > 0
      ? [
          {
            label: labels.rowTokens,
            value: labels.tokensValue.replace('{tokens}', formatNumber(memory.memory_tokens_injected)),
          },
        ]
      : []),
    ...(memory.inbound_status
      ? [{ label: labels.rowInbound, value: pick(labels.inbound, memory.inbound_status) }]
      : []),
    ...(memory.memory_writeback_status
      ? [{ label: labels.rowWriteback, value: pick(labels.writeback, memory.memory_writeback_status) }]
      : []),
    ...(memory.degraded ? [{ label: labels.rowDegraded, value: labels.degraded }] : []),
  ]);

  function chip(ref: { kind: string; id: string; version: string }): string {
    const kinds: Record<string, string> = labels.evidenceKinds;
    return labels.evidenceChip
      .replace('{kind}', pick(kinds, ref.kind))
      .replace('{id}', ref.id.slice(0, 8))
      .replace('{version}', ref.version);
  }
</script>

{#snippet header()}
  <span class="block whitespace-normal">
    <span class="font-medium">{labels.title}</span>
    <span class="ml-2 font-normal text-ink-muted">{summary}</span>
  </span>
{/snippet}

{#snippet chips()}
  <span class="flex flex-wrap gap-2" data-testid="memory-evidence">
    {#each memory.evidence_refs ?? [] as ref (ref.kind + ref.id + ref.version)}
      {#if read}
        <button type="button" class="evidence-chip" onclick={() => void open(ref as MemoryEvidenceRef)}
          >{chip(ref)}</button
        >
      {:else}
        <span class="evidence-chip">{chip(ref)}</span>
      {/if}
    {/each}
  </span>
{/snippet}

<Disclosure testid="memory-trace" kind="log" bind:open={expanded} {header}>
  <!-- The disclosure body is inset 4px; the rows start where the page's other blocks start. -->
  <div class="-mx-1 flex flex-col gap-3" data-testid="memory-trace-body">
    <FactGrid items={rows} min="26rem" alignLabels testid="memory-trace-rows" />
    {#if (memory.evidence_refs ?? []).length > 0}
      <FactGrid items={[{ label: labels.rowUsedFacts, content: chips }]} min="100%" alignLabels />
    {/if}
    {#if memory.memory_hydrated}
      <p class="text-caption text-ink-muted">{labels.caption}</p>
    {/if}
    {#if unavailable}
      <p class="text-body text-danger-fg" role="alert">{labels.unavailable}</p>
    {/if}
    {#if excerpt}
      <blockquote
        class="rounded bg-canvas px-3 py-2 text-body whitespace-pre-wrap text-ink-body [overflow-wrap:anywhere]"
      >
        {excerpt}
      </blockquote>
    {/if}
  </div>
</Disclosure>
