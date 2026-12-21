<script lang="ts">
  // One control for a single local date + time (the replacement for
  // `<input type="datetime-local">`). The trigger shows the value in natural local format
  // ("Nov 9, 7:05 AM"); it opens a top-layer panel with a month grid (keyboard: arrows,
  // Home/End, PageUp/PageDown, Enter) and hour / minute fields.
  //
  // `value` is a local `YYYY-MM-DDTHH:mm` string (bindable). The panel edits a private
  // draft and only writes `value` and calls `onchange` on Apply, so closing it with
  // Escape or an outside click never changes the form. `name` adds a hidden input so the
  // value submits with a plain <form>.
  import { tick } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import {
    addDays,
    addMonths,
    compareDay,
    formatDateTime,
    localeWeekStart,
    monthGrid,
    monthLabel,
    parseDateTime,
    parseDay,
    splitDateTime,
    todayKey,
    weekdayLabels,
  } from './date.js';
  import { floating } from './floating.js';

  export type DateTimeLabels = {
    /** Trigger text when no value is set. */
    placeholder: string;
    hour: string;
    minute: string;
    apply: string;
    clear: string;
    previousMonth: string;
    nextMonth: string;
    /** Accessible name of the panel. */
    dialog: string;
  };

  const DEFAULT_LABELS: DateTimeLabels = {
    placeholder: 'Choose date and time',
    hour: 'Hour',
    minute: 'Minute',
    apply: 'Apply',
    clear: 'Clear',
    previousMonth: 'Previous month',
    nextMonth: 'Next month',
    dialog: 'Choose date and time',
  };

  type Props = Omit<
    HTMLButtonAttributes,
    'class' | 'type' | 'children' | 'onclick' | 'onchange' | 'value'
  > & {
    value?: string;
    /** Earliest / latest selectable day (`YYYY-MM-DD`). */
    min?: string;
    max?: string;
    locale?: string;
    /** First weekday, ISO (1 = Monday … 7 = Sunday). Defaults to the locale's. */
    weekStart?: number;
    /** Hide Clear: a value is mandatory. */
    required?: boolean;
    /** Fill the container's width instead of hugging the text. */
    fullWidth?: boolean;
    /** Adds a hidden input with this name so the value submits with a form. */
    name?: string;
    labels?: Partial<DateTimeLabels>;
    class?: string;
    onchange?: (value: string) => void;
  };

  let {
    value = $bindable(''),
    min,
    max,
    locale = 'en',
    weekStart,
    required = false,
    fullWidth = false,
    name,
    labels: labelOverrides = {},
    class: className = '',
    onchange,
    id,
    disabled = false,
    ...rest
  }: Props = $props();

  const labels = $derived({ ...DEFAULT_LABELS, ...labelOverrides });
  const ws = $derived(weekStart ?? localeWeekStart(locale));
  const uid = $props.id();
  const panelId = $derived(`${id ?? `datetime-${uid}`}-panel`);
  const parsed = $derived(parseDateTime(value));

  let trigger = $state<HTMLButtonElement>();
  let panel = $state<HTMLDivElement>();
  let open = $state(false);
  let draftDay = $state('');
  let hourText = $state('00');
  let minuteText = $state('00');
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
  const viewMonthKey = $derived(
    `${String(view.year).padStart(4, '0')}-${String(view.month).padStart(2, '0')}`,
  );
  const canPrev = $derived(!min || viewMonthKey > min.slice(0, 7));
  const canNext = $derived(!max || viewMonthKey < max.slice(0, 7));

  function openPanel(): void {
    const anchor = clamp(parsed ? parsed.day : todayKey());
    draftDay = parsed ? parsed.day : '';
    hourText = String(parsed?.hour ?? 0).padStart(2, '0');
    minuteText = String(parsed?.minute ?? 0).padStart(2, '0');
    focusDay = anchor;
    view = monthOf(anchor);
    open = true;
  }

  function closePanel(restoreFocus: boolean): void {
    open = false;
    if (restoreFocus) trigger?.focus();
  }

  function commit(next: string): void {
    value = next;
    closePanel(true);
    onchange?.(next);
  }

  function apply(): void {
    if (!draftDay) return;
    commit(splitDateTime(draftDay, Number(hourText), Number(minuteText)));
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

  /** ISO weekday (1 Monday … 7 Sunday). */
  function weekdayIndex(key: string): number {
    const d = parseDay(key);
    return d ? ((new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay() + 6) % 7) + 1 : 1;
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

  /** Digits only, at most two; padded on blur. */
  function digits(event: Event): string {
    const input = event.currentTarget as HTMLInputElement;
    input.value = input.value.replace(/\D/g, '').slice(0, 2);
    return input.value;
  }

  function pad(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    input.value = input.value.padStart(2, '0');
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

  $effect(() => {
    if (disabled && open) closePanel(false);
  });
</script>

<button
  {...rest}
  bind:this={trigger}
  {id}
  {disabled}
  type="button"
  class={['select', fullWidth && 'w-full', className]}
  aria-haspopup="dialog"
  aria-expanded={open}
  aria-controls={open ? panelId : undefined}
  data-value={value}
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
  <span class="min-w-0 flex-1 truncate" class:text-ink-faint={!parsed}>
    {parsed ? formatDateTime(value, locale) : labels.placeholder}
  </span>
</button>
{#if name}
  <input type="hidden" {name} {value} {disabled} />
{/if}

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
    <div class="mb-1 flex items-center justify-between">
      <button
        type="button"
        class="btn-icon"
        aria-label={labels.previousMonth}
        data-testid="datetime-prev"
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
        data-testid="datetime-next"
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
      data-month={viewMonthKey}
      class="flex flex-col"
      onkeydown={onGridKeydown}
    >
      <div role="row" class="grid grid-cols-7">
        {#each weekdays as weekday (weekday)}
          <div
            role="columnheader"
            class="flex size-9 items-center justify-center text-caption font-normal text-ink-muted touch:size-11"
          >
            {weekday}
          </div>
        {/each}
      </div>
      {#each grid as week (week[0])}
        <div role="row" class="grid grid-cols-7">
          {#each week as key (key)}
            {#if inView(key)}
              <button
                type="button"
                role="gridcell"
                data-testid="day-{key}"
                data-day={key}
                aria-selected={key === draftDay}
                aria-label={dayLabel.format(
                  new Date(
                    Date.UTC(parseDay(key)!.year, parseDay(key)!.month - 1, parseDay(key)!.day),
                  ),
                )}
                tabindex={key === focusDay ? 0 : -1}
                disabled={outOfBounds(key)}
                class={[
                  'flex size-9 items-center justify-center rounded text-body tabular-nums transition-colors touch:size-11',
                  'focus-visible:ring-2 focus-visible:ring-ink-faint focus-visible:outline-none',
                  'disabled:cursor-not-allowed disabled:opacity-40',
                  key === draftDay
                    ? 'bg-action font-semibold text-white'
                    : 'text-ink-strong hover:bg-neutral-soft disabled:hover:bg-transparent',
                ]}
                onfocus={() => (focusDay = key)}
                onclick={() => (draftDay = key)}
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

    <div class="mt-3 flex items-center gap-1 border-t border-border-hair pt-3">
      <input
        type="text"
        inputmode="numeric"
        autocomplete="off"
        class="input w-14 text-center tabular-nums"
        aria-label={labels.hour}
        data-testid="datetime-hour"
        value={hourText}
        oninput={(event) => (hourText = digits(event))}
        onblur={pad}
      />
      <span aria-hidden="true">:</span>
      <input
        type="text"
        inputmode="numeric"
        autocomplete="off"
        class="input w-14 text-center tabular-nums"
        aria-label={labels.minute}
        data-testid="datetime-minute"
        value={minuteText}
        oninput={(event) => (minuteText = digits(event))}
        onblur={pad}
      />
      <div class="ml-auto flex items-center gap-2">
        {#if !required}
          <button type="button" class="btn-secondary" onclick={() => commit('')}>
            {labels.clear}
          </button>
        {/if}
        <button
          type="button"
          class="btn-primary"
          data-testid="datetime-apply"
          disabled={!draftDay}
          onclick={apply}
        >
          {labels.apply}
        </button>
      </div>
    </div>
  </div>
{/if}
