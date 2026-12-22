import type { Embedder, MemoryStore, ScoreConfig } from "@helm/core";
import type { BodyMemoryAdmission } from "../../runtime/memory-admission.js";

// docs/13 — dependencies for the Memory MCP server (mirrors the admin/route DI
// pattern). The composition root (server.ts) wires store.memory + the same
// chars/4 token estimator the rest of memory uses. Only mounted when
// config.memory.mcp.enabled AND the store implements the management surface.
export interface McpDeps {
  memoryAdmission?: BodyMemoryAdmission;
  memoryStore: MemoryStore;
  sourceForKey?: (keyId: string) => import("@helm/core").EvidenceSource | undefined;
  validateGrant?: (identity: import("../../middleware/auth.js").AuthIdentity) => Promise<boolean>;
  processing?: Parameters<typeof import("../../memory-assistant.js").memoryAssistant>[0];
  vectorModel?: string;
  vectorDimensions?: number;
  readOnlyKeyIds?: string[];
  now: () => Date;
  estimateTokens: (text: string) => number;
  runInBackground: (task: () => Promise<unknown>, onError?: (error: unknown) => void) => boolean;
  // Server version reported in the MCP `initialize` handshake (serverInfo.version).
  serverVersion?: string;
  log?: (line: string) => void;
  // docs/14 — hybrid recall (memory_recall). embedder OPTIONAL (absent ⇒ FTS+score).
  // scoreConfig = memory.forgetting.score; recall = memory.forgetting.facts_retrieval.
  embedder?: Embedder;
  scoreConfig: ScoreConfig;
  recall: { enabled: boolean; topK: number };
}
