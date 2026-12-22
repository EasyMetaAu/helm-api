<script lang="ts" generics="V extends string">
  // A short row of mutually exclusive choices (result: All | Succeeded | Failed). A
  // radiogroup: one tab stop, arrow keys move and select, so it behaves like the native
  // control it replaces. Prefer this over a <Select> when there are 2-4 options.
  type Option = { value: V; label: string; testid?: string };

  let {
    value = $bindable(),
    options,
    label,
    onchange,
    ...rest
  }: {
    value: V;
    options: Option[];
    /** Accessible name of the group. */
    label: string;
    onchange?: (value: V) => void;
    [key: `data-${string}`]: string | undefined;
  } = $props();

  // The thumb: one white pill behind the checked option. It is measured from the real
  // button (offsetLeft / offsetWidth), so it fits any label in any language, and it follows
  // the group when its width changes (fonts loading, a container resize). It only animates
  // after the first measurement, so it never slides in from the left on first paint.
  let group = $state<HTMLElement>();
  let thumb = $state<{ x: number; w: number } | null>(null);
  let animate = $state(false);

  function measure(): void {
    const checked = group?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    thumb = checked ? { x: checked.offsetLeft, w: checked.offsetWidth } : null;
  }

  $effect(() => {
    void value;
    void options;
    measure();
    if (animate || !group) return;
    const frame = requestAnimationFrame(() => (animate = true));
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    if (!group || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(group);
    return () => observer.disconnect();
  });

  function choose(next: V): void {
    if (next === value) return;
    value = next;
    onchange?.(next);
  }

  function onKeydown(event: KeyboardEvent, index: number): void {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const target = options[(index + step + options.length) % options.length];
    if (!target) return;
    choose(target.value);
    const group = (event.currentTarget as HTMLElement).parentElement;
    group?.querySelectorAll<HTMLElement>('[role="radio"]')[options.indexOf(target)]?.focus();
  }
</script>

<div {...rest} bind:this={group} role="radiogroup" aria-label={label} class="segmented">
  <span
    class="segmented-thumb"
    data-segmented-thumb
    data-hidden={thumb ? undefined : 'true'}
    data-animate={animate ? 'true' : undefined}
    style:--thumb-x={thumb ? `${thumb.x}px` : undefined}
    style:--thumb-w={thumb ? `${thumb.w}px` : undefined}
    aria-hidden="true"
  ></span>
  {#each options as option, i (option.value)}
    <button
      type="button"
      role="radio"
      class="segmented-item"
      aria-checked={value === option.value}
      tabindex={value === option.value ? 0 : -1}
      data-testid={option.testid}
      onclick={() => choose(option.value)}
      onkeydown={(event) => onKeydown(event, i)}
    >
      {option.label}
    </button>
  {/each}
</div>
