<script lang="ts">
  // One setting in a settings card: the title and its help text on the left, the control on
  // the right. The control keeps a fixed, sensible width (a number is ~10rem, a select ~16rem)
  // and never stretches to the page. When the card is narrow the control drops under the text.
  // The row names the control (label for=id) and describes it (aria-describedby).
  //
  //   <SettingRow title="Run every (hours)" help="…">
  //     {#snippet control({ id, describedby })}<input {id} aria-describedby={describedby} />{/snippet}
  //   </SettingRow>
  //
  // Put rows inside an element with `@container` (a card); the two-column layout is a
  // container query (see `.setting-row` in helm.css), so it follows the card, not the window.
  import type { Snippet } from 'svelte';

  let {
    title,
    help,
    control,
    testid,
  }: {
    title: string;
    help?: string;
    control: Snippet<[{ id: string; describedby: string | undefined; label: string }]>;
    testid?: string;
  } = $props();

  const uid = $props.id();
  const id = $derived(`setting-${uid}`);
  const helpId = $derived(help ? `${id}-help` : undefined);
</script>

<div class="setting-row" data-testid={testid}>
  <div class="flex min-w-0 flex-col gap-0.5">
    <label for={id} class="field-label">{title}</label>
    {#if help}<p class="field-help" id={helpId}>{help}</p>{/if}
  </div>
  <div class="flex min-w-0 flex-wrap items-center gap-2">
    {@render control({ id, describedby: helpId, label: title })}
  </div>
</div>
