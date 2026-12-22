import { mcpTool } from "./client";
import type { MemoryStatus } from "./memory-types";

// Portal memory over MCP tools/call (docs/12 §4.2 endpoint 6). accountId/projectId
// are server-derived from the bearer key — never sent (R3/R4).
// MemoryStatus + the fact-status filter live in alias-free modules so the pure
// filter predicate is unit-testable without SvelteKit's $app/$lib runtime.
export type { MemoryStatus } from "./memory-types";
export {
  factMatchesStatus,
  type FactStatusFilter,
} from "./fact-status";

export interface Fact {
  revision?:number;
  source?:{kind:string;author:string;at:string}|null;
  pinned?:boolean;
  disabled?:boolean;
  validFrom?:string;
  invalidAt?:string|null;
  scope?:{projectId:string|null;resourceId:string|null;threadId:string|null};
  id: string;
  subject: string | null;
  text: string;
  importance: number;
  status: MemoryStatus;
  superseded: boolean;
  createdAt: string;
  updatedAt: string;
  subjectKey: string;
  factText: string;
  expiredAt: string | null;
}

export interface Reflection {
  id: string;
  text: string;
  version: number;
  status: "active" | "archived";
  updatedAt: string;
  reflectionText: string;
}

export interface FactCreateResult {
  added: string[];
  resurrected?: string[];
  superseded: string[];
  deduped: boolean;
}

interface RawFact {
  id: string;
  subject: string | null;
  text: string;
  importance: number;
  status: MemoryStatus;
  superseded: boolean;
  createdAt: string;
  updatedAt: string;
}

interface RawReflection {
  id: string;
  text: string;
  version: number;
  status: "active" | "archived";
  updatedAt: string;
}

function normalizeFact(f: RawFact): Fact {
  return {
    ...f,
    subjectKey: f.subject ?? "",
    factText: f.text,
    expiredAt: f.superseded ? f.updatedAt : null,
  };
}

function normalizeReflection(r: RawReflection): Reflection {
  return { ...r, reflectionText: r.text };
}

export async function listFacts(
  options: { includeInactive?: boolean; limit?: number; offset?: number;search?:string;status?:import("./fact-status").FactStatusFilter } = {},
): Promise<{ total: number; facts: Fact[] }> {
  const page = await mcpTool<{ total: number; facts: RawFact[] }>(
    "memory_list",
    {
      type: "fact",
      search:options.search,status:options.status,
      includeInactive: options.includeInactive ?? false,
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
    },
  );
  return { total: page.total, facts: page.facts.map(normalizeFact) };
}

export async function listReflections(
  options: { includeInactive?: boolean; limit?: number; offset?: number } = {},
): Promise<{ total: number; reflections: Reflection[] }> {
  const page = await mcpTool<{ total: number; reflections: RawReflection[] }>(
    "memory_list",
    {
      type: "reflection",
      includeInactive: options.includeInactive ?? false,
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
    },
  );
  return {
    total: page.total,
    reflections: page.reflections.map(normalizeReflection),
  };
}

export function createFact(
  subject: string,
  text: string,
  importance: number,
): Promise<FactCreateResult> {
  return mcpTool("memory_add", {
    type: "fact",
    subject: subject.trim(),
    text: text.trim(),
    importance,
  });
}

export async function updateFact(
  id: string,
  patch: { text: string; importance: number; status: MemoryStatus;expectedRevision?:number },
): Promise<Fact> {
  const updated = await mcpTool<RawFact>("memory_update", {
    type: "fact",
    id,
    expectedRevision:patch.expectedRevision,
    text: patch.text.trim(),
    importance: patch.importance,
    status: patch.status,
  });
  return normalizeFact(updated);
}

export async function setPinned(fact:Fact):Promise<Fact>{
 return normalizeFact(await mcpTool<RawFact>("memory_update",{type:"fact",id:fact.id,expectedRevision:fact.revision,pinned:!fact.pinned}));
}
export function setDisabled(fact:Fact):Promise<{changed:boolean}>{
 return mcpTool("memory_disable",{type:"fact",id:fact.id,disabled:!fact.disabled});
}
export function deleteFact(id: string): Promise<{deleted:boolean}> {
  return mcpTool("memory_delete", { type: "fact", id });
}

export async function updateReflection(
  id: string,
  text: string,
): Promise<Reflection> {
  const updated = await mcpTool<RawReflection>("memory_update", {
    type: "reflection",
    id,
    text: text.trim(),
  });
  return normalizeReflection(updated);
}

export function deleteReflection(id: string,purge:boolean): Promise<{deleted:boolean}> {
  return mcpTool("memory_delete", { type: "reflection", id,purge });
}

export async function searchFacts(query: string): Promise<Fact[]> {
  const result = await mcpTool<{ facts?: RawFact[] }>("memory_search", {
    type: "fact",
    query: query.trim(),
    includeInactive: true,
    limit: 100,
  });
  return (result.facts ?? []).map(normalizeFact);
}

export function markUseful(fact:Fact):Promise<Fact>{
 return mcpTool<RawFact>("memory_update",{type:"fact",id:fact.id,expectedRevision:fact.revision,useful:true}).then(normalizeFact);
}
