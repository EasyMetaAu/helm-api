<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { getHealth, type HealthState } from '$lib/api/gateway.js';
  import { t } from '$lib/i18n';

  // Header health signal: a dot plus Online / Degraded / Offline, probed every 30s.
  // Fail-open (CLAUDE.md Principle 3): a failed probe reads as Offline, it never breaks
  // the admin shell. Version, GitHub and language live in the account menu.
  const POLL_MS = 30_000;

  let health = $state<HealthState>('offline'); // pessimistic until the first probe
  let probed = $state(false); // false → "Checking…" rather than a misleading state

  let timer: ReturnType<typeof setInterval> | undefined;

  async function probeHealth(): Promise<void> {
    try {
      health = await getHealth();
    } catch {
      health = 'offline';
    } finally {
      probed = true;
    }
  }

  onMount(() => {
    void probeHealth();
    timer = setInterval(() => void probeHealth(), POLL_MS);
  });

  onDestroy(() => {
    if (timer) clearInterval(timer);
  });

  const dotClass = $derived(
    health === 'online' ? 'bg-success' : health === 'degraded' ? 'bg-warning' : 'bg-danger',
  );
  const healthLabel = $derived(
    !probed
      ? 'Checking…'
      : health === 'online'
        ? 'Online'
        : health === 'degraded'
          ? 'Degraded'
          : 'Offline',
  );
</script>

<span
  class="flex items-center gap-1.5 text-caption text-ink-muted"
  title={$t(healthLabel)}
  data-testid="gateway-health"
>
  <span class="h-2 w-2 shrink-0 rounded-full {dotClass}"></span>
  <span class="sr-only sm:not-sr-only sm:inline">{$t(healthLabel)}</span>
</span>
