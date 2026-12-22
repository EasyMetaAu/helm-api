<script lang="ts">
  // Test-only wrapper: RequestRows with an identity translation and plain formatters.
  import RequestRows from '../request/RequestRows.svelte';
  import type { RequestRowData, RequestRowsContext } from '../request/rows.js';

  let {
    rows,
    showKey = true,
    showSession = true,
    detailed = false,
    onopen = () => {},
  }: {
    rows: RequestRowData[];
    showKey?: boolean;
    showSession?: boolean;
    detailed?: boolean;
    onopen?: (id: string) => void;
  } = $props();

  const ctx: RequestRowsContext = {
    t: (key, vars) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? '')),
    formatTime: (ts) => `T${ts}`,
    formatDuration: (ms) => `${ms}ms`,
    formatCost: (n) => (n === null ? '—' : `$${n}`),
    formatTokens: (n) => (n === null ? '—' : String(n)),
    formatTps: (n) => (n === null ? '—' : `${n} tok/s`),
    formatBytes: (n) => (n === null ? '—' : `${n}B`),
    shortId: (id) => (id ?? '').slice(0, 8),
    shortSession: (label, ref) => label ?? ref ?? '',
    label: (_kind, value) => value ?? '—',
  };
</script>

<RequestRows
  {rows}
  {ctx}
  {showKey}
  {showSession}
  {detailed}
  {onopen}
  detailHref={(id) => `/requests/${id}`}
/>
