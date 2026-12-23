<script lang="ts">
  import { DayRangePicker, Checkbox, InfiniteSentinel, Select } from "@helm/ui";
  import { untrack } from "svelte";
  import { mcpTool } from "$lib/api/client";
  import { locale, t } from "$lib/i18n";
  import { formatTimestamp } from "$lib/format";
  import type { EvidenceRef } from "@helm/shared";

  // Look things up in what was actually said, not just in the facts Helm kept. One card on
  // the memory page: a search row, then the matches as rows. A row opens in place (the full
  // text, with "Continue reading" for a long one) and the list loads as you scroll.
  type Hit = {
    ref: EvidenceRef;
    original?: EvidenceRef;
    author: string;
    at: string | null;
    invalidAt?: string | null;
    excerpt: string;
  };
  type Page = { hits: Hit[]; next: number | null; degraded: string[] };

  let query = $state("");
  let source = $state("all");
  let history = $state(false);
  let start = $state("");
  let end = $state("");
  let results = $state<Page | null>(null);
  let pending = $state(false);
  let error = $state("");
  // What the last search was for, so "nothing matched" can name it; and what to run again.
  let searched = $state("");
  let again = $state<(() => void) | null>(null);
  let opened = $state<{
    ref: EvidenceRef;
    text: string;
    next: number | null;
  } | null>(null);
  let seq = 0;

  function reset() {
    seq++;
    results = null;
    opened = null;
    error = "";
    pending = false;
  }
  // A new filter or a new day range clears what the last search showed.
  $effect(() => {
    void start;
    void end;
    untrack(reset);
  });

  // The picker keeps local days; the search wants moments: the start of the first day and
  // the very end of the last.
  const since = $derived(
    start ? new Date(`${start}T00:00:00`).toISOString() : undefined,
  );
  const until = $derived(
    end ? new Date(`${end}T23:59:59.999`).toISOString() : undefined,
  );

  async function find(offset = 0) {
    const request = ++seq;
    pending = true;
    error = "";
    opened = null;
    again = () => void find(offset);
    if (!offset) {
      results = null;
      searched = query.trim();
    }
    try {
      const page = await mcpTool<Page>("memory_find", {
        query: query.trim(),
        source,
        history,
        offset,
        since,
        until,
      });
      if (request !== seq) return;
      results = { ...page, hits: [...(results?.hits ?? []), ...page.hits] };
    } catch {
      if (request === seq) error = $t("Could not search this memory.");
    } finally {
      if (request === seq) pending = false;
    }
  }

  async function open(ref: EvidenceRef, offset = 0) {
    const request = ++seq;
    error = "";
    opened = null;
    pending = true;
    again = null; // an expired source will not come back: no "try again" for it
    try {
      const page = await mcpTool<{
        ref: EvidenceRef;
        text: string;
        next: number | null;
      }>("memory_open", { ref, offset });
      if (request === seq) opened = page;
    } catch {
      if (request === seq) {
        error = $t("The source expired, changed or is no longer available.");
        results = null;
      }
    } finally {
      if (request === seq) pending = false;
    }
  }

  // "Conversation · 12月22日 12:50", and for a replaced decision "Fact · 12月21日 17:12 → 12月22日 18:00 · Replaced".
  function hitCaption(hit: Hit): string {
    const day = (iso: string) =>
      formatTimestamp(iso, $locale, { seconds: false });
    const when = hit.at
      ? hit.invalidAt
        ? `${day(hit.at)} → ${day(hit.invalidAt)}`
        : day(hit.at)
      : null;
    return [
      sourceWord(hit.ref.kind),
      when,
      hit.invalidAt ? $t("Replaced") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  const sourceWord = (kind: string) =>
    kind === "agentcrew"
      ? $t("AgentCrew")
      : kind === "fact"
        ? $t("Fact")
        : $t("Conversation");
</script>

<div>
  <p class="mb-3 text-body text-ink-muted">
    {$t("Search what was actually said, not only the facts Helm kept.")}
  </p>
  <form
    class="flex flex-wrap items-center gap-3"
    onsubmit={(event) => {
      event.preventDefault();
      void find();
    }}
  >
    <input
      type="search"
      class="input min-w-0 grow basis-64"
      placeholder={$t("Search by phrase or ID")}
      aria-label={$t("Search by phrase or ID")}
      bind:value={query}
      oninput={reset}
      required
      maxlength="500"
    />
    <Select
      bind:value={source}
      onchange={reset}
      aria-label={$t("Source")}
      options={[
        { value: "all", label: $t("All sources") },
        { value: "fact", label: $t("Facts") },
        { value: "message", label: $t("Conversations") },
        { value: "agentcrew", label: $t("AgentCrew") },
      ]}
    />
    <DayRangePicker bind:start bind:end />
    <Checkbox
      bind:checked={history}
      onchange={reset}
      label={$t("Include replaced decisions")}
    />
    <button
      type="submit"
      class="btn-primary"
      disabled={pending || !query.trim()}>{$t("Search")}</button
    >
  </form>

  {#if pending && !results}<p
      class="mt-3 text-body text-ink-muted"
      role="status"
    >
      {$t("Loading…")}
    </p>{/if}
  {#if error}
    <div
      class="mt-3 flex flex-wrap items-center gap-3"
      data-testid="evidence-error"
    >
      <p class="text-body text-danger-fg" role="alert">{error}</p>
      {#if again}
        <button type="button" class="btn-secondary" onclick={() => again?.()}
          >{$t("Try again")}</button
        >
      {/if}
    </div>
  {/if}
  {#if results}
    <div class="mt-3" data-testid="evidence-results">
      {#if results.degraded.length}<p
          class="mb-2 text-caption text-ink-muted"
          role="status"
        >
          {$t("AgentCrew is unavailable. Only local sources can be shown.")}
        </p>{/if}
      {#each results.hits as hit, at (at)}
        <div
          class="border-t border-border-hair py-3"
          data-testid="evidence-hit"
        >
          <p class="text-caption text-ink-muted">
            {hitCaption(hit)}
          </p>
          <button
            type="button"
            class="mt-1 block w-full text-left text-body text-ink-body [overflow-wrap:anywhere] hover:text-ink-strong"
            aria-expanded={opened?.ref.id === hit.ref.id}
            onclick={() => void open(hit.ref)}>{hit.excerpt}</button
          >
          {#if hit.original}<button
              type="button"
              class="btn-secondary mt-2"
              onclick={() => hit.original && void open(hit.original)}
              >{$t("Open original")}</button
            >{/if}
          {#if opened && (opened.ref.id === hit.ref.id || opened.ref.id === hit.original?.id)}
            <blockquote
              class="mt-2 whitespace-pre-wrap border-l-2 border-border-hair pl-3 text-body text-ink-body [overflow-wrap:anywhere]"
            >
              {opened.text}
            </blockquote>
            {#if opened.next !== null}<button
                type="button"
                class="btn-secondary mt-2"
                onclick={() =>
                  opened &&
                  opened.next !== null &&
                  void open(opened.ref, opened.next)}
                >{$t("Continue reading")}</button
              >{/if}
          {/if}
        </div>
      {:else}
        <div
          class="flex flex-col gap-1 border-t border-border-hair pt-3"
          role="status"
          data-testid="evidence-empty"
        >
          <p class="text-body font-medium text-ink-body">
            {$t("Nothing matched “{query}”", { query: searched })}
          </p>
          <p class="text-body text-ink-muted">
            {$t("Try fewer words, another source, or a wider date range.")}
          </p>
        </div>
      {/each}
      {#if results.next !== null}
        <InfiniteSentinel
          onvisible={() => {
            if (!pending && results && results.next !== null)
              void find(results.next);
          }}
          watch={results.hits.length}
        />
        {#if pending}<p class="text-caption text-ink-muted" role="status">
            {$t("Loading…")}
          </p>{/if}
      {/if}
    </div>
  {/if}
</div>
