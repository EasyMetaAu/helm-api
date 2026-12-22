<script lang="ts">
  import { Disclosure, FactGrid } from '@helm/ui';
  let expanded = $state(false);
  $effect(() => {
    if (!expanded) {
      current++;
      excerpt = '';
      unavailable = false;
    }
  });
  import type { MemoryDecision, EvidenceRef } from '@helm/shared';
  import { t } from '$lib/i18n';
  let {
    memory,
    read,
  }: { memory: MemoryDecision; read?: (ref: EvidenceRef) => Promise<{ text: string }> } = $props();
  let excerpt = $state('');
  let unavailable = $state(false);
  let current = 0;
  async function expand(ref: EvidenceRef) {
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
</script>

<Disclosure
  testid="memory-trace"
  kind="log"
  bind:open={expanded}
  label={$t('Memory')}
  summary={(memory.mode ?? '—') +
    ' · ' +
    (memory.memory_hydrated ? $t('Included in context') : $t('No context added'))}
>
  <FactGrid
    layout="rows"
    items={[
      { label: $t('Thread signal'), value: memory.thread_source ?? '—' },
      {
        label: $t('Candidates / included facts'),
        value: (memory.candidates ?? '—') + ' / ' + (memory.facts_injected ?? '—'),
      },
      { label: $t('Extra input tokens'), value: memory.memory_tokens_injected },
      {
        label: $t('Input / background job'),
        value: (memory.inbound_status ?? '—') + ' / ' + memory.memory_writeback_status,
      },
      {
        label: $t('Skip reason'),
        value: (memory.skip_reason ?? '—') + (memory.degraded ? ' · ' + $t('Degraded') : ''),
      },
    ]}
  />
  <p class="text-caption text-ink-muted">
    {$t('Inclusion does not prove the model used this evidence.')}
  </p>
  {#each memory.evidence_refs ?? [] as ref}
    {#if read}<button
        type="button"
        class="btn-secondary max-w-full"
        onclick={() => void expand(ref)}><span class="truncate">{ref.kind} · {ref.id}</span></button
      >
    {:else}<p class="text-caption break-all">{ref.kind} · {ref.id} · {ref.version}</p>{/if}
  {/each}
  {#if unavailable}<p role="alert">
      {$t('The source expired, changed or is no longer available.')}
    </p>{/if}
  {#if excerpt}<blockquote class="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {excerpt}
    </blockquote>{/if}
</Disclosure>
