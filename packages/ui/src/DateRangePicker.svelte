<script lang="ts">
  // One control for a custom day range. The trigger shows the applied range in natural
  // local format ("Dec 1 – Dec 7"); it opens a top-layer panel with From / To fields, a
  // month grid (keyboard: arrows, Home/End, PageUp/PageDown, Enter) and Apply / Clear.
  //
  // Values are local calendar days as `YYYY-MM-DD` (`start` / `end`, bindable). The
  // picker edits a private draft and only writes `start`/`end` and calls `onapply` when
  // Apply is pressed, so closing the panel never changes what the page is showing.
  import { tick } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import {
    addDays,
    addMonths,
    compareDay,
    formatDay,
    localeWeekStart,
    monthGrid,
    monthLabel,
    parseDay,
    pickDay,
    type RangeDraft,
    todayKey,
    weekdayLabels,
  } from './date.js';
  import { floating } from './floating.js';

  export type DateRangeLabels = {
    /** Trigger text when no range is applied. */
    placeholder: string;
    from: string;
    to: string;
    apply: string;
    clear: string;
    previousMonth: string;
    nextMonth: string;
    /** Accessible name of the panel. */
    dialog: string;
  };

  const DEFAULT_LABELS: DateRangeLabels = {
    placeholder: 'Custom range',
    from: 'From',
    to: 'To',
    apply: 'Apply',
    clear: 'Clear',
    previousMonth: 'Previous month',
    nextMonth: 'Next month',
    dialog: 'Choose dates',
  };

  type Props = Omit<HTMLButtonAttributes, 'class' | 'type' | 'children' | 'onclick'> & {
    start?: string;
    end?: string;
    /** A custom range is currently applied (shown on the trigger). */
    active?: boolean;
    /** Earliest / latest selectable day (`YYYY-MM-DD`). */
    min?: string;
    max?: string;
    locale?: string;
    /** First weekday, ISO (1 = Monday … 7 = Sunday). Defaults to the locale's. */
    weekStart?: number;
    /** Format a day key for display. Defaults to a natural short date in `locale`. */
    format?: (day: string) => string;
    labels?: Partial<DateRangeLabels>;
    class?: string;
    onapply?: (start: string, end: string) => void;
    onclear?: () => void;
  };

  let {
    start = $bindable(''),
    end = $bindable(''),
    active = false,
    min,
    max,
    locale = 'en',
    weekStart,
    format,
    labels: labelOverrides = {},
    class: className = '',
    onapply,
    onclear,
    id,
    ...rest
  }: Props = $props();

  const labels = $derived({ ...DEFAULT_LABELS, ...labelOverrides });
  const fmt = $derived(format ?? ((day: string) => formatDay(day, locale)));
  const ws = $derived(weekStart ?? localeWeekStart(locale));
  const uid = $props.id();
  const panelId = $derived(`${id ?? `range-${uid}`}-panel`);

  let trigger = $state<HTMLButtonElement>();
  let panel = $state<HTMLDivElement>();
  let open = $state(false);
  let draft = $state<RangeDraft>({ start: '', end: '', next: 'start' });
  let view = $state({ year: 2000, month: 1 });
  let focusDay = $state('');

  const grid = $derived(monthGrid(view.year, view.month, ws));
  const weekdays = $derived(weekdayLabels(locale, ws));
  const dayLabel = $derived(
    new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }),
  );
  const inView = (key: string) => {
    const d = parseDay(key);
    return d !== null && d.year === view.year && d.month === view.month;
  };
  const outOfBounds = (key: string) =>
    Boolean((min && compareDay(key, min) < 0) || (max && compareDay(key, max) > 0));
  const clamp = (key: string) =>
    min && compareDay(key, min) < 0 ? min : max && compareDay(key, max) > 0 ? max : key;
  const monthOf = (key: string) => {
    const d = parseDay(key);
    return d ? { year: d.year, month: d.month } : view;
  };
  const triggerText = $derived(
    active && start && end ? `${fmt(start)} – ${fmt(end)}` : labels.placeholder,
  );
  const viewMonthKey = $derived(
    `${String(view.year).padStart(4, '0')}-${String(view.month).padStart(2, '0')}`,
  );
  const canPrev = $derived(!min || viewMonthKey > min.slice(0, 7));
  const canNext = $derived(!max || viewMonthKey < max.slice(0, 7));

  function openPanel(): void {
    draft = { start, end, next: start && !end ? 'end' : 'start' };
    const anchor = clamp(parseDay(start) ? start : (max ?? todayKey()));
    focusDay = anchor;
    view = monthOf(anchor);
    open = true;
  }

  function closePanel(restoreFocus: boolean): void {
    open = false;
    if (restoreFocus) trigger?.focus();
  }

  function apply(): void {
    if (!draft.start || !draft.end) return;
    start = draft.start;
    end = draft.end;
    closePanel(true);
    onapply?.(draft.start, draft.end);
  }

  function clear(): void {
    start = '';
    end = '';
    closePanel(true);
    onclear?.();
  }

  function focusDayButton(): void {
    panel?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)?.focus();
  }

  async function moveFocus(next: string): Promise<void> {
    focusDay = clamp(next);
    view = monthOf(focusDay);
    await tick();
    focusDayButton();
  }

  function onGridKeydown(event: KeyboardEvent): void {
    const stepByKey: Record<string, () => string> = {
      ArrowLeft: () => addDays(focusDay, -1),
      ArrowRight: () => addDays(focusDay, 1),
      ArrowUp: () => addDays(focusDay, -7),
      ArrowDown: () => addDays(focusDay, 7),
      Home: () => addDays(focusDay, -((weekdayIndex(focusDay) - ws + 7) % 7)),
      End: () => addDays(focusDay, 6 - ((weekdayIndex(focusDay) - ws + 7) % 7)),
      PageUp: () => addMonths(focusDay, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focusDay, event.shiftKey ? 12 : 1),
    };
    const step = stepByKey[event.key];
    if (!step) return;
    event.preventDefault();
    void moveFocus(step());
  }

  /** ISO weekday (1 Monday … 7 Sunday). */
  function weekdayIndex(key: string): number {
    const d = parseDay(key);
    return d ? ((new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay() + 6) % 7) + 1 : 1;
  }

  function onPanelKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Closing the picker must not also close the dialog it sits in.
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  }

  function onPanelFocusout(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && !panel?.contains(next) && next !== trigger) closePanel(false);
  }

  function shiftMonth(delta: number): void {
    focusDay = clamp(addMonths(focusDay, delta));
    view = monthOf(focusDay);
  }

  // Move focus into the panel once it is mounted.
  $effect(() => {
    if (open && panel) void tick().then(focusDayButton);
  });

  $effect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (trigger?.contains(target) || panel?.contains(target)) return;
      closePanel(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  });

  const rangeEnd = $derived(draft.end || draft.start);
