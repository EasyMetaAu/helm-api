<script lang="ts">
  // Styled checkbox: a visually-hidden native <input type="checkbox"> (so forms, labels,
  // Space-to-toggle, :checked and screen readers all behave natively) drawn as a box that
  // matches the design tokens. `bind:checked`, `indeterminate`, optional label + help text.
  import type { Snippet } from 'svelte';
  import type { HTMLInputAttributes } from 'svelte/elements';

  type Props = Omit<
    HTMLInputAttributes,
    'type' | 'checked' | 'class' | 'onchange' | 'children' | 'group'
  > & {
    checked?: boolean;
    indeterminate?: boolean;
    /** Visible label text. Use `children` for rich content. */
    label?: string;
    /** Secondary line under the label; also announced as the input's description. */
    help?: string;
    children?: Snippet;
    /** Classes for the wrapping <label>. Everything else is passed to the input. */
    class?: string;
    onchange?: (checked: boolean, event: Event) => void;
  };

  let {
    checked = $bindable(),
    indeterminate = false,
    label,
    help,
    children,
    class: className = '',
    disabled = false,
    onchange,
    id,
    ...rest
  }: Props = $props();

  const uid = $props.id();
  const helpId = $derived(help ? `${id ?? `checkbox-${uid}`}-help` : undefined);
  let input = $state<HTMLInputElement>();

  $effect(() => {
    if (input) input.indeterminate = indeterminate && !checked;
  });

  const hasText = $derived(Boolean(label || children || help));
</script>

<!-- With no text of its own it is a bare box, so it can sit inside the caller's <label>
     (a label inside a label is invalid and toggles twice). -->
<svelte:element
  this={hasText ? 'label' : 'span'}
  class={[
    hasText ? 'checkbox-field' : 'inline-flex shrink-0 items-center',
    'relative',
    disabled && 'cursor-not-allowed',
    className,
  ]}
>
  <input
    {...rest}
    bind:this={input}
    bind:checked
    {id}
    {disabled}
    type="checkbox"
    class="checkbox-input sr-only"
    aria-describedby={helpId ?? rest['aria-describedby']}
    onchange={(event) => onchange?.(event.currentTarget.checked, event)}
  />
  <span class="checkbox" aria-hidden="true">
    {#if checked}
      <svg
        viewBox="0 0 16 16"
        class="size-3"
        fill="none"
        stroke="currentColor"
        stroke-width="2.25"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="m3.5 8.5 3 3 6-7" />
      </svg>
    {:else if indeterminate}
      <svg
        viewBox="0 0 16 16"
        class="size-3"
        fill="none"
        stroke="currentColor"
        stroke-width="2.25"
        stroke-linecap="round"
      >
        <path d="M4 8h8" />
      </svg>
    {/if}
  </span>
  {#if hasText}
    <span class={['flex min-w-0 flex-col', disabled && 'opacity-60']}>
      {#if children}{@render children()}{:else if label}<span>{label}</span>{/if}
      {#if help}<span id={helpId} class="text-caption text-ink-muted">{help}</span>{/if}
    </span>
  {/if}
</svelte:element>
