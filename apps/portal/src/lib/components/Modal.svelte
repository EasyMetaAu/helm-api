<script lang="ts">
  import { Modal } from "@helm/ui";
  import type { ComponentProps } from "svelte";
  import { t } from "$lib/i18n";

  // The one dialog lives in @helm/ui; this adapter only supplies the translated scrim label.
  let props: Omit<ComponentProps<typeof Modal>, "closeLabel"> = $props();
</script>

<Modal {...props} closeLabel={$t("Close")} />
