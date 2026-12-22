<script lang="ts">
  import { base } from "$app/paths";
  import { goto } from "$app/navigation";
  import { Callout, Card } from "@helm/ui";
  import { t } from "$lib/i18n";
  import { setKey, getKey } from "$lib/auth";
  import LocaleSwitcher from "$lib/components/LocaleSwitcher.svelte";
  import Logo from "$lib/components/Logo.svelte";

  let value = $state("");
  let show = $state(false);
  let busy = $state(false);
  let error = $state("");

  async function submit(e: Event) {
    e.preventDefault();
    const key = value.trim();
    if (!key) return;
    busy = true;
    error = "";
    try {
      // Verify the key by hitting the bearer-scoped /me before we store it.
      const res = await fetch(`${base}/api/me`, {
        headers: { accept: "application/json", Authorization: `Bearer ${key}` },
      });
      if (res.status === 401) {
        error = $t("That key is not valid.");
        return;
      }
      if (!res.ok) {
        error = $t("Could not verify the key. Try again.");
        return;
      }
      setKey(key);
      await goto(`${base}/`);
    } catch {
      error = $t("Could not reach the server.");
    } finally {
      busy = false;
    }
  }

  // Already signed in? Skip straight to the overview.
  $effect(() => {
    if (getKey()) void goto(`${base}/`);
  });
</script>

<!-- One centred card on the grey canvas: the mark, the heading, the key, one help line. -->
<div
  class="relative flex min-h-dvh items-center justify-center bg-surface-canvas px-4 py-10"
>
  <div class="absolute right-4 top-4"><LocaleSwitcher compact /></div>

  <div class="w-full max-w-md">
  <Card testid="login-card">
  <div class="flex flex-col gap-6">
    <div class="flex items-center gap-2 text-heading font-semibold text-ink">
      <Logo /> Helm
    </div>

    <form onsubmit={submit} class="flex flex-col gap-4">
      <h1 class="text-section font-semibold text-ink">{$t("Sign in")}</h1>
      <div class="flex flex-col gap-1">
        <label class="text-label text-ink-muted" for="login-key"
          >{$t("Your API key")}</label
        >
        <div class="flex gap-2">
          <input
            id="login-key"
            data-testid="login-key"
            class="input min-w-0 flex-1 font-mono"
            type={show ? "text" : "password"}
            autocomplete="off"
            placeholder="helm_..."
            bind:value
            disabled={busy}
          />
          <button
            type="button"
            class="btn-secondary shrink-0"
            data-testid="login-toggle"
            aria-pressed={show}
            onclick={() => (show = !show)}
          >
            {show ? $t("Hide") : $t("Show key")}
          </button>
        </div>
      </div>
      {#if error}
        <Callout tone="danger">{error}</Callout>
      {/if}
      <button
        class="btn-primary w-full"
        data-testid="login-submit"
        type="submit"
        disabled={busy || !value.trim()}
      >
        {busy ? $t("Verifying…") : $t("Continue")}
      </button>
    </form>

    <p class="field-help">
      {$t(
        "Your key stays in this browser tab only and is sent over HTTPS with each request. Closing the tab signs you out.",
      )}
    </p>
  </div>
  </Card>
  </div>
</div>
