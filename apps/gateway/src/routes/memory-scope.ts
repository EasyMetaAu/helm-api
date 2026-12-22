import { type MemoryScope, resolveMemoryMode } from "@helm/core";
import type { MemoryDecision, MemoryMode, MemoryThreadSource } from "@helm/shared";
import { conversationSignal } from "./session-capture.js";

// Only authenticated key policy determines project membership.
function nonEmpty(value: string | undefined | null): string | null {
  return value !== undefined && value !== null && value.length > 0 ? value : null;
}

// Per-key memory defaults, threaded from the resolved ApiKeyRecord by each
// route's auth identity (snake_case columns → this camelCase view).
export interface MemoryKeyDefaults {
  mode: MemoryMode;
  projectId: string | null;
  threadSource: MemoryThreadSource;
}

// Body-derived thread signals the ROUTE extracts before calling the resolver
// (the resolver never parses a body itself). All best-effort: absent/empty are
// ignored. The x-session-key header is read internally via headerGet.
export interface MemoryThreadSignals {
  // Body metadata.thread_id / conversation_id (any surface).
  metadataThreadId?: string | null;
  // OpenAI chat / Responses body `prompt_cache_key` — the per-conversation cache
  // affinity key OpenClaw and Codex already send.
  promptCacheKey?: string | null;
  // Anthropic body `metadata.user_id` — the session-stable hash Claude Code and
  // OpenClaw already send.
  metadataUserId?: string | null;
}

// Which link of the chain produced the thread anchor (observability: stamped
// into DecisionRecord.memory.thread_source + logs). null = no thread resolved.
export type ResolvedThreadSource =
  | "header"
  | "metadata_thread_id"
  | "session_key"
  | "thread-id"
  | "session-id"
  | "metadata.user_id.session_id";

export interface ResolvedMemoryScope extends MemoryScope {
  threadSource: ResolvedThreadSource | null;
}

// Resolve the memory scope from a header-getter (name → value | undefined), the
// key's stored defaults, and the route-extracted body signals. The getter
// mirrors Hono's `c.req.header(name)` contract so the same function serves the
// IR-metadata path on the Anthropic surface too.
export function resolveMemoryScope(
  headerGet: (name: string) => string | undefined,
  accountId: string,
  opts?: { defaults?: MemoryKeyDefaults; signals?: MemoryThreadSignals },
): ResolvedMemoryScope {
  const defaults = opts?.defaults;

  const requestMode = nonEmpty(headerGet("x-memory-mode"));
  let mode = requestMode === null ? (defaults?.mode ?? "inject") : resolveMemoryMode(requestMode);
  const requested = nonEmpty(headerGet("x-project-id"));
  const projectId = defaults ? defaults.projectId : requested;
  if (defaults?.mode === "off" || (requested !== null && requested !== projectId)) mode = "off";
  else if (defaults?.mode === "observe" && mode === "inject") mode = "observe";
  const automatic = defaults?.threadSource === "auto";
  const signal = conversationSignal(
    (name) => (automatic || name === "x-thread-id" ? headerGet(name) : undefined),
    automatic
      ? {
          metadata: {
            thread_id: opts?.signals?.metadataThreadId ?? undefined,
            user_id: opts?.signals?.metadataUserId,
          },
        }
      : {},
  );
  const threadId = signal?.rawId ?? null;
  const source = signal?.source;
  const threadSource: ResolvedThreadSource | null =
    source === "x-thread-id"
      ? "header"
      : source === "x-session-key"
        ? "session_key"
        : source === "metadata.thread_id" || source === "metadata.conversation_id"
          ? "metadata_thread_id"
          : (source ?? null);

  return {
    accountId,
    threadId,
    resourceId: nonEmpty(headerGet("x-resource-id")),
    projectId,
    mode,
    threadSource,
  };
}

// Record only the state known at routing time. A deferred write is never
// evidence of storage, and an injected reference is not evidence of adoption.
export function memoryDecision(
  scope: MemoryScope & { threadSource: string | null },
  injected: Omit<MemoryDecision, "thread_source"> | null,
  inbound: NonNullable<MemoryDecision["inbound_status"]>,
): MemoryDecision {
  const reason =
    scope.mode === "off"
      ? "disabled"
      : !scope.threadId
        ? "no_thread"
        : scope.mode === "observe"
          ? "observe_only"
          : "inject_unavailable";
  return {
    ...(injected ?? {
      memory_hydrated: false,
      reflection_version: null,
      observation_count: 0,
      memory_tokens_injected: 0,
      observer_job_id: null,
      memory_writeback_status: "skipped",
      candidates: 0,
      evidence_refs: [],
      facts_injected: 0,
      degraded: false,
      skip_reason: reason,
    }),
    ...(injected?.degraded ? { skip_reason: "load_failed" } : {}),
    mode: scope.mode,
    thread_source: scope.threadSource,
    inbound_status: inbound,
  };
}
