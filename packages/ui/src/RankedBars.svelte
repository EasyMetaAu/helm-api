<script lang="ts">
  import { formatShare, type ModelRankRow } from './chart/shape.js';

  // A ranked list with a horizontal bar per row: name, bar, share, value. Used for "tokens by
  // model". The name is never cut: it wraps at a dash or slash, and the first rows stay in
  // plain sight (no hover needed). The long tail folds into one "Other" row with a labelled
  // button that expands the rest in place (and folds them back).
  //
  // Bars are drawn relative to the largest row so the small ones stay readable; the exact
  // share is the number beside the bar. Bars are decoration: the numbers carry the meaning.
  // On a narrow page the name takes its own line above the bar.
  //
  // A row that carries a `color` (its donut slice) gets a dot before the name and a bar in that
  // colour, so a donut beside the list reads as one chart. Without a colour: one plain bar.
  let {
    top,
    other = null,
    rest = [],
    format,
    expandLabel,
    collapseLabel,
    label,
    testid = 'ranked-bars',
  }: {
    top: ModelRankRow[];
    /** The folded tail as one row (null when nothing is folded). */
    other?: ModelRankRow | null;
    /** The folded models by name, shown instead of `other` once expanded. */
    rest?: ModelRankRow[];
    /** Formats a row's value (e.g. tokens as `6.4B`). */
    format: (value: number) => string;
    expandLabel?: string;
    collapseLabel?: string;
    /** Accessible name of the list. */
    label?: string;
    /** Prefix of the test ids: `<id>-list`, `<id>-row`, `<id>-name`, `<id>-toggle`. */
    testid?: string;
  } = $props();

  let expanded = $state(false);

  const rows = $derived(
    expanded && rest.length > 0 ? [...top, ...rest] : [...top, ...(other ? [other] : [])],
  );
  const maxShare = $derived(Math.max(1e-9, ...rows.map((row) => row.share)));
  const canExpand = $derived(Boolean(other) && rest.length > 0);
</script>

<div class="@container flex flex-col gap-3" data-ui="ranked-bars">
  <ul
    aria-label={label}
    data-testid="{testid}-list"
    class="grid gap-x-3 gap-y-2 [grid-template-columns:minmax(0,1fr)_auto_auto] @min-[40rem]:gap-x-4 @min-[40rem]:gap-y-3 @min-[40rem]:[grid-template-columns:fit-content(24rem)_minmax(6rem,1fr)_3rem_4.5rem]"
  >
    {#each rows as row (row.name)}
      <li
        data-testid="{testid}-row"
        class="grid items-center gap-y-0.5 [grid-column:1/-1] [grid-template-columns:subgrid]"
      >
        <span class="flex min-w-0 items-start gap-2">
          {#if row.color}
            <span
              data-testid="{testid}-dot"
              class="mt-1.5 size-2.5 shrink-0 rounded-full"
              style:background-color={row.color}
              aria-hidden="true"
            ></span>
          {/if}
          <span
            data-testid="{testid}-name"
            title={row.name}
            class="min-w-0 break-words text-body leading-snug text-ink-strong">{row.name}</span
          >
        </span>
        <span
          class="order-last h-1.5 min-w-0 overflow-hidden rounded-full bg-neutral-soft [grid-column:1/-1] @min-[40rem]:order-none @min-[40rem]:h-2 @min-[40rem]:[grid-column:auto]"
          aria-hidden="true"
        >
          <span
            data-testid="{testid}-bar"
            class="block h-full rounded-full"
            style:width="{(row.share / maxShare) * 100}%"
            style:background-color={row.color ??
              (row === other ? 'var(--chart-other)' : 'var(--chart-1)')}
          ></span>
        </span>
        <span class="text-right text-body tabular-nums text-ink-muted"
          >{formatShare(row.share)}</span
        >
        <span class="text-right text-body tabular-nums text-ink">{format(row.tokens)}</span>
      </li>
    {/each}
  </ul>
  {#if canExpand}
    <div>
      <button
        type="button"
        class="btn-quiet -ml-2"
        data-testid="{testid}-toggle"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        {expanded ? collapseLabel : expandLabel}
      </button>
    </div>
  {/if}
</div>
