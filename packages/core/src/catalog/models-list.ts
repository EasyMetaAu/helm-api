import {
  type CatalogEntry,
  type ClientId,
  JEV_DECISION_LANE,
  type ModelObject,
  type ModelsList,
  type ReasoningEffort,
  ReasoningEffortSchema,
} from "@helm/shared";
import { expandLaneChain } from "../lanes/expand-chain.js";
import type { LanesConfig } from "../lanes/schema.js";
import {
  canSelectJevDecisionLane,
  createBlockedModelMatcher,
  isDecisionsModelBlocked,
} from "../model-blocking.js";

// buildModelsList — the pure data builder behind GET /v1/models. Framework-free
// (principle 1): the gateway route serializes the result; this module decides
// WHAT a given key may see, honoring principle 6 (lanes are the public face; a
// concrete provider alias is supply-chain detail) and principle 7 (lanes never
// leak pricing/capabilities).
//
//   • Default key  → lanes (config order) + the `auto` directive. Nothing else.
//   • allow_custom_model key → the above, PLUS every configured provider alias
//     (sorted) enriched with catalog capabilities/pricing and the set of lanes
//     that can route to it. Those keys already bypass the lane abstraction, so
//     exposing the aliases they can name is consistent, not a leak.
//   • allowedLanes (per-key cap) restricts which lanes are visible AND the lane
//     membership reported for each alias — the listing reflects what the key can
//     actually use, never more.

// The OpenAI model object requires a `created` timestamp; Helm has no per-model
// creation date, so a stable constant is used (clients only need the field).
const CREATED = 0;
// The "let the router decide" directive — a first-class selectable id, not a lane.
const AUTO_ID = "auto";
const OWNER_HELM = "helm";

export interface BuildModelsListInput {
  lanes: LanesConfig;
  /** Capability/pricing metadata keyed by model alias (loadRuntimeCatalog). */
  catalog: Map<string, CatalogEntry>;
  /** Configured provider aliases: config.providers[].models[].alias. */
  providerAliases: string[];
  /** The authenticated key's allow_custom_model cap. */
  allowCustomModel: boolean;
  /** The key's allowed_lanes cap; null/undefined = unconstrained. */
  allowedLanes?: string[] | null;
  /** Case-insensitive concrete alias patterns hidden from and unavailable to this key. */
  blockedModels?: string[] | null;
}

// Provider name an alias is owned by: the prefix before the first "/" (e.g.
// "deepseek/pro" → "deepseek"). Falls back to the whole id if unprefixed.
function ownerOf(alias: string): string {
  const slash = alias.indexOf("/");
  return slash > 0 ? alias.slice(0, slash) : alias;
}

export function buildModelsList(input: BuildModelsListInput): ModelsList {
  const { lanes, catalog, providerAliases, allowCustomModel } = input;

  const blocked = createBlockedModelMatcher(input.blockedModels);
  const availableAliases = new Set(providerAliases);
  const isBlocked = (alias: string): boolean => blocked?.matches(alias) === true;
  const laneHasVisibleCandidate = (name: string): boolean =>
    expandLaneChain(name, lanes).some((alias) => availableAliases.has(alias) && !isBlocked(alias));

  // Visible lanes: config (insertion) order, narrowed by the key's allowed_lanes
  // and by the key's blocked_models/current provider aliases. A lane whose entire
  // expanded chain is blocked or unavailable is not usable, so do not advertise it.
  const allowed = input.allowedLanes ?? null;
  const visibleLanes = Object.keys(lanes).filter((name) =>
    name === JEV_DECISION_LANE
      ? canSelectJevDecisionLane(allowCustomModel, allowed) &&
        !isBlocked(name) &&
        !isDecisionsModelBlocked(lanes[name]!.primary, input.blockedModels)
      : (allowed === null || allowed.includes(name)) && laneHasVisibleCandidate(name),
  );

  const data: ModelObject[] = [];

  // 1) Lane entries (the public abstraction) — no pricing/capabilities.
  for (const name of visibleLanes) {
    data.push({
      id: name,
      object: "model",
      created: CREATED,
      owned_by: OWNER_HELM,
      type: "lane",
      lanes: [name],
    });
  }

  // 2) The `auto` directive — selectable only when at least one lane is actually
  // usable by this key. An empty allowed_lanes whitelist is deny-all and must not
  // advertise a directive that deterministic routing will reject.
  if (visibleLanes.some((name) => name !== JEV_DECISION_LANE)) {
    data.push({
      id: AUTO_ID,
      object: "model",
      created: CREATED,
      owned_by: OWNER_HELM,
      type: "lane",
    });
  }

  // 3) Concrete aliases — only for keys allowed to name a model directly.
  if (allowCustomModel) {
    // Precompute alias → visible lanes that can route to it, by expanding each
    // visible lane's chain to its leaf aliases once.
    const membership = new Map<string, string[]>();
    for (const name of visibleLanes) {
      for (const alias of expandLaneChain(name, lanes)) {
        const arr = membership.get(alias);
        if (arr) arr.push(name);
        else membership.set(alias, [name]);
      }
    }

    const uniqueAliases = [...new Set(providerAliases)]
      .filter((alias) => !isBlocked(alias))
      .sort((a, b) => a.localeCompare(b));
    for (const alias of uniqueAliases) {
      const meta = catalog.get(alias);
      data.push({
        id: alias,
        object: "model",
        created: CREATED,
        owned_by: ownerOf(alias),
        type: "model",
        lanes: membership.get(alias) ?? [],
        ...(meta ? { capabilities: meta.capabilities, pricing: meta.pricing } : {}),
      });
    }
  }

  return { object: "list", data };
}

