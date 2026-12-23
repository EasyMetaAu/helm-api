import {
  type ConfigStore,
  decryptSecret,
  encryptSecret,
  isRetiredOpenAICodexModel,
  isRetiredOpusModel,
  type OAuthSelectionStrategy,
  OPENAI_CODEX_IMAGE_MODEL,
  type ProxyConfig,
  parseXaiOAuthModels,
  UpstreamError,
  validateProxyConfig,
  type XaiOAuthModel,
} from "@helm/core";
import { IanaTimezoneSchema } from "@helm/shared";

// Per-account OAuth subscription SETTINGS (issue #38 follow-up). These are
// OPERATOR choices that live ALONGSIDE the stored credential but must NOT ride in
// the OAuthTokenStore `meta` column — a token refresh overwrites that JSON, so
// any settings parked there would be silently wiped. They are instead persisted
// as a single ENCRYPTED blob in the ConfigStore (config_kv) under one key, keyed
// internally by `${providerId}\u0000${account}`.
//
// SECURITY (principle 7): the blob can hold a proxy password, so it is AES-256-GCM
// ciphertext (token-cipher), never plaintext — same enc key as the tokens.
// Egress settings are a security boundary: unreadable settings never authorize direct traffic.

export class OAuthEgressError extends UpstreamError {
  override readonly httpStatus = 503;
  constructor(message: string) {
    super("upstream_error", message);
    this.name = "OAuthEgressError";
  }
}

const SETTINGS_KEY = "oauth.account_settings";
const GLOBAL_SETTINGS_KEY = "oauth.global_settings";
const SELECTION_STRATEGIES = new Set<OAuthSelectionStrategy>([
  "balanced",
  "manual_priority",
  "low_risk",
  "use_expiring",
  "fastest",
]);
// NUL composite separator: it cannot appear in a provider id or account label,
// so `${providerId}\u0000${account}` is an unambiguous, collision-free map key
// (a printable separator could collide with a label that contains it).
const SEP = "\u0000";
const mutationQueues = new WeakMap<ConfigStore, Promise<void>>();

// Settings for one connected account. All fields optional — an absent field means
// "inherit the default" (enabledModels unset = ALL discovered models exposed;
// priority unset = the scheduler default; schedulable unset = true; proxy unset =
// direct connection). Later stages (proxy / priority pool) read the same blob.
export interface AccountSettings {
  // IANA timezone override; absent means resolve the pinned outbound IP.
  timezone?: string;
  // Codex defaults to auto so newly entitled models appear without an operator
  // edit. Manual preserves an explicit enabledModels allowlist. Legacy rows with
  // an enabledModels list remain manual so an upgrade cannot widen operator access.
  modelsMode?: "auto" | "manual";
  // Explicit model ids the operator exposes in manual mode; ids may be custom and
  // absent from discovery. Unset in auto mode = expose the discovered catalog.
  enabledModels?: string[];
  // Last non-empty remote catalog successfully discovered for this account.
  // Auto mode uses it after a restart or transient discovery failure; live cache
  // data still wins. Stored inside the existing encrypted settings blob.
  discoveredModels?: string[];
  // xAI only: first-party structured catalog required to preserve the distinct
  // catalog id / inference model mapping and per-model request defaults across
  // transient discovery failures. Revalidated on every read.
  xaiDiscoveredModels?: XaiOAuthModel[];
  // Lower numbers indicate higher priority. Scheduler default 50.
  priority?: number;
  // When false the account is skipped by the scheduler (kept connected, parked).
  schedulable?: boolean;
  // Durable credential failure detected from a refresh 400/401/403 or upstream auth
  // rejection. While set, the account is treated as unhealthy and not routable until a
  // successful reconnect clears it.
  credentialFailedAt?: number;
  credentialFailureReason?: string;
  // True when Helm, not the operator, flipped schedulable:false because the credential
  // failed. A successful reconnect may safely restore default schedulability only for
  // these auto-disabled accounts; manually parked accounts stay parked.
  autoDisabledForCredentialFailure?: boolean;
  // Codex only: when true, auto-consume one rate-limit reset credit the moment the
  // weekly window saturates (≥100%). Unset/false = never auto-reset (manual only).
  autoReset?: boolean;
  // When true, keep routing to this account even while it is usage-limited (rate-limited
  // / weekly window saturated), so its remaining credits are spent instead of the account
  // being parked until reset. Unset/false = park normally on the usage limit.
  allowSpendRemainingCredits?: boolean;
  // Per-account Fast mode. Anthropic accounts force `speed:"fast"`; Codex accounts
  // force Responses `service_tier:"priority"` on every request served by this account.
  fastMode?: boolean;
  // Optional upstream proxy for this account's provider traffic.
  proxy?: {
    type: "http" | "https" | "socks5";
    host: string;
    port: number;
    username?: string;
    password?: string;
  };
}

