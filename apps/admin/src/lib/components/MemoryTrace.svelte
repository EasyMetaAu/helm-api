<script lang="ts">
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

<details class="border-t border-border-hair pt-3" data-testid="memory-trace">
  <summary class="cursor-pointer text-body font-medium"
    >{$t('Memory')} · {memory.mode ?? '—'} · {memory.memory_hydrated
      ? $t('Included in context')
      : $t('No context added')}</summary
  >
  <dl class="grid grid-cols-2 gap-2 py-3 text-caption">
    <dt>{$t('Thread signal')}</dt>
    <dd>{memory.thread_source ?? '—'}</dd>
    <dt>{$t('Candidates / included facts')}</dt>
    <dd>{memory.candidates ?? '—'} / {memory.facts_injected ?? '—'}</dd>
    <dt>{$t('Extra input tokens')}</dt>
    <dd>{memory.memory_tokens_injected}</dd>
    <dt>{$t('Input / background job')}</dt>
    <dd>{memory.inbound_status ?? '—'} / {memory.memory_writeback_status}</dd>
    <dt>{$t('Skip reason')}</dt>
    <dd>
      {memory.skip_reason ?? '—'}{#if memory.degraded}
        · {$t('Degraded')}{/if}
    </dd>
  </dl>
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
</details>
