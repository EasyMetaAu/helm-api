<script lang="ts" generics="T extends SelectValue = string">
  // Single-select dropdown. Replaces the browser's native <select> everywhere.
  //
  // Pattern: ARIA "select-only combobox" — the trigger is a button with role="combobox"
  // that keeps DOM focus; the listbox lives in the top layer (see ./floating.ts) so no
  // scroll container or dialog can clip it, and the active option is announced through
  // aria-activedescendant. `name` renders a hidden input so plain <form> submits keep
  // working. Use `fullWidth` for form fields; otherwise it hugs its content.
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { floating } from './floating.js';
  import {
    buildRows,
    matchTypeAhead,
    nextEnabled,
    type SelectItem,
    type SelectValue,
    serializeValue,
    stepActive,
  } from './select.js';

  type Props = Omit<
    HTMLButtonAttributes,
    'value' | 'onchange' | 'class' | 'type' | 'role' | 'name' | 'children'
  > & {
    value?: T;
    options: SelectItem<T>[];
    /** Shown (muted) when `value` matches no option. */
    placeholder?: string;
    /** Form field name — renders a hidden input carrying the value. */
    name?: string;
    fullWidth?: boolean;
    class?: string;
    /** Called after the user picks a different option (`value` is already updated). */
    onchange?: (value: T) => void;
  };

  let {
    value = $bindable(),
    options,
    placeholder = '',
    name,
    disabled = false,
    fullWidth = false,
    class: className = '',
    onchange,
    id,
    ...rest
  }: Props = $props();

  const uid = $props.id();
  const triggerId = $derived(id ?? `select-${uid}`);
  const listId = $derived(`${triggerId}-listbox`);
  const optionId = (index: number) => `${listId}-opt-${index}`;

  let trigger = $state<HTMLButtonElement>();
  let open = $state(false);
  let activeIndex = $state(-1);
  let query = '';
  let queryTimer: ReturnType<typeof setTimeout> | undefined;

  const built = $derived(buildRows(options));
  const selectedIndex = $derived(built.flat.findIndex((o) => o.value === value));
  const selected = $derived(selectedIndex >= 0 ? built.flat[selectedIndex] : undefined);

  function openList(): void {
    if (disabled || open) return;
    activeIndex = selectedIndex >= 0 ? selectedIndex : nextEnabled(built.flat, 0, 1);
    open = true;
  }

  function closeList(): void {
    open = false;
    query = '';
  }

  function choose(index: number): void {
    const option = built.flat[index];
    if (!option || option.disabled) return;
    const changed = option.value !== value;
    value = option.value;
    closeList();
    trigger?.focus();
    if (changed) onchange?.(option.value);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (disabled) return;
    const { key } = event;
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault();
        openList();
      } else if (isTypeable(event)) {
        event.preventDefault();
        openList();
        typeAhead(key);
      }
      return;
    }
    switch (key) {
      case 'ArrowDown':
        event.preventDefault();
        activeIndex = stepActive(built.flat, activeIndex, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        activeIndex = stepActive(built.flat, activeIndex, -1);
        break;
      case 'Home':
        event.preventDefault();
        activeIndex = nextEnabled(built.flat, 0, 1);
        break;
      case 'End':
        event.preventDefault();
        activeIndex = nextEnabled(built.flat, built.flat.length - 1, -1);
        break;
      case 'Enter':
        event.preventDefault();
        choose(activeIndex);
        break;
      case ' ':
        event.preventDefault();
        if (query) typeAhead(key);
        else choose(activeIndex);
        break;
      case 'Escape':
        // Closing the list must not also close the dialog the select sits in.
        event.preventDefault();
        event.stopPropagation();
        closeList();
        break;
      case 'Tab':
        closeList();
        break;
      default:
        if (isTypeable(event)) {
          event.preventDefault();
          typeAhead(key);
        }
    }
  }

  function isTypeable(event: KeyboardEvent): boolean {
    return (
      event.key.length === 1 &&
      event.key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    );
  }

  function typeAhead(char: string): void {
    clearTimeout(queryTimer);
    query += char;
    queryTimer = setTimeout(() => (query = ''), 600);
    const hit = matchTypeAhead(built.flat, query, activeIndex);
    if (hit >= 0) activeIndex = hit;
  }

  function onFocusout(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (open && !(next && document.getElementById(listId)?.contains(next))) closeList();
  }

  // Outside pointer press closes (the trigger itself toggles via its own click).
  $effect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (trigger?.contains(target) || document.getElementById(listId)?.contains(target)) return;
      closeList();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  });

  $effect(() => {
    if (disabled && open) closeList();
  });

  $effect(() => {
    if (open && activeIndex >= 0) {
      document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
    }
  });
</script>

<button
  {...rest}
  bind:this={trigger}
  id={triggerId}
  type="button"
  role="combobox"
  data-value={serializeValue(value)}
  aria-haspopup="listbox"
  aria-expanded={open}
  aria-controls={open ? listId : undefined}
  aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
  class={['select', fullWidth && 'w-full', className]}
  {disabled}
  onclick={() => (open ? closeList() : openList())}
  onkeydown={onKeydown}
  onfocusout={onFocusout}
>
  <span class="min-w-0 flex-1 truncate" class:text-ink-faint={!selected}>
    {selected ? selected.label : placeholder}
  </span>
  <svg
    class="size-4 shrink-0 text-ink-faint"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="m5 7.5 5 5 5-5" />
  </svg>
</button>

{#if name}
  <input type="hidden" {name} value={serializeValue(value)} {disabled} />
{/if}

{#if open && trigger}
  {#snippet optionRow(option: (typeof built.flat)[number])}
    <!-- Keyboard operation lives on the trigger (aria-activedescendant), not on options. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <li
      id={optionId(option.index)}
      role="option"
      class="select-option"
      aria-selected={option.index === selectedIndex}
      aria-disabled={option.disabled ? true : undefined}
      data-active={option.index === activeIndex}
      data-value={serializeValue(option.value)}
      onmousemove={() => {
        if (!option.disabled) activeIndex = option.index;
      }}
      onclick={() => choose(option.index)}
    >
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="break-words">{option.label}</span>
        {#if option.description}
          <span class="text-caption font-normal text-ink-muted">{option.description}</span>
        {/if}
      </span>
      {#if option.index === selectedIndex}
        <svg
          class="mt-0.5 size-4 shrink-0 text-ink-strong"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m4.5 10.5 3.5 3.5 7.5-8" />
        </svg>
      {/if}
    </li>
  {/snippet}

  <!-- Keeping focus on the trigger while the pointer is down on the list. -->
  <ul
    id={listId}
    role="listbox"
    popover="manual"
    class="select-listbox"
    aria-label={rest['aria-label']}
    use:floating={{ anchor: trigger, matchWidth: true }}
    onmousedown={(event) => event.preventDefault()}
  >
    {#each built.rows as row, rowIndex (rowIndex)}
      {#if row.kind === 'group'}
        <li role="presentation">
          <ul role="group" aria-label={row.label} class="m-0 list-none p-0">
            <li role="presentation" class="select-group-label" aria-hidden="true">{row.label}</li>
            {#each row.options as option (option.index)}
              {@render optionRow(option)}
            {/each}
          </ul>
        </li>
      {:else}
        {@render optionRow(row.option)}
      {/if}
    {/each}
  </ul>
{/if}