// The whole map: internal composite key -> settings. Exported for the callers that
// thread it (server synthesis, admin seam).
export type AccountSettingsMap = Record<string, AccountSettings>;

export type AccountModelsMode = "auto" | "manual";

export function resolveAccountModelsMode(
  _providerId: string,
  settings: Pick<AccountSettings, "modelsMode" | "enabledModels">,
): AccountModelsMode {
  if (settings.modelsMode === "auto" || settings.modelsMode === "manual") {
    return settings.modelsMode;
  }
  return settings.enabledModels === undefined ? "auto" : "manual";
}

export function selectAccountModels(
  providerId: string,
  settings: Pick<AccountSettings, "modelsMode" | "enabledModels">,
  automaticModels: readonly string[],
): string[] {
  const manual = resolveAccountModelsMode(providerId, settings) === "manual";
  const models = manual ? (settings.enabledModels ?? []) : automaticModels;
  if (providerId === "anthropic") return models.filter((id) => !isRetiredOpusModel(id));
  if (providerId !== "openai-codex") return [...models];
  const enabled = models.filter((id) => !isRetiredOpenAICodexModel(id));
  // The standalone Images endpoint is independent of the text /models catalog.
  // Keep manual allowlists and failed/empty discovery closed.
  if (!manual && enabled.length && !enabled.includes(OPENAI_CODEX_IMAGE_MODEL))
    enabled.push(OPENAI_CODEX_IMAGE_MODEL);
  return enabled;
}

export interface GlobalOAuthSettings {
  selectionStrategy?: OAuthSelectionStrategy;
}

function composite(providerId: string, account: string): string {
  return `${providerId}${SEP}${account}`;
}

