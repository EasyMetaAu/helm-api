import { createHash } from "node:crypto";
import type { LanesConfig, OpenAICodexModelsResult } from "@helm/core";
import {
  buildModelsList,
  createBlockedModelMatcher,
  filterModelsForClient,
  isModelVisibleForClient,
  pickerLaneCapabilities,
} from "@helm/core";
import { type CatalogEntry, classifyClient, makeHelmError } from "@helm/shared";
import type { Context, Hono } from "hono";
import type { AppEnv } from "../app.js";
import { isClaudeDiscovery } from "../middleware/client-policy.js";
import { HelmHttpError } from "../middleware/error-handler.js";
import { requestSignal } from "../middleware/limits.js";
import { normalizeOpenAICodexClientVersion } from "../oauth/codex-client-version.js";
import { codexLaneModel } from "../oauth/codex-model-catalog.js";

// GET /v1/models — OpenAI-compatible model discovery. Behind API-key auth (mounted
// in server.ts) so the listing is KEY-AWARE: the authenticated identity's
// allow_custom_model + allowed_lanes caps decide what buildModelsList returns
// (lanes always; concrete aliases only for keys that may name a model). Pure
// presentation glue — all policy lives in core (principle 1).
export interface ModelsRouteDeps {
  // Live lanes thunk: admin edits rebind the router's lanes at runtime, so read
  // it per request rather than capturing a snapshot.
  lanes: () => LanesConfig;
  // Live runtime catalog, including managed provider capability overrides.
  catalog: Map<string, CatalogEntry>;
  isModelAlias?: (alias: string) => boolean;
  pickerCandidate?: (alias: string) => CatalogEntry | null | undefined;
  isImageModel?: (model: string) => boolean;
  // Configured provider aliases: config.providers[].models[].alias.
  providerAliases: string[] | (() => string[]);
  /** Live alias-to-wire-model map for client-family discovery only. */
  modelNames?: () => ReadonlyMap<string, string>;
  // Live curated subscription (OAuth) aliases — `<provider>/<model>` ids synthesized
  // from bound credentials, not config. Hot-reloadable (admin curation / connect /
  // disconnect), so read per request like `lanes` rather than snapshotted. Optional:
  // absent in headless/no-OAuth deployments. These are concrete aliases, so — like
  // providerAliases — they surface only for allow_custom_model keys (buildModelsList).
  oauthAliases?: () => Iterable<string>;
  // Codex CLI content negotiation. Supplying `client_version` requests the native
  // `{models: ModelInfo[]}` envelope instead of the OpenAI-compatible list. The
  // callback receives the authenticated key caps so native discovery and compact
  // enforce the same entitlement boundary.
  codexModels?: (input: {
    clientVersion: string;
    allowCustomModel: boolean;
    allowedLanes: readonly string[] | null;
    blockedModels: readonly string[] | null;
    signal: AbortSignal;
  }) => OpenAICodexModelsResult | null | Promise<OpenAICodexModelsResult | null>;
  codexModelsTimeoutMs?: number;
  // Records the exact key-filtered ETag returned to Codex CLI. Responses can then
  // replace the upstream account-wide ETag with this same key-scoped value.
  onCodexModelsListed?: (keyId: string, clientVersion: string, etag: string) => void;
}

// ponytail: 30s TTL memo, per caps-fingerprint. A misbehaving client (seen in
// prod: a codex_exec retry loop hammering GET /v1/models ~1/s) otherwise re-runs
// buildModelsList — lane walk + oauth-alias merge + dedup/sort — on every hit.
// The listing depends only on slow-moving inputs (key caps, lanes, oauth aliases),
// so a short TTL absorbs the flood; admin edits to lanes/curation take effect
// within TTL_MS. Bounded to CAP entries (distinct caps shapes are few); a full
// bucket just skips caching that request rather than growing unbounded.
const TTL_MS = 30_000;
const CACHE_CAP = 256;

export const CLAUDE_LANE_PREFIX = "helm-claude/";

