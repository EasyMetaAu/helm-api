<script lang="ts">
  import { tooltip } from '$lib/tooltip';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { restrictionTags } from '$lib/key-caps.js';
  import { t } from '$lib/i18n';

  // The small tags on a key row: only what is restricted or elevated. An unrestricted key
  // renders nothing at all (no "No cap" / "Defaults" repeated on every row).
  let { key }: { key: ApiKeyView } = $props();
  const tags = $derived(restrictionTags(key, $t));
</script>

{#if tags.length > 0}
  <ul class="flex flex-wrap gap-1" data-testid="key-tags">
    {#each tags as tag (tag.id)}
      <li>
        {#if tag.title}
          <!-- Focusable so a keyboard user can read the one-sentence explanation too. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <span
            class={tag.quiet ? 'badge-quiet' : 'badge-neutral'}
            use:tooltip={tag.title}
            tabindex="0">{tag.label}</span
          >
        {:else}
          <span class={tag.quiet ? 'badge-quiet' : 'badge-neutral'}>{tag.label}</span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
