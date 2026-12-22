<script lang="ts">
  import { AccountMenu } from "@helm/ui";
  import { apiKey } from "$lib/auth";
  import { shortKeyFingerprint } from "$lib/key-display";
  import { t } from "$lib/i18n";
  import KeyMenuPanel from "./KeyMenuPanel.svelte";

  // The single identity button in the top bar, styled like the admin's account menu: the
  // person icon and a short fingerprint of the signed-in key. Everything personal — the key,
  // language, version, sign out — lives in its menu (a top-layer popover).
</script>

<AccountMenu
  label={$t("Key menu")}
  text={shortKeyFingerprint($apiKey)}
  testid="key-menu"
>
  <KeyMenuPanel />
</AccountMenu>
