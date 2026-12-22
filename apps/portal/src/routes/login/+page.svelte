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
    if (!key) {
      error = $t("Enter your API key.");
      return;
    }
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

<!-- The same sign-in as the admin's: the brand block, one card (heading, one line of lead,
     the field, the button, the privacy line) and a quiet footer, on the grey canvas. -->
<div
  class="flex min-h-dvh items-center justify-center bg-surface-canvas px-4 py-8"
  data-testid="login-page"
>
  <main class="flex w-full max-w-[26.25rem] flex-col gap-6">
    <div class="flex items-center justify-center gap-3">
      <Logo />
      <div class="leading-tight">
        <div class="text-body font-semibold tracking-tight text-ink">Helm</div>
        <div class="text-caption text-ink-faint">{$t("LLM Gateway")}</div>
      </div>
    </div>

    <Card testid="login-card" level={2} padding="none">
      <form onsubmit={submit} class="flex flex-col gap-5 p-6 sm:p-8" novalidate>
        <div class="flex flex-col gap-2">
          <h1 class="text-display font-semibold tracking-tight text-ink">
            {$t("Sign in to Helm")}
          </h1>
          <p class="text-body text-ink-muted">
            {$t("See your usage, requests and key settings.")}
          </p>
        </div>

        <div class="flex flex-col gap-1.5">
          <label class="field-label" for="login-key">{$t("Your API key")}</label>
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
          disabled={busy}
        >
          {busy ? $t("Verifying…") : $t("Continue")}
        </button>

        <p class="flex items-start gap-2 text-caption text-ink-muted">
          <svg
            class="mt-px h-4 w-4 shrink-0 text-brand"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
            ><path d="M12 3.75 5.25 6v5.25c0 4.45 2.84 7.95 6.75 9 3.91-1.05 6.75-4.55 6.75-9V6L12 3.75Z" /><path
              d="m9.5 12 1.65 1.65L14.75 10"
            /></svg
          >
          <span
            >{$t(
              "Your key stays in this browser tab only and is sent over HTTPS with each request. Closing the tab signs you out.",
            )}</span
          >
        </p>
      </form>
    </Card>

    <div class="flex flex-col items-center gap-3 text-caption text-ink-faint">
      <LocaleSwitcher compact />
      <p>{$t("Self-hosted LLM gateway")}</p>
    </div>
  </main>
</div>
