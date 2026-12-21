<script lang="ts">
  import type { Snippet } from 'svelte';
  import RankedBars from './RankedBars.svelte';
  import type { ModelRankRow } from './chart/shape.js';

  // Tokens by model: a donut with the ranked list beside it, one chart read two ways. The list
  // is the legend (every row has a dot and a bar in its slice colour); the donut draws the SAME
  // folded rows (top models + Other), so slices and rows always match, even while the list is
  // expanded into the single models behind Other.
  //
  // LayerChart is a dependency of the apps, not of this package, so each app hands in its own
  // donut as a snippet that receives the rows to draw.
  let {
    top,
    other = null,
    rest = [],
    format,
    expandLabel,
    collapseLabel,
    label,
    testid = 'model-share',
    donut,
  }: {
    top: ModelRankRow[];
    other?: ModelRankRow | null;
    rest?: ModelRankRow[];
    format: (value: number) => string;
    expandLabel?: string;
    collapseLabel?: string;
    label?: string;
    testid?: string;
    /** Draws the donut for the folded rows (top models + Other, each with its colour). */
    donut: Snippet<[ModelRankRow[]]>;
  } = $props();

  const sliceRows = $derived([...top, ...(other ? [other] : [])]);
</script>

<!-- The @container is the OUTER box: a container query never matches the container itself, so
     the row/column switch lives on its child and answers to THIS section's width. On a phone
     the donut sits centred above the list. -->
<div class="@container" data-ui="model-share">
  <div
    class="flex flex-col items-center gap-6 @min-[36rem]:flex-row @min-[36rem]:gap-10 @min-[100rem]:gap-16"
  >
    <div class="size-52 shrink-0 @min-[100rem]:size-64" data-testid="model-donut">
      {@render donut(sliceRows)}
    </div>
    <div class="w-full min-w-0 @min-[36rem]:max-w-[72rem] @min-[36rem]:flex-1">
      <RankedBars {top} {other} {rest} {format} {expandLabel} {collapseLabel} {label} {testid} />
    </div>
  </div>
</div>
