<script lang="ts">
  import { onMount } from 'svelte';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import QuotaRows from '$lib/providers/QuotaRows.svelte';
  import { formatTimestamp } from '$lib/format';
  import { locale, t } from '$lib/i18n';
  let { account }: { account: string } = $props();
  type Usage = {
    signedIn: boolean;
    email?: string;
    capturedAt?: number;
    windows?: {
      id: string;
      group: string;
      window: string;
      remaining: number;
      reset: string | null;
    }[];
  };
  let usage = $state<Usage>(),
    flow = $state<{ url: string; challenge: string }>(),
    code = $state(''),
    busy = $state(false),
    error = $state(false),
    confirm = $state(false);
  const label = $derived(displayAccount($accountPrivacy, 'agy', account));
  const windows = $derived(
    (usage?.windows ?? []).map((w) => ({
      key: JSON.stringify([w.group, w.id, w.window]),
      label: w.group + ' · ' + (w.window === 'weekly' ? $t('Weekly') : w.window),
      used: 100 - w.remaining,
      resetText: w.reset
        ? $t('Resets at') + ' ' + formatTimestamp(w.reset, $locale, { seconds: false })
        : '',
    })),
  );
  const controller = new AbortController();
  export async function refresh() {
    if (!flow && !confirm) await update('refresh');
  }
  async function request(action: string, body?: object) {
    const response = await fetch('/admin/api/agy/' + encodeURIComponent(account) + '/' + action, {
      cache: 'no-store',
      signal: controller.signal,
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok) throw Error('agy_unavailable');
    return response.json();
  }
  async function update(action = 'usage') {
    if (busy) return;
    busy = true;
    error = false;
    confirm = false;
    try {
      if (action === 'login') {
        const data = await request('login', {});
        if (new URL(data.url).origin !== 'https://accounts.google.com')
          throw Error('untrusted_origin');
        flow = data;
        return;
      }
      if (action === 'bind' && flow) {
        const body = { challenge: flow.challenge, code };
        code = '';
        flow = undefined;
        await request('bind', body);
      }
      if (action === 'logout') await request('logout', {});
      usage = action === 'refresh' ? await request('refresh', {}) : await request('usage');
    } catch {
      error = true;
      usage = undefined;
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void update();
    const timer = setInterval(() => {
      if (!flow && !confirm && !document.hidden) void update();
    }, 300000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  });
</script>

<section aria-label={label} class="@container min-w-0 px-[var(--space-card)] py-4 first:pt-0">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="min-w-0">
      <h3 class="break-all font-semibold">{label}</h3>
      {#if usage?.email && !$accountPrivacy}<p class="break-all text-body text-ink-muted">
          {usage.email}
        </p>{/if}
    </div>
    <div class="flex flex-wrap gap-2">
      {#if !flow}
        <button
          type="button"
          class="btn-secondary"
          disabled={busy}
          onclick={() => void update('refresh')}>{busy ? $t('Loading…') : $t('Refresh')}</button
        >
        {#if usage?.signedIn}
          {#if confirm}<button type="button" class="btn-secondary" onclick={() => (confirm = false)}
              >{$t('Cancel')}</button
            >{/if}
          <button
            type="button"
            class="btn-secondary"
            disabled={busy}
            onclick={() => (confirm ? void update('logout') : (confirm = true))}
            >{confirm ? $t('Confirm {action}', { action: $t('Sign out') }) : $t('Sign out')}</button
          >
        {:else if usage}
          <button
            type="button"
            class="btn-primary"
            disabled={busy}
            onclick={() => void update('login')}>{$t('Start sign-in')}</button
          >
        {/if}
      {/if}
    </div>
  </div>
  {#if error}<p role="alert" class="alert-error mt-2">{$t('Unavailable')}</p>{/if}
  {#if flow}
    <form
      class="mt-3 grid min-w-0 gap-3"
      onsubmit={(e) => {
        e.preventDefault();
        void update('bind');
      }}
    >
      <p>{$t('Sign in in your browser, then paste the authorization code back here.')}</p>
      <a
        class="btn-secondary justify-self-start"
        href={flow.url}
        target="_blank"
        rel="noopener noreferrer"
        referrerpolicy="no-referrer">Google · {$t('Open in new tab')}</a
      >
      <label class="grid gap-1"
        >{$t('Paste the authorization code')}
        <input
          type="password"
          class="input min-w-0"
          autocomplete="off"
          required
          maxlength="4096"
          bind:value={code}
        /></label
      >
      <div class="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          class="btn-secondary"
          onclick={() => {
            flow = undefined;
            code = '';
          }}>{$t('Cancel')}</button
        >
        <button type="submit" class="btn-primary" disabled={busy || !code.trim()}
          >{$t('Bind account')}</button
        >
      </div>
    </form>
  {:else if usage?.signedIn}
    <div class="mt-3 grid gap-3">
      {#if windows.length}
        <QuotaRows {windows} showRemaining />
      {:else}
        <p class="text-ink-muted">{$t('Quota unavailable')}</p>
      {/if}
      {#if usage.capturedAt}<span class="text-caption text-ink-muted"
          >{$t('Quota captured at')}
          {formatTimestamp(usage.capturedAt, $locale, { seconds: false })}</span
        >{/if}
    </div>
  {/if}
</section>