type PickerCaps = {
  allowCustomModel?: boolean;
  allowedLanes?: string[] | null;
  blockedModels?: string[] | null;
  clientPolicy?: unknown;
};

export function claudePickerLanes(
  deps: Pick<ModelsRouteDeps, "lanes" | "isImageModel" | "isModelAlias">,
  candidate: NonNullable<ModelsRouteDeps["pickerCandidate"]>,
  caps: PickerCaps,
) {
  const lanes = deps.lanes();
  const blocked = createBlockedModelMatcher(caps.blockedModels);
  return pickerLaneCapabilities(
    {
      lanes,
      candidate,
      isImageModel: deps.isImageModel,
      picker: "claude",
      allowCustomModel: caps.allowCustomModel === true,
      allowedLanes: caps.allowedLanes,
      blockedModels: caps.blockedModels,
    },
    caps.clientPolicy == null ? undefined : "claude_cli",
  )
    .filter(({ slug }) => {
      const id = CLAUDE_LANE_PREFIX + slug;
      return !Object.hasOwn(lanes, id) && !deps.isModelAlias?.(id) && !blocked?.matches(id);
    })
    .map(({ slug, contextWindow }) => ({
      id: CLAUDE_LANE_PREFIX + slug,
      display_name: slug,
      description: `Helm · ${contextWindow} tokens`,
    }));
}

