<script lang="ts">
  import { CHART_COLORS } from '../chart/index.js';
  import type { TrendPoint } from '../chart/shape.js';
  import { AreaChart, Tooltip } from 'layerchart';
  import { formatTrendTick, trendAxisTicks, type TrendBucket } from '../lib/chart-axis.js';
  import { formatDate, formatTimestamp, formatTokens, formatUsd } from '../lib/format.js';
  import { locale, t } from '../lib/env.js';

  // Token trend: INPUT is the main line with a light fill and CACHED a dashed line on the
  // same axis; OUTPUT is ~300x smaller, so it gets its own thin band underneath sharing
  // the x axis instead of being squashed flat on the big scale. The tooltip names all
  // four numbers of the bucket (input, output, cached, cost).
  // `legend={false}` leaves the key to the caller (the overview puts it on the section
  // heading line); other pages keep the key above the chart.
  let {
    points,
    bucket,
    legend = true,
  }: { points: TrendPoint[]; bucket: TrendBucket; legend?: boolean } = $props();

  // A narrow chart (phone) keeps fewer time labels so neighbours never touch.
  let width = $state(0);
  const ticks = $derived(trendAxisTicks(points, width > 0 && width < 480 ? 3 : 7));
  // Both charts reserve the same left AND right gutter so their plots line up on x. The right
  // gutter is wide enough for half of the last x-axis label (centred on the end of the plot,
  // up to "12:57 AM"), so the label is drawn whole instead of cut off at the chart edge.
  const PAD_TOP = { left: 48, right: 32, top: 6, bottom: 4 };
  const PAD_BAND = { left: 48, right: 32, top: 4, bottom: 22 };

  // Each chart draws only once its own box is measured and larger than its padding: LayerChart
  // plots in (box - padding), so an unmeasured (0) box would give a negative <rect> size.
  let topBox = $state({ w: 0, h: 0 });
  let bandBox = $state({ w: 0, h: 0 });
  const fits = (
    box: { w: number; h: number },
    pad: { left: number; right: number; top: number; bottom: number },
  ) => box.w > pad.left + pad.right && box.h > pad.top + pad.bottom;
  const topReady = $derived(points.length > 0 && fits(topBox, PAD_TOP));
  const bandReady = $derived(points.length > 0 && fits(bandBox, PAD_BAND));

  // Axis numbers and times at the 12px floor (the chart default is 10px).
  const TICK_LABEL = { class: 'text-[12px]' };

  const INPUT = CHART_COLORS[0];
  const OUTPUT = CHART_COLORS[1];
  const CACHED = CHART_COLORS[2];

  const topSeries = $derived([
    {
      key: 'input',
      label: $t('Input tokens'),
      value: (d: TrendPoint) => d.input,
      color: INPUT,
      props: { fillOpacity: 0.12, line: { strokeWidth: 1.75 } },
    },
    {
      key: 'cached',
      label: $t('Cached tokens'),
      value: (d: TrendPoint) => d.cached,
      color: CACHED,
      props: { fillOpacity: 0, line: { strokeWidth: 1.5, class: '[stroke-dasharray:5_4]' } },
    },
  ]);
  const bandSeries = $derived([
    {
      key: 'output',
      label: $t('Output tokens'),
      value: (d: TrendPoint) => d.output,
      color: OUTPUT,
      props: { fillOpacity: 0.12, line: { strokeWidth: 1.5 } },
    },
  ]);
  const rows = $derived([
    { label: $t('Input tokens'), color: INPUT, get: (d: TrendPoint) => d.input },
    { label: $t('Output tokens'), color: OUTPUT, get: (d: TrendPoint) => d.output },
    { label: $t('Cached tokens'), color: CACHED, get: (d: TrendPoint) => d.cached },
  ]);

  // Axis ticks and the tooltip header follow the active locale (re-derived on a language
  // switch): zh `11:00` / `12月21日`, never `12:00 AM`.
  const axisFormat = $derived.by(() => {
    const loc = $locale;
    return (value: unknown): string => {
      const date = value instanceof Date ? value : new Date(value as string | number);
      return Number.isNaN(date.getTime())
        ? String(value ?? '')
        : formatTrendTick(date, bucket, loc);
    };
  });
  const headerFormat = $derived.by(() => {
    const loc = $locale;
    return (value: unknown): string => {
      const date = value instanceof Date ? value : new Date(value as string | number);
      if (Number.isNaN(date.getTime())) return String(value ?? '');
      return bucket === 'day'
        ? formatDate(date, loc)
        : formatTimestamp(date, loc, { seconds: false });
    };
  });
