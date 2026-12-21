<script lang="ts">
  // On/off switch: a real <button role="switch"> so screen readers and tests read its
  // state from aria-checked. Styling lives in helm.css (.switch).
  //
  // Controlled when `onchange` is given (the parent owns `checked`, and a rejected
  // change — a failed save — leaves the switch where it was). Without `onchange` it
  // flips itself and writes through `bind:checked`.
  let {
    checked = $bindable(),
    label,
    disabled = false,
    title,
    onchange,
    ...rest
  }: {
    checked?: boolean;
    /** Accessible name (there is no visible text). */
    label: string;
    disabled?: boolean;
    title?: string;
    onchange?: (checked: boolean) => void;
    /** Lets a <label for> and a help text name and describe the switch. */
    id?: string;
    'aria-describedby'?: string;
    [key: `data-${string}`]: string | undefined;
  } = $props();

  function toggle(): void {
    const next = !checked;
    if (onchange) onchange(next);
    else checked = next;
  }
</script>

<button
  {...rest}
  type="button"
  role="switch"
  class="switch"
  aria-checked={checked ?? false}
  aria-label={label}
  {disabled}
  {title}
  onclick={toggle}
>
  <span class="switch-track"><span class="switch-thumb"></span></span>
</button>