export function registerModelsRoute(app: Hono<AppEnv>, deps: ModelsRouteDeps): void {
  const cache = new Map<string, { at: number; value: ReturnType<typeof buildModelsList> }>();

  const configuredAliases = () =>
    typeof deps.providerAliases === "function" ? deps.providerAliases() : deps.providerAliases;
  const pickerCandidate =
    deps.pickerCandidate ??
    ((alias: string) => {
      const aliases = [...configuredAliases(), ...(deps.oauthAliases?.() ?? [])];
      return aliases.includes(alias) ? (deps.catalog.get(alias) ?? null) : undefined;
    });
  const build = (c: Context<AppEnv>) => {
    const identity = c.get("identity");
    const caps = identity.caps;
    // OAuth aliases are part of the fingerprint so an entitlement expiry is visible
    // immediately; lane/config drift still uses the short TTL.
    const oauth = deps.oauthAliases ? [...deps.oauthAliases()].sort() : [];
    const aliases = configuredAliases();
    const fp = `${caps.allowCustomModel ? 1 : 0}|${JSON.stringify(caps.allowedLanes)}|${JSON.stringify(caps.blockedModels)}|${JSON.stringify(oauth)}|${JSON.stringify(aliases)}`;
    const now = Date.now();
    const hit = cache.get(fp);
    if (hit && now - hit.at < TTL_MS) return hit.value;

    // Merge static config aliases with the LIVE subscription set. buildModelsList
    // dedups + sorts, so an alias that is both configured and OAuth-curated lists once.
    const value = buildModelsList({
      lanes: deps.lanes(),
      catalog: deps.catalog,
      providerAliases: oauth.length ? [...aliases, ...oauth] : aliases,
      allowCustomModel: caps.allowCustomModel,
      allowedLanes: caps.allowedLanes,
      blockedModels: caps.blockedModels,
    });
    if (cache.size < CACHE_CAP || cache.has(fp)) cache.set(fp, { at: now, value });
    return value;
  };

  const discoveryClient = (c: Context<AppEnv>) => {
    if (c.get("identity").caps.clientPolicy == null) return undefined;
    // Auth has already admitted this client. Do not share client-specific bodies
    // through external caches. The internal cache holds only the unfiltered list.
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "User-Agent, Authorization, x-api-key");
    return classifyClient(c.req.header("user-agent"));
  };
  const clientList = (c: Context<AppEnv>) => {
    const client = discoveryClient(c);
    const list = build(c);
    return client === undefined ? list : filterModelsForClient(list, client, deps.modelNames?.());
  };

  app.get("/v1/models", async (c) => {
    if (isClaudeDiscovery(c)) {
      c.header("Cache-Control", "private, no-store");
      return c.json({ data: claudePickerLanes(deps, pickerCandidate, c.get("identity").caps) });
    }
    const rawClientVersion = c.req.query("client_version");
    if (rawClientVersion !== undefined && deps.codexModels !== undefined) {
      const clientVersion = normalizeOpenAICodexClientVersion(rawClientVersion);
      if (clientVersion === null) {
        throw new HelmHttpError(
          makeHelmError({
            error_class: "invalid_request",
            message: "client_version must be a valid semantic version",
            trace_id: c.get("trace_id"),
          }),
        );
      }
      const client = discoveryClient(c);
      if (client !== undefined && client !== "codex_app" && client !== "codex_cli") {
        return c.json({ models: [] }, 200);
      }
      const caps = c.get("identity").caps;
      const timeoutMs = Math.max(1, deps.codexModelsTimeoutMs ?? 5_000);
      const callerSignal = requestSignal(c);
      const catalogDeadline = AbortSignal.timeout(timeoutMs);
      let result: OpenAICodexModelsResult | null;
      try {
        result = await deps.codexModels({
          clientVersion,
          allowCustomModel: caps.allowCustomModel,
          allowedLanes: caps.allowedLanes,
          blockedModels: caps.blockedModels,
          signal: AbortSignal.any([callerSignal, catalogDeadline]),
        });
      } catch (error) {
        // A catalog deadline is not a client disconnect. Keep its 504 visible to
        // WebSocket preflight so the existing authenticated fallback can run.
        callerSignal.throwIfAborted();
        if (!catalogDeadline.aborted) throw error;
        throw new HelmHttpError(
          makeHelmError({
            error_class: "timeout",
            message: "Codex model catalog lookup timed out",
            trace_id: c.get("trace_id"),
          }),
        );
      }
      const lanes = deps.lanes();
      const original = result?.models ?? [];
      // Exact lane names win at execution, including when a key cannot
      // select that lane. Never advertise GPT metadata for a shadowed slug.
      const models = original.filter(
        (model) => !lanes[model.slug]?.show_in_codex && isModelVisibleForClient(model.slug, client),
      );
      const filtered = models.length !== original.length;
      if (Object.values(lanes).some((lane) => lane.show_in_codex)) {
        const entries = pickerLaneCapabilities(
          {
            lanes,
            picker: "codex",
            maxReasoningEffort: caps.maxReasoningEffort,
            candidate: pickerCandidate,
            isImageModel: deps.isImageModel,
            allowCustomModel: caps.allowCustomModel,
            allowedLanes: caps.allowedLanes,
            blockedModels: caps.blockedModels,
          },
          client,
        );
        for (const entry of entries) {
          models.push(codexLaneModel(entry.slug, entry.contextWindow, entry.vision, entry.efforts));
        }
      }
      if (filtered || models.length !== original.length) {
        result = {
          ...result,
          models,
          etag: `"helm-client-${createHash("sha256").update(JSON.stringify(models)).digest("hex")}"`,
        };
      }
      if (result?.etag !== undefined) {
        c.header("ETag", result.etag);
        deps.onCodexModelsListed?.(c.get("identity").keyId, clientVersion, result.etag);
      }
      if (result?.reasoningIncluded === true) {
        c.header("x-reasoning-included", "true");
      }
      return c.json({ models: result?.models ?? [] }, 200);
    }
    return c.json(clientList(c), 200);
  });

  // Retrieve a single model the key can use. An id outside the key's listing is
  // reported as invalid_request (the structured error taxonomy has no 404 class);
  // the OpenAI envelope is rendered by the global handler.
  app.get("/v1/models/:id", (c) => {
    const id = c.req.param("id");
    const model = clientList(c).data.find((m) => m.id === id);
    if (!model) {
      throw new HelmHttpError(
        makeHelmError({
          error_class: "invalid_request",
          message: `model '${id}' not found or not available to this key`,
          trace_id: c.get("trace_id"),
        }),
      );
    }
    return c.json(model, 200);
  });
}
