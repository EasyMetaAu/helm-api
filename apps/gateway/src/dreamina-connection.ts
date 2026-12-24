import {
  type ConfigStore,
  DreaminaError,
  decryptSecret,
  dreaminaCli,
  encryptSecret,
} from "@helm/core";
import { type ProviderConfig, ProviderConfigSchema } from "@helm/shared";
import { z } from "zod";

const STATE = "provider.dreamina.binding.v1";
export const dreaminaModel = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
export const DreaminaSetup = z
  .strictObject({
    accountId: z.string().regex(/^[1-9]\d{0,39}$/),
    projectId: z.uuid().optional(),
    imageModel: dreaminaModel.optional(),
    videoModel: dreaminaModel.optional(),
    maxCredits: z.int().nonnegative().nullable().default(null),
  })
  .refine((v) =>
    v.projectId
      ? v.maxCredits !== null && !!(v.imageModel || v.videoModel)
      : !v.imageModel && !v.videoModel,
  );
const binding = z.object({ revision: z.int(), setup: DreaminaSetup.nullable() });
const account = z.object({
  userId: z.string().regex(/^[1-9]\d{0,39}$/),
  kind: z.literal("personal"),
  team: z.nullish(z.never()),
  displayName: z.string().optional(),
  credits: z.object({ available: z.string() }).optional(),
});
const page = z.object({
  items: z.array(z.object({ projectId: z.uuid(), name: z.string() })),
  nextCursor: z.string().optional(),
  hasMore: z.boolean().optional(),
});
const models = z.object({ items: z.array(z.object({ model: z.string() })) });
const authorizeUrl = z
  .url({ protocol: /^https$/, hostname: /^(?:jimeng\.)?jianying\.com$/ })
  .refine((s) => {
    const u = new URL(s);
    return !u.username && !u.password && !u.port;
  });
