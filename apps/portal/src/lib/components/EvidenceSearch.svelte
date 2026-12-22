<script lang="ts">
  import { Disclosure } from '@helm/ui';
  let expanded = $state(false);
  $effect(() => {
    if (!expanded) reset();
  });
  import { mcpTool } from '$lib/api/client';
  import { locale, t } from '$lib/i18n';
  import { formatTimestamp } from '$lib/format';
  import type { EvidenceRef } from '@helm/shared';
  type Hit = {
    ref: EvidenceRef;
    original?: EvidenceRef;
    author: string;
    at: string | null;
    invalidAt?: string | null;
    excerpt: string;
  };
  type Page = { hits: Hit[]; next: number | null; degraded: string[] };
  let query = $state('');
  let source = $state('all');
  let history = $state(false);
  let since = $state('');
  let until = $state('');
  let results = $state<Page | null>(null);
  let pending = $state(false);
  let error = $state('');
  let opened = $state<{ ref: EvidenceRef; text: string; next: number | null } | null>(null);
  let seq = 0;
  function reset() {
    seq++;
    results = null;
    opened = null;
    error = '';
    pending = false;
  }
  async function find(offset = 0) {
    const request = ++seq;
    pending = true;
    error = '';
    opened = null;
    if (!offset) results = null;
    try {
      const page = await mcpTool<Page>('memory_find', {
        query: query.trim(),
        source,
        history,
        offset,
        since: since ? new Date(since).toISOString() : undefined,
        until: until ? new Date(until).toISOString() : undefined,
      });
      if (request !== seq) return;
      results = { ...page, hits: [...(results?.hits ?? []), ...page.hits] };
    } catch {
      if (request === seq) error = $t('Could not search this scope.');
    } finally {
      if (request === seq) pending = false;
    }
  }
  async function open(ref: EvidenceRef, offset = 0) {
    const request = ++seq;
    error = '';
    opened = null;
    pending = true;
    try {
      const page = await mcpTool<{ ref: EvidenceRef; text: string; next: number | null }>(
        'memory_open',
        { ref, offset },
      );
      if (request === seq) opened = page;
    } catch {
      if (request === seq) {
        error = $t('The source expired, changed or is no longer available.');
        results = null;
      }
    } finally {
      if (request === seq) pending = false;
    }
  }
</script>

<div class="px-[var(--space-card)]">
  <Disclosure
    kind="advanced"
    testid="evidence-search"
    triggerTestid="evidence-toggle"
    bind:open={expanded}
    label={$t('Find decisions, conversations and documents')}
  >
    <form
      class="flex flex-wrap items-center gap-3 pt-3"
      onsubmit={(event) => {
        event.preventDefault();
        void find();
      }}
    >
      <input
        type="search"
        class="input min-w-0 grow"
        placeholder={$t('Search by phrase or ID')}
        aria-label={$t('Search by phrase or ID')}
        bind:value={query}
        oninput={reset}
        required
        maxlength="500"
      />
      <select class="input" bind:value={source} onchange={reset} aria-label={$t('Source')}>
        <option value="all">{$t('All sources')}</option>
        <option value="fact">{$t('Decisions')}</option>
        <option value="message">{$t('Conversations')}</option>
        <option value="agentcrew">AgentCrew</option>
      </select>
      <label
        ><input type="checkbox" bind:checked={history} onchange={reset} />
        {$t('Include past decisions')}</label
      >
      <button type="submit" class="btn-primary" disabled={pending || !query.trim()}
        >{$t('Search')}</button
      >
      <div class="w-full">
        <Disclosure kind="advanced" density="inline" label={$t('Time range')}>
          <div class="flex flex-wrap gap-2">
            <label
              >{$t('From')}
              <input
                type="datetime-local"
                class="input"
                bind:value={since}
                onchange={reset}
              /></label
            >
            <label
              >{$t('Until')}
              <input
                type="datetime-local"
                class="input"
                bind:value={until}
                onchange={reset}
              /></label
            >
          </div>
        </Disclosure>
      </div>
    </form>
    {#if pending}<p role="status">{$t('Loading…')}</p>{/if}
    {#if error}<p class="text-danger" role="alert">{error}</p>{/if}
    {#if results}
      {#if results.degraded.length}<p role="status">
          {$t('AgentCrew is unavailable. Only local sources can be shown.')}
        </p>{/if}
      {#each results.hits as hit}
        <div class="border-t border-border-hair py-3">
          <p class="text-caption text-ink-muted">
            {hit.ref.kind === 'agentcrew'
              ? 'AgentCrew'
              : hit.ref.kind === 'fact'
                ? $t('Decisions')
                : $t('Conversations')} · {hit.author}{#if hit.at}
              · {formatTimestamp(hit.at, $locale)}{/if}{#if hit.invalidAt}
              → {formatTimestamp(hit.invalidAt, $locale)} · {$t('Superseded')}{/if}
          </p>
          <button
            type="button"
            class="block text-left break-words [overflow-wrap:anywhere] underline"
            onclick={() => void open(hit.ref)}>{hit.excerpt}</button
          >
          {#if hit.original}<button
              type="button"
              class="btn-secondary"
              onclick={() => hit.original && void open(hit.original)}>{$t('Open original')}</button
            >{/if}
          {#if opened && (opened.ref.id === hit.ref.id || opened.ref.id === hit.original?.id)}
            <blockquote
              class="mt-2 border-l-2 border-border-hair pl-3 whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {opened.text}
            </blockquote>
            {#if opened.next !== null}<button
                type="button"
                class="btn-secondary"
                onclick={() => opened && opened.next !== null && void open(opened.ref, opened.next)}
                >{$t('Continue reading')}</button
              >{/if}
          {/if}
        </div>
      {:else}<p role="status">{$t('No matching evidence in this scope.')}</p>{/each}
      {#if results.next !== null}<button
          type="button"
          class="btn-secondary"
          disabled={pending}
          onclick={() => results && results.next !== null && void find(results.next)}
          >{$t('Load more')}</button
        >{/if}
    {/if}
  </Disclosure>
</div>
