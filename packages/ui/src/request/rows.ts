// The shape of one request row and the small pure rules behind it. Each app maps its own
// list item (admin `RequestListItem`, portal `PortalRequestRow`) into `RequestRowData`; the
// shared `RequestRows` component then draws the same row for both.

export type StreamOutcome =
  | 'completed'
  | 'incomplete'
  | 'failed'
  | 'client_aborted'
  | 'truncated'
  | null;
export type DecidedBy = 'rules' | 'eval' | 'default' | 'fallback';

export interface RequestRowData {
  /** The Helm request id: list key and detail route. */
  id: string;
  /** Epoch ms or an ISO timestamp; the app's `formatTime` renders it. */
  ts: string | number;
  traceId: string | null;
  status: 'ok' | 'error';
  streamOutcome: StreamOutcome;
  /** The provider error class of a failed request (a code the app translates). */
  errorClass: string | null;
  fallbackCount: number;
  /** Who made the request: the key (admin) or the recognised client (portal). Null shows no one. */
  who: { name: string; icon: string | null | undefined; clientKind?: string | null } | null;
  /** The API key the row belongs to, for "filter by this key". */
  keyId: string | null;
  servedProvider: string | null;
  servedModel: string | null;
  /** The upstream account for the model tooltip, already privacy-resolved by the app. */
  accountLabel: string | null;
  requestedModel: string | null;
  requestedReasoningEffort: string | null;
  session: { ref: string; label: string } | null;
  lane: string;
  decidedBy: DecidedBy;
  taskType: string | null;
  complexity: string | null;
  reasoningEffort: string | null;
  usage: {
    input: number | null;
    output: number | null;
    cached: number | null;
    cacheCreation: number | null;
    nonCached: number | null;
    /** The count was estimated from a partial stream. */
    estimated: boolean;
  };
  costUsd: number | null;
  costEstimated: boolean;
  /** A subscription has no per-request charge: the cost is an estimate at API prices. */
  apiEquivalent: boolean;
  latencyMs: number;
  tps: number | null;
  requestBodyBytes: number | null;
}

/**
 * What the rows need from the app to print words and figures: translation, the formatters the
 * app already uses elsewhere (so a cost or a duration reads alike on every page) and the
 * translated label of each recorded value. Built once per locale change by the app.
 */
export interface RequestRowsContext {
  t: (key: string, vars?: Record<string, string | number>) => string;
  formatTime: (ts: string | number) => string;
  formatDuration: (ms: number) => string;
  formatCost: (n: number | null) => string;
  formatTokens: (n: number | null) => string;
  /** Throughput with its localized unit ("151 tok/s"). */
  formatTps: (n: number | null) => string;
  formatBytes: (n: number | null) => string;
  shortId: (id: string | null) => string;
  shortSession: (label: string | null, ref: string | null) => string;
  /** The translated label of a recorded value of one kind. */
  label: (
    kind: 'lane' | 'decidedBy' | 'taskType' | 'complexity' | 'effort' | 'error',
    value: string | null,
  ) => string;
}

/** A stream that ended early: the provider answered, the client did not get all of it. */
export function isPartial(outcome: StreamOutcome): boolean {
  return outcome === 'incomplete' || outcome === 'client_aborted' || outcome === 'truncated';
}

/** A failed request that never produced any output. */
export function isNotServed(row: Pick<RequestRowData, 'status' | 'streamOutcome'>): boolean {
  return row.status === 'error' && !isPartial(row.streamOutcome);
}

/**
 * The model the client asked for, only when it tells the reader something: not the routed
 * "auto", and not a request that was served by exactly that model.
 */
export function visibleRequestedModel(
  row: Pick<RequestRowData, 'requestedModel' | 'servedModel' | 'status'>,
): string | null {
  if (!row.requestedModel || row.requestedModel === 'auto') return null;
  if (row.status !== 'error' && row.requestedModel === row.servedModel) return null;
  return row.requestedModel;
}

/** The share of the input that came from the prompt cache, as a whole percent. */
export function cacheHitPercent(usage: Pick<RequestRowData['usage'], 'input' | 'cached'>): string {
  const { input, cached } = usage;
  if (input === null || cached === null || input <= 0) return '—';
  return `${Math.min(100, Math.round((cached / input) * 100))}%`;
}

/** The full session value for a tooltip: what a person wrote, else the whole ref. */
export function sessionTitle(session: { ref: string; label: string }): string {
  return /\s/.test(session.label) ? session.label : session.ref;
}

/** Cost with the estimate marker in front when it is an estimate. */
export function costText(
  row: Pick<RequestRowData, 'costUsd' | 'costEstimated'>,
  format: (n: number | null) => string,
): string {
  const rendered = format(row.costUsd);
  return row.costUsd !== null && row.costEstimated ? `≈${rendered}` : rendered;
}