const login = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["logged_in", "reused"]) }),
  z.object({
    status: z.literal("authorization_required"),
    challenge: z.object({
      deviceCode: z.string().min(1).max(4096),
      userCode: z.string().min(1).max(128),
      verificationUri: authorizeUrl,
      verificationUriComplete: authorizeUrl.optional(),
    }),
  }),
]);
type Challenge = { url: string; code: string; expiresAt: number };
export class ConnectionError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 409 | 503 = 503,
  ) {
    super(code);
  }
}
export class DreaminaConnection {
  readonly cli: ReturnType<typeof dreaminaCli>;
  private starting?: Promise<{ loggedIn: boolean; challenge?: Challenge }>;
  private challenge?: Challenge;
  private waitFailed = false;
  private mutation = false;
  constructor(
    readonly store: ConfigStore,
    private key: Buffer | undefined,
    readonly fixed?: ProviderConfig,
    cli?: ReturnType<typeof dreaminaCli>,
  ) {
    this.cli = cli ?? dreaminaCli(fixed?.dreamina?.profile ?? "helm");
  }
  private async read() {
    const raw = await this.store.get(STATE);
    if (raw === null) return { raw, revision: 0, setup: null };
    if (!this.key) throw new ConnectionError("encryption_required");
    return { raw, ...binding.parse(JSON.parse(decryptSecret(raw, this.key))) };
  }
  async provider() {
    if (this.fixed) return this.fixed;
    const { setup } = await this.read();
    if (!setup) return;
    // An account has no execution target until a caller selects a canvas and model.
    // Keep static providers and older fixed-canvas records strictly validated.
    if (!setup.projectId)
      return {
        accountOnly: true as const,
        name: "dreamina",
        type: "dreamina",
        media_account_id: setup.accountId,
        dreamina: { profile: "helm", project_id: undefined, max_credits: setup.maxCredits },
        models: [],
      };
    return ProviderConfigSchema.parse({
      name: "dreamina",
      type: "dreamina",
      media_account_id: setup.accountId,
      dreamina: { profile: "helm", project_id: setup.projectId, max_credits: setup.maxCredits },
      models: [
        ...(setup.imageModel
          ? [{ alias: "dreamina/image", provider_model: setup.imageModel }]
          : []),
        ...(setup.videoModel
          ? [{ alias: "dreamina/video", provider_model: setup.videoModel }]
          : []),
      ],
    });
  }
  async current(signal?: AbortSignal) {
    try {
      return account.parse(await this.cli(["space", "current"], signal));
    } catch {
      throw new DreaminaError("provider_unavailable", "not_sent");
    }
  }
  async verify(p: Pick<ProviderConfig, "media_account_id">, signal?: AbortSignal) {
    if ((await this.current(signal)).userId !== p.media_account_id)
      throw new DreaminaError("provider_unavailable", "not_sent");
  }
  private async loggedIn() {
    return z.object({ loggedIn: z.boolean() }).parse(await this.cli(["auth", "status"])).loggedIn;
  }
  async status() {
    const provider = await this.provider();
    const loggedIn = !this.challenge && (await this.loggedIn());
    // A failed space check cannot authorize a new binding. Keep the old binding
    // visible so the administrator can still disconnect it.
    let owner: z.infer<typeof account> | undefined;
    if (loggedIn) {
      try {
        owner = await this.current();
      } catch (e) {
        if (!provider || !(e instanceof DreaminaError)) throw e;
      }
    }
    const matches = !!owner && !!provider && owner.userId === provider.media_account_id;
    return {
      enabled: true,
      configured: !!(this.fixed || this.key),
      fixed: !!this.fixed,
      loggedIn,
      account:
        owner && !this.fixed
          ? {
              accountId: owner.userId,
              displayName: owner.displayName,
              credits: owner.credits?.available,
            }
          : undefined,
      bound: !!provider,
      matches,
      ...(provider
        ? {
            setup: {
              projectId: provider.dreamina?.project_id,
              maxCredits: provider.dreamina?.max_credits,
              imageModel: provider.models.find((m) => m.alias === "dreamina/image")?.provider_model,
              videoModel: provider.models.find((m) => m.alias === "dreamina/video")?.provider_model,
            },
          }
        : {}),
      challenge: this.challenge,
      waitFailed: this.waitFailed,
    };
  }
  start() {
    if (!this.key && !this.fixed) throw new ConnectionError("encryption_required");
    if (this.mutation) throw new ConnectionError("busy", 409);
    if (this.challenge) return Promise.resolve({ loggedIn: false, challenge: this.challenge });
    this.starting ??= this.login().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }
  private async login() {
    this.waitFailed = false;
    if (await this.loggedIn()) return { loggedIn: true };
    const result = login.parse(await this.cli(["auth", "login", "--no-browser"]));
    if (result.status !== "authorization_required") return { loggedIn: true };
    const c = result.challenge;
    const challenge = {
      url: c.verificationUriComplete ?? c.verificationUri,
      code: c.userCode,
      expiresAt: Date.now() + 300000,
    };
    this.challenge = challenge;
    // Only the CLI receives the device secret. Continue the exchange even if the admin navigates away.
    void this.cli(
      ["auth", "wait", "--device-code", c.deviceCode, "--timeout", "5m"],
      undefined,
      305000,
    )
      .then((v) => {
        this.waitFailed = !z.object({ status: z.literal("logged_in") }).safeParse(v).success;
      })
      .catch(() => {
        this.waitFailed = true;
      })
      .finally(() => {
        this.challenge = undefined;
      });
    return { loggedIn: false, challenge };
  }
  private async canvases(signal?: AbortSignal, find?: string) {
    const canvases: z.infer<typeof page>["items"] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const p = page.parse(
        await this.cli(
          ["canvas", "ls", "--limit", "50", ...(cursor ? ["--cursor", cursor] : [])],
          signal,
        ),
      );
      canvases.push(...p.items);
      if (find && p.items.some((c) => c.projectId === find)) break;
      if (!p.hasMore || !p.nextCursor || p.nextCursor === cursor) break;
      cursor = p.nextCursor;
    }
    return canvases;
  }
  async requireProject(id: string, signal?: AbortSignal) {
    if (!(await this.canvases(signal, id)).some((c) => c.projectId === id))
      throw new ConnectionError("wrong_project", 403);
  }
  async models(kind: "image" | "video", signal?: AbortSignal) {
    return models
      .parse(await this.cli(["model", "ls", "--type", kind], signal))
      .items.map((i) => i.model)
      .filter((s) => dreaminaModel.safeParse(s).success);
  }
  async choices(signal?: AbortSignal) {
    const owner = await this.current(signal);
    const [canvases, images, videos] = await Promise.all([
      this.canvases(signal),
      this.models("image", signal),
      this.models("video", signal),
    ]);
    return {
      accountId: owner.userId,
      displayName: owner.displayName,
      credits: owner.credits?.available,
      canvases,
      images,
      videos,
    };
  }
  async save(setup: z.infer<typeof DreaminaSetup> | null, signal?: AbortSignal) {
    if (this.fixed) throw new ConnectionError("configured_in_yaml", 409);
    if (!this.key || !this.store.compareAndSet) throw new ConnectionError("encryption_required");
    if (this.starting || this.challenge || this.mutation) throw new ConnectionError("busy", 409);
    this.mutation = true;
    try {
      const previous = await this.read();
      if (setup && !setup.projectId) {
        if (
          previous.setup &&
          (previous.setup.projectId ||
            previous.setup.accountId !== setup.accountId ||
            (previous.setup.maxCredits !== null && setup.maxCredits === null))
        )
          throw new ConnectionError("disconnect_first", 409);
        if (!(await this.loggedIn()) || (await this.current(signal)).userId !== setup.accountId)
          throw new ConnectionError("selection_changed", 409);
      } else if (setup) {
        const choice = await this.choices(signal);
        if (
          choice.accountId !== setup.accountId ||
          !choice.canvases.some((c) => c.projectId === setup.projectId) ||
          (setup.imageModel && !choice.images.includes(setup.imageModel)) ||
          (setup.videoModel && !choice.videos.includes(setup.videoModel)) ||
          (await this.current(signal)).userId !== setup.accountId
        )
          throw new ConnectionError("selection_changed", 409);
      }
      const next = encryptSecret(
        JSON.stringify({ setup, revision: previous.revision + 1 }),
        this.key,
      );
      if (!(await this.store.compareAndSet(STATE, previous.raw, next)))
        throw new ConnectionError("binding_changed", 409);
      return { bound: !!setup };
    } finally {
      this.mutation = false;
    }
  }
  async refresh() {
    if (this.challenge || this.starting || this.mutation) throw new ConnectionError("busy", 409);
    this.mutation = true;
    try {
      const p = await this.provider();
      if (!p) throw new ConnectionError("binding_required", 409);
      await this.cli(["auth", "refresh"]);
      await this.verify(p);
      return { loggedIn: true };
    } finally {
      this.mutation = false;
    }
  }
  async logout() {
    if (this.fixed || this.challenge || this.starting || this.mutation)
      throw new ConnectionError("busy", 409);
    this.mutation = true;
    try {
      if (await this.provider()) throw new ConnectionError("disconnect_first", 409);
      await this.cli(["auth", "logout"]);
      if (await this.loggedIn()) throw new ConnectionError("logout_failed");
      return { loggedIn: false };
    } finally {
      this.mutation = false;
    }
  }
}