</script>

{#snippet tip(data: TrendPoint, header: unknown)}
  <Tooltip.Header value={header} format={headerFormat} />
  <Tooltip.List>
    {#each rows as r (r.label)}
      <Tooltip.Item
        label={r.label}
        value={r.get(data)}
        color={r.color}
        format={formatTokens}
        valueAlign="right"
      />
    {/each}
    <Tooltip.Separator />
    <Tooltip.Item label={$t('Total cost')} valueAlign="right">{formatUsd(data.cost)}</Tooltip.Item>
  </Tooltip.List>
{/snippet}

<!-- The chart re-measures itself after a resize; until then its old, wider drawing must be
     clipped here, not push the page sideways. -->
<div
  data-testid="token-trend"
  class="flex h-full min-w-0 flex-col gap-2 overflow-x-clip"
  bind:clientWidth={width}
>
  {#if legend}
    <ul class="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-ink-muted">
      <li class="flex items-center gap-1.5">
        <span class="h-0.5 w-4 rounded" style:background-color={INPUT}></span>{$t('Input tokens')}
      </li>
      <li class="flex items-center gap-1.5">
        <span class="h-0 w-4 border-t-2 border-dashed" style:border-color={CACHED}></span>{$t(
          'Cached tokens',
        )}
      </li>
      <li class="flex items-center gap-1.5">
        <span class="h-0.5 w-4 rounded" style:background-color={OUTPUT}></span>{$t('Output tokens')}
      </li>
    </ul>
  {/if}

  <!-- LayerChart reads series labels and axis formatters once at mount, so a locale
       change must remount it or the labels stay in the old language. -->
  {#key $locale}
    <!-- The input chart takes the height the card has to give (a neighbour can be taller). -->
    <!-- A sensible height, not the whole card: it may grow with a taller neighbour, but only
         up to 21rem, so the chart is never stretched into a tall empty plot. -->
    <!-- The wrapper only has a min-height, so a `height: 100%` child would collapse to 0 inside
         an auto-height parent (a plain section). The chart is absolutely filled into it instead,
         which is definite in both a card and a section. -->
    <div
      class="relative min-h-48 flex-1 @min-[48rem]:min-h-72 @min-[48rem]:max-h-[21rem]"
      bind:clientWidth={topBox.w}
      bind:clientHeight={topBox.h}
    >
      {#if topReady}
        <div class="absolute inset-0">
          <AreaChart
            data={points}
            x={(d) => d.date}
            series={topSeries}
            axis="y"
            padding={PAD_TOP}
            props={{ yAxis: { ticks: 4, format: formatTokens, tickLabelProps: TICK_LABEL } }}
          >
            <svelte:fragment slot="tooltip" let:x>
              <Tooltip.Root let:data>{@render tip(data, x(data))}</Tooltip.Root>
            </svelte:fragment>
          </AreaChart>
        </div>
      {/if}
    </div>
    <div
      class="h-[72px]"
      data-testid="token-trend-output"
      bind:clientWidth={bandBox.w}
      bind:clientHeight={bandBox.h}
    >
      {#if bandReady}
        <AreaChart
          data={points}
          x={(d) => d.date}
          series={bandSeries}
          padding={PAD_BAND}
          grid={false}
          props={{
            xAxis: { ticks, format: axisFormat, tickLabelProps: TICK_LABEL },
            yAxis: { ticks: 2, format: formatTokens, tickLabelProps: TICK_LABEL },
          }}
        >
          <svelte:fragment slot="tooltip" let:x>
            <Tooltip.Root let:data>{@render tip(data, x(data))}</Tooltip.Root>
          </svelte:fragment>
        </AreaChart>
      {/if}
    </div>
  {/key}
</div>
