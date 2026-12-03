import { decisionsProvider, JEV_DECISION_LANE } from "@helm/shared";

export interface BlockedModelMatcher {
  matches(model: string): boolean;
}

export function createBlockedModelMatcher(
  blockedModels: readonly string[] | null | undefined,
): BlockedModelMatcher | null {
  if (!Array.isArray(blockedModels) || blockedModels.length === 0) return null;

  const exact = new Set<string>();
  const wildcard: RegExp[] = [];

  for (const raw of blockedModels) {
    const pattern = raw.trim();
    if (pattern.length === 0) continue;
    if (containsWildcard(pattern)) wildcard.push(globToRegExp(pattern));
    else exact.add(pattern.toLowerCase());
  }

  if (exact.size === 0 && wildcard.length === 0) return null;

  return {
    matches(model: string): boolean {
      if (exact.has(model.toLowerCase())) return true;
      return wildcard.some((pattern) => pattern.test(model));
    },
  };
}

/** Narrow lane grants take precedence over the general permission to name models. */
export function canSelectJevDecisionLane(
  allowCustomModel: boolean,
  allowedLanes?: readonly string[] | null,
): boolean {
  return allowedLanes?.includes(JEV_DECISION_LANE) ?? allowCustomModel;
}

export function isDecisionsModelBlocked(
  model: string,
  patterns: readonly string[] | null | undefined,
): boolean {
  const blocked = createBlockedModelMatcher(patterns);
  if (!blocked) return false;
  if (!/-\d{8}$/.test(model)) {
    // Latest can serve any Jev version. Only literal, disjoint provider namespaces
    // prove before dispatch that a deny pattern cannot match any possible version.
    if (model !== "~typesafe/jev-latest") return true;
    return (patterns ?? []).some((pattern) => {
      const rule = pattern.trim().toLowerCase();
      if (!rule) return false;
      const namespace = /^([a-z0-9_.-]+)\//.exec(rule)?.[1];
      return !namespace || namespace === "typesafe" || namespace === "openrouter";
    });
  }
  const provider = decisionsProvider(model);
  return [model, model.replace(/-\d{8}$/, "")].some((m) =>
    [m, `${provider}/${m}`, m.split("/").at(-1) ?? m].some((id) => blocked.matches(id)),
  );
}

function containsWildcard(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?");
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (const ch of pattern) {
    if (ch === "*") source += ".*";
    else if (ch === "?") source += ".";
    else source += escapeRegExpChar(ch);
  }
  source += "$";
  return new RegExp(source, "iu");
}

function escapeRegExpChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/u.test(ch) ? `\\${ch}` : ch;
}