</script>

<button
  {...rest}
  bind:this={trigger}
  {id}
  type="button"
  class={['select', active && 'bg-neutral-soft', className]}
  aria-haspopup="dialog"
  aria-expanded={open}
  aria-controls={open ? panelId : undefined}
  onclick={() => (open ? closePanel(false) : openPanel())}
>
  <svg
    class="size-4 shrink-0 text-ink-faint"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4.5" width="14" height="12.5" rx="2" />
    <path d="M3 8.5h14M7 2.75v3.5M13 2.75v3.5" />
  </svg>
  <span class="min-w-0 flex-1 truncate" class:text-ink-faint={!(active && start && end)}>
    {triggerText}
  </span>
</button>

{#if open && trigger}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={panel}
    id={panelId}
    role="dialog"
    tabindex="-1"
    aria-label={labels.dialog}
    popover="manual"
    class="rounded-lg border border-border bg-surface p-3 text-body text-ink-strong shadow-lg"
    use:floating={{ anchor: trigger, placement: 'bottom-start' }}
    onkeydown={onPanelKeydown}
    onfocusout={onPanelFocusout}
  >
    <div class="mb-3 grid grid-cols-2 gap-2">
      {#each [{ key: 'start', label: labels.from, value: draft.start }, { key: 'end', label: labels.to, value: draft.end }] as field (field.key)}
        <button
          type="button"
          class="flex min-h-11 flex-col items-start rounded border border-border-control px-2 py-1 text-left transition-colors hover:bg-canvas focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-none aria-pressed:bg-neutral-soft aria-pressed:font-semibold aria-pressed:hover:bg-neutral-soft fine:min-h-0"
          aria-pressed={draft.next === field.key}
          onclick={() => (draft = { ...draft, next: field.key as 'start' | 'end' })}
        >
          <span class="text-caption text-ink-muted">{field.label}</span>
          <span class="tabular-nums">{field.value ? fmt(field.value) : '—'}</span>
        </button>
      {/each}
    </div>

    <div class="mb-1 flex items-center justify-between">
      <button
        type="button"
        class="btn-icon"
        aria-label={labels.previousMonth}
        disabled={!canPrev}
        onclick={() => shiftMonth(-1)}
      >
        <svg
          class="size-4"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"><path d="m12.5 5-5 5 5 5" /></svg
        >
      </button>
      <div class="font-semibold text-ink" aria-live="polite">
        {monthLabel(locale, view.year, view.month)}
      </div>
      <button
        type="button"
        class="btn-icon"
        aria-label={labels.nextMonth}
        disabled={!canNext}
        onclick={() => shiftMonth(1)}
      >
        <svg
          class="size-4"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"><path d="m7.5 5 5 5-5 5" /></svg
        >
      </button>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      role="grid"
      tabindex="-1"
      aria-label={monthLabel(locale, view.year, view.month)}
      class="flex flex-col"
      onkeydown={onGridKeydown}
    >
      <div role="row" class="grid grid-cols-7">
        {#each weekdays as name (name)}
          <div
            role="columnheader"
            class="flex size-9 items-center justify-center text-caption font-normal text-ink-muted touch:size-11"
          >
            {name}
          </div>
        {/each}
      </div>
      {#each grid as week (week[0])}
        <div role="row" class="grid grid-cols-7">
          {#each week as key (key)}
            {#if inView(key)}
              {@const edge = key === draft.start || key === draft.end}
              {@const within =
                Boolean(draft.start) &&
                compareDay(key, draft.start) >= 0 &&
                compareDay(key, rangeEnd) <= 0}
              <button
                type="button"
                role="gridcell"
                data-testid="day-{key}"
                data-day={key}
                aria-selected={within}
                aria-label={dayLabel.format(
                  new Date(
                    Date.UTC(parseDay(key)!.year, parseDay(key)!.month - 1, parseDay(key)!.day),
                  ),
                )}
                tabindex={key === focusDay ? 0 : -1}
                disabled={outOfBounds(key)}
                class={[
                  'flex size-9 items-center justify-center rounded text-body tabular-nums transition-colors touch:size-11',
                  'focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-none',
                  'disabled:cursor-not-allowed disabled:opacity-40',
                  edge
                    ? 'bg-action font-semibold text-white'
                    : within
                      ? 'bg-neutral-soft text-ink'
                      : 'text-ink-strong hover:bg-neutral-soft disabled:hover:bg-transparent',
                ]}
                onfocus={() => (focusDay = key)}
                onclick={() => (draft = pickDay(draft, key))}
              >
                {parseDay(key)!.day}
              </button>
            {:else}
              <span role="presentation" class="size-9 touch:size-11"></span>
            {/if}
          {/each}
        </div>
      {/each}
    </div>

    <div class="mt-3 flex items-center justify-end gap-2 border-t border-border-hair pt-3">
      <button
        type="button"
        class="btn-secondary"
        disabled={!active && !draft.start && !draft.end}
        onclick={clear}
      >
        {labels.clear}
      </button>
      <button
        type="button"
        class="btn-primary"
        disabled={!draft.start || !draft.end}
        onclick={apply}
      >
        {labels.apply}
      </button>
    </div>
  </div>
{/if}
