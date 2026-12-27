import type { OAuthProviderStatus } from '$lib/api/oauth';

// A worker is capacity, not an account. Only a successful CLI identity check creates a row.
type Usage = {
  signedIn: boolean;
  email?: string;
  label?: string;
  capturedAt?: number;
  stale?: boolean;
  windows?: {
    group: string;
    id: string;
    window: string;
    remaining: number;
    reset: string | null;
  }[];
};

export const agyProvider: OAuthProviderStatus = {
  id: 'agy',
  name: 'Antigravity CLI (Agy)',
  flow: 'manual_paste',
  accounts: [],
};

class AgyRejected extends Error {}

async function request<T>(
  slot: string,
  action: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/admin/api/agy/' + encodeURIComponent(slot) + '/' + action, {
    cache: 'no-store',
    signal,
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok && response.status < 500 && response.status !== 409) throw new AgyRejected();
  if (!response.ok) throw Error('agy_unavailable');
  return response.json();
}

export class AgyConnections {
  private slots = $state<string[]>([]);
  private usage = $state<Record<string, Usage | null>>({});
  private failed = $state(false);
  private controller = new AbortController();
  private pending = new Map<string, AbortController>();
  configured = $derived(this.slots.length > 0);
  unavailable = $derived(this.failed || this.slots.some((slot) => this.usage[slot] === null));
  free = $derived(this.slots.find((slot) => this.usage[slot]?.signedIn === false));
  accounts = $derived(
    this.slots.flatMap((slot) => {
      const data = this.usage[slot];
      return data?.signedIn ? [{ slot, ...data, name: data.label || data.email || slot }] : [];
    }),
  );

  destroy() {
    this.controller.abort();
    for (const task of this.pending.values()) task.abort();
  }

  async load(force = false) {
    const signal = this.controller.signal;
    try {
      const r = await fetch('/admin/api/agy/accounts', { cache: 'no-store', signal });
      if (!r.ok && r.status !== 404) throw Error('agy_unavailable');
      const slots: string[] = r.ok ? (await r.json()).accounts : [];
      if (!Array.isArray(slots) || signal.aborted) return;
      this.slots = slots;
      await Promise.all(slots.map((slot) => this.read(slot, force)));
      this.failed = false;
    } catch {
      if (!signal.aborted) this.failed = true;
    }
  }

  async read(slot: string, force = true) {
    this.pending.get(slot)?.abort();
    const task = new AbortController();
    this.pending.set(slot, task);
    try {
      const data = await request<Usage>(
        slot,
        force ? 'refresh' : 'usage',
        force ? {} : undefined,
        task.signal,
      );
      if (!task.signal.aborted) this.usage[slot] = data;
    } catch (error) {
      if (task.signal.aborted) return;
      const last = this.usage[slot];
      this.usage[slot] =
        last?.signedIn && last.windows?.length && !(error instanceof AgyRejected)
          ? { ...last, stale: true }
          : null;
    } finally {
      if (this.pending.get(slot) === task) this.pending.delete(slot);
    }
  }

  async start(slot: string) {
    const data = await request<{ url: string; challenge: string }>(slot, 'login', {});
    if (new URL(data.url).origin !== 'https://accounts.google.com' || !data.challenge)
      throw Error('agy_unavailable');
    return data;
  }
  async bind(slot: string, challenge: string, code: string, label: string) {
    await request(slot, 'bind', { challenge, code, label });
    await this.read(slot, false);
  }
  async disconnect(slot: string) {
    await request(slot, 'logout', {});
    this.pending.get(slot)?.abort();
    this.usage[slot] = { signedIn: false };
  }
}