// Discovery is a presentation rule, never a provider-selection constraint. Lane
// entries retain their entire cross-family fallback chain. Resolve configured
// aliases to wire model IDs so arbitrary alias/provider names cannot mislabel them.
export function isModelVisibleForClient(
  model: string,
  client: ClientId | null | undefined,
): boolean {
  if (client === undefined) return true;
  const name = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  switch (client) {
    case "codex_app":
    case "codex_cli":
      return /^(?:gpt-|chatgpt-|codex-|o[1-9][0-9]*(?:[-.]|$))/.test(name);
    case "claude_cli":
    case "claude_desktop":
      return name.startsWith("claude-");
    case "grok_cli":
      return name.startsWith("grok-");
    default:
      return false;
  }
}

// Generic quality/task/custom lanes retain their routing abstraction. Public
// family-named lanes are discovery entries too; never classify them by primary
// or fallback candidates, which would change the meaning of generic lanes.
function isLaneVisibleForClient(id: string, client: ClientId | null): boolean {
  const name = id.toLowerCase();
  const family = /^(gpt|chatgpt|codex|claude|grok|gemini|deepseek)(?:[-.]|$)/.exec(name)?.[1];
  if (family !== undefined) return isModelVisibleForClient(`${family}-lane`, client);
  if (/^o[1-9][0-9]*(?:[-.]|$)/.test(name)) return isModelVisibleForClient(name, client);
  return true;
}

export function filterModelsForClient(
  list: ModelsList,
  client: ClientId | null | undefined,
  modelNames?: ReadonlyMap<string, string>,
): ModelsList {
  if (client === undefined) return list;
  return {
    ...list,
    data: list.data.filter((model) =>
      model.type === "lane"
        ? isLaneVisibleForClient(model.id, client)
        : isModelVisibleForClient(modelNames?.get(model.id) ?? model.id, client),
    ),
  };
}

// An explicit lane grant also permits keys without custom-model access to pin
// that lane. Keys restricted to automatic classification cannot pin a model.
export function pickerLaneCapabilities(
  input: Pick<
    BuildModelsListInput,
    "lanes" | "allowedLanes" | "blockedModels" | "allowCustomModel"
  > & {
    picker: "codex" | "claude";
    maxReasoningEffort?: ReasoningEffort | null;
    // undefined: unavailable. null: reachable but no known limits.
    candidate: (alias: string) => CatalogEntry | null | undefined;
    isImageModel?: (slug: string) => boolean;
  },
  client: ClientId | null | undefined,
) {
  const { lanes, allowedLanes } = input;
  const blocked = createBlockedModelMatcher(input.blockedModels);
  const result: {
    slug: string;
    contextWindow: number;
    vision: boolean;
    efforts: ReasoningEffort[];
  }[] = [];
  for (const [slug, lane] of Object.entries(lanes)) {
    const enabled = input.picker === "codex" ? lane.show_in_codex : lane.show_in_claude;
    if (!enabled || slug === AUTO_ID || slug === JEV_DECISION_LANE || input.isImageModel?.(slug))
      continue;
    if (!(allowedLanes?.includes(slug) ?? input.allowCustomModel)) continue;
    if (client !== undefined && !isLaneVisibleForClient(slug, client)) continue;
    if (blocked?.matches(slug)) continue;
    // An unknown limit on a reachable fallback makes any advertised size unsafe.
    let contextWindow = Number.POSITIVE_INFINITY;
    let vision = true;
    const levels = ReasoningEffortSchema.options;
    const limit = input.maxReasoningEffort;
    let efforts =
      input.picker === "codex" && lane.reasoning_effort === undefined
        ? levels.slice(0, limit == null ? levels.length : levels.indexOf(limit) + 1)
        : [];
    for (const alias of expandLaneChain(slug, lanes)) {
      if (blocked?.matches(alias)) continue;
      const entry = input.candidate(alias);
      if (entry === undefined) continue;
      const caps = entry?.capabilities;
      if (!caps?.supportsTools || !caps.supportsStreaming || !caps.maxContextTokens) {
        contextWindow = 0;
        break;
      }
      contextWindow = Math.min(contextWindow, caps.maxContextTokens);
      vision &&= caps.supportsVision;
      // Only publish explicitly enumerated tiers that reach every candidate unchanged.
      const wire = caps.reasoningEffort?.openaiReasoning;
      efforts = efforts.filter(
        (level) =>
          wire?.supported && wire.levels?.includes(level) && (wire.map?.[level] ?? level) === level,
      );
    }
    if (Number.isFinite(contextWindow) && contextWindow > 0)
      result.push({ slug, contextWindow, vision, efforts });
  }
  return result;
}