// Account operations serialize credential commits with proxy edits. Never hold this
// lock across an upstream request, or acquire it from the settings-write queue.
const accountOperations = new WeakMap<ConfigStore, Map<string, Promise<void>>>();
export function withAccountMutation<T>(
  config: ConfigStore,
  providerId: string,
  account: string,
  work: () => Promise<T>,
): Promise<T> {
  let queues = accountOperations.get(config);
  if (!queues) {
    queues = new Map();
    accountOperations.set(config, queues);
  }
  const key = composite(providerId, account);
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

type EgressState = {
  unavailable: boolean;
  proxies: Map<string, string>;
  generations: Map<string, number>;
};
const egressStates = new WeakMap<ConfigStore, EgressState>();
function egressState(config: ConfigStore): EgressState {
  let state = egressStates.get(config);
  if (!state) {
    state = { unavailable: false, proxies: new Map(), generations: new Map() };
    egressStates.set(config, state);
  }
  return state;
}
function proxyIdentity(proxy?: ProxyConfig): string {
  return JSON.stringify(
    proxy
      ? [proxy.type, proxy.host, proxy.port, proxy.username ?? null, proxy.password ?? null]
      : null,
  );
}
function observeEgress(config: ConfigStore, map: AccountSettingsMap): void {
  const state = egressState(config);
  const keys = new Set([...state.proxies.keys(), ...Object.keys(map)]);
  for (const key of keys) {
    const next = proxyIdentity(map[key]?.proxy);
    const previous = state.proxies.get(key) ?? proxyIdentity();
    if (next !== previous) state.generations.set(key, (state.generations.get(key) ?? 0) + 1);
    state.proxies.set(key, next);
  }
  state.unavailable = false;
}
export function invalidateAccountEgress(
  config: ConfigStore,
  providerId: string,
  account: string,
): void {
  const state = egressState(config);
  const key = composite(providerId, account);
  state.generations.set(key, (state.generations.get(key) ?? 0) + 1);
}
export function accountEgressGeneration(
  config: ConfigStore,
  providerId: string,
  account: string,
): number {
  return egressState(config).generations.get(composite(providerId, account)) ?? 0;
}
export function captureAccountEgress(
  config: ConfigStore,
  providerId: string,
  account: string,
  proxy?: ProxyConfig,
): () => void {
  const state = egressState(config);
  const key = composite(providerId, account);
  const generation = state.generations.get(key) ?? 0;
  const expected = proxyIdentity(proxy);
  const guard = () => {
    if (
      state.unavailable ||
      (state.generations.get(key) ?? 0) !== generation ||
      (state.proxies.get(key) ?? proxyIdentity()) !== expected
    ) {
      throw new OAuthEgressError(
        "OAuth account egress settings are unavailable or changed; retry after applying the current settings",
      );
    }
  };
  guard();
  return guard;
}
export function guardAccountFetch(fetchImpl: typeof fetch, guard: () => void): typeof fetch {
  return async (input, init) => {
    guard();
    // Once dispatched, consume the result: refresh grants can rotate a single-use
    // token upstream. The next request and authorization commit check again.
    return fetchImpl(input, init);
  };
}

function serializeSettingsMutation<T>(config: ConfigStore, work: () => Promise<T>): Promise<T> {
  const previous = mutationQueues.get(config) ?? Promise.resolve();
  const run = previous.then(work, work);
  mutationQueues.set(
    config,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function parseAccountSettings(blob: string, encKey: Buffer): AccountSettingsMap {
  const parsed: unknown = JSON.parse(decryptSecret(blob, encKey));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid OAuth account settings");
  }
  const settings = parsed as Record<string, unknown>;
  const normalized: AccountSettingsMap = {};
  for (const [key, raw] of Object.entries(settings)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("invalid OAuth account settings entry");
    const account = { ...(raw as AccountSettings) };
    if (account.proxy !== undefined) {
      if (!account.proxy || typeof account.proxy !== "object")
        throw new Error("invalid OAuth proxy settings");
      validateProxyConfig(account.proxy);
      if (
        (account.proxy.username !== undefined && typeof account.proxy.username !== "string") ||
        (account.proxy.password !== undefined && typeof account.proxy.password !== "string")
      )
        throw new Error("invalid OAuth proxy credentials");
    }
    if ("xaiDiscoveredModels" in account) {
      const models = parseXaiOAuthModels(account.xaiDiscoveredModels);
      if (models === null) delete account.xaiDiscoveredModels;
      else account.xaiDiscoveredModels = models;
    }
    normalized[key] = account;
  }
  return normalized;
}

export async function loadAccountSettingsForMutation(
  config: ConfigStore,
  encKey: Buffer,
): Promise<AccountSettingsMap> {
  try {
    const blob = await config.get(SETTINGS_KEY);
    const map = blob === null ? {} : parseAccountSettings(blob, encKey);
    observeEgress(config, map);
    return map;
  } catch {
    egressState(config).unavailable = true;
    throw new OAuthEgressError("OAuth account settings cannot be read safely");
  }
}

// Serialize reads with writes so a delayed read cannot restore an older egress snapshot.
export function loadAccountSettings(
  config: ConfigStore,
  encKey: Buffer,
): Promise<AccountSettingsMap> {
  return serializeSettingsMutation(config, () => loadAccountSettingsForMutation(config, encKey));
}

// Encrypt + persist the whole map.
export async function saveAccountSettings(
  config: ConfigStore,
  encKey: Buffer,
  map: AccountSettingsMap,
): Promise<void> {
  await config.set(SETTINGS_KEY, encryptSecret(JSON.stringify(map), encKey));
  observeEgress(config, map);
}

function normalizeSelectionStrategy(
  selectionStrategy: unknown,
): OAuthSelectionStrategy | undefined {
  return SELECTION_STRATEGIES.has(selectionStrategy as OAuthSelectionStrategy)
    ? (selectionStrategy as OAuthSelectionStrategy)
    : undefined;
}

export async function loadGlobalOAuthSettings(
  config: ConfigStore,
  encKey: Buffer,
): Promise<GlobalOAuthSettings> {
  try {
    const blob = await config.get(GLOBAL_SETTINGS_KEY);
    if (!blob) return {};
    const json = decryptSecret(blob, encKey);
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const raw = parsed as GlobalOAuthSettings;
    return { selectionStrategy: normalizeSelectionStrategy(raw.selectionStrategy) };
  } catch {
    return {};
  }
}

export async function saveGlobalOAuthSettings(
  config: ConfigStore,
  encKey: Buffer,
  settings: GlobalOAuthSettings,
): Promise<void> {
  await config.set(GLOBAL_SETTINGS_KEY, encryptSecret(JSON.stringify(settings), encKey));
}

// Read one account's settings out of an already-loaded map (never throws).
export function getAccountSettings(
  map: AccountSettingsMap,
  providerId: string,
  account: string,
): AccountSettings {
  return map[composite(providerId, account)] ?? {};
}

// Merge a partial patch into one account's settings and PERSIST the whole map.
// Load → merge → save, so concurrent unrelated accounts are preserved. `patch`
// keys overwrite at the top level (e.g. setting `enabledModels` replaces the list,
// leaving `priority`/`proxy` untouched).
export async function setAccountSettings(
  config: ConfigStore,
  encKey: Buffer,
  providerId: string,
  account: string,
  patch: AccountSettings,
): Promise<void> {
  if (patch.timezone !== undefined) IanaTimezoneSchema.parse(patch.timezone);
  await serializeSettingsMutation(config, async () => {
    const map = await loadAccountSettingsForMutation(config, encKey);
    const key = composite(providerId, account);
    map[key] = { ...map[key], ...patch };
    await saveAccountSettings(config, encKey, map);
  });
}

// Persist one account's non-empty, last-known-good remote catalog. Empty/error
// discovery must never erase a prior snapshot. Avoid rewriting the encrypted blob
// when the normalized catalog is unchanged (refresh runs can be frequent).
export async function saveAccountDiscoveredModels(
  config: ConfigStore,
  encKey: Buffer,
  providerId: string,
  account: string,
  models: readonly string[],
): Promise<boolean> {
  const normalized = [...new Set(models.map((model) => model.trim()).filter(Boolean))];
  if (normalized.length === 0) return true;
  try {
    await serializeSettingsMutation(config, async () => {
      const map = await loadAccountSettingsForMutation(config, encKey);
      const key = composite(providerId, account);
      const current = map[key] ?? {};
      if (
        current.discoveredModels?.length === normalized.length &&
        current.discoveredModels.every((model, index) => model === normalized[index])
      ) {
        return;
      }
      map[key] = { ...current, discoveredModels: normalized };
      await saveAccountSettings(config, encKey, map);
    });
    return true;
  } catch {
    return false;
  }
}

// Persist the authoritative first-party xAI catalog, including a successful
// empty result. The string ids remain in sync for the existing Manage dialog,
// while routing consumes only the structured snapshot so id -> wire-model and
// request-default metadata cannot be guessed after a restart.
export async function saveAccountXaiDiscoveredModels(
  config: ConfigStore,
  encKey: Buffer,
  account: string,
  models: readonly XaiOAuthModel[],
): Promise<boolean> {
  const normalized = parseXaiOAuthModels(models) ?? [];
  try {
    await serializeSettingsMutation(config, async () => {
      const map = await loadAccountSettingsForMutation(config, encKey);
      const key = composite("xai", account);
      const current = map[key] ?? {};
      const next: AccountSettings = { ...current, xaiDiscoveredModels: normalized };
      if (normalized.length > 0) {
        next.discoveredModels = normalized.map((model) => model.id);
      } else {
        delete next.discoveredModels;
      }
      if (JSON.stringify(current) === JSON.stringify(next)) return;
      map[key] = next;
      await saveAccountSettings(config, encKey, map);
    });
    return true;
  } catch {
    return false;
  }
}

// Credential replacement must remove the old identity's durable catalog BEFORE
// the token row changes. Unlike background snapshot writes, a failed clear is a
// hard stop for reconnect; callers use the boolean to keep the old credential.
export async function clearAccountDiscoveredModels(
  config: ConfigStore,
  encKey: Buffer,
  providerId: string,
  account: string,
): Promise<boolean> {
  try {
    await serializeSettingsMutation(config, async () => {
      const map = await loadAccountSettingsForMutation(config, encKey);
      const key = composite(providerId, account);
      const current = map[key];
      if (
        !current ||
        (current.discoveredModels === undefined && current.xaiDiscoveredModels === undefined)
      ) {
        return;
      }
      const next = { ...current };
      delete next.discoveredModels;
      delete next.xaiDiscoveredModels;
      map[key] = next;
      await saveAccountSettings(config, encKey, map);
    });
    return true;
  } catch {
    return false;
  }
}

export async function markAccountCredentialFailure(
  config: ConfigStore,
  encKey: Buffer,
  providerId: string,
  account: string,
  failure: { at: number; reason: string },
): Promise<void> {
  await serializeSettingsMutation(config, async () => {
    const map = await loadAccountSettingsForMutation(config, encKey);
    const key = composite(providerId, account);
    const current = map[key] ?? {};
    const wasOperatorParked =
      current.schedulable === false && current.autoDisabledForCredentialFailure !== true;
    map[key] = {
      ...current,
      schedulable: false,
      credentialFailedAt: failure.at,
      credentialFailureReason: failure.reason.slice(0, 240),
      autoDisabledForCredentialFailure: !wasOperatorParked,
    };
    await saveAccountSettings(config, encKey, map);
  });
}

export async function clearAccountCredentialFailure(
  config: ConfigStore,
  encKey: Buffer,
  providerId: string,
  account: string,
): Promise<void> {
  await serializeSettingsMutation(config, async () => {
    const map = await loadAccountSettingsForMutation(config, encKey);
    const key = composite(providerId, account);
    const current = map[key];
    if (!current) return;
    const next: AccountSettings = { ...current };
    const shouldRestoreDefaultSchedulable =
      next.autoDisabledForCredentialFailure === true && next.schedulable === false;
    delete next.credentialFailedAt;
    delete next.credentialFailureReason;
    delete next.autoDisabledForCredentialFailure;
    if (shouldRestoreDefaultSchedulable) delete next.schedulable;
    map[key] = next;
    await saveAccountSettings(config, encKey, map);
  });
}

export async function setGlobalOAuthSettings(
  config: ConfigStore,
  encKey: Buffer,
  patch: GlobalOAuthSettings,
): Promise<void> {
  await serializeSettingsMutation(config, async () => {
    const current = await loadGlobalOAuthSettings(config, encKey);
    await saveGlobalOAuthSettings(config, encKey, {
      ...current,
      ...patch,
      selectionStrategy: normalizeSelectionStrategy(patch.selectionStrategy),
    });
  });
}

// Delete one account's settings from the encrypted settings map. Used by OAuth
// logout so proxy passwords and per-account curation do not survive a disconnect.
export async function clearAccountSettings(
  config: ConfigStore,
  encKey: Buffer,
  providerId: string,
  account: string,
): Promise<void> {
  await serializeSettingsMutation(config, async () => {
    const map = await loadAccountSettingsForMutation(config, encKey);
    delete map[composite(providerId, account)];
    await saveAccountSettings(config, encKey, map);
  });
}
