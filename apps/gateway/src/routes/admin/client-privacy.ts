import { randomUUID } from "node:crypto";
import {
  type ConfigStore,
  createOutboundPrivacy,
  decryptSecret,
  encryptSecret,
  type OutboundPrivacyMode,
  PrivacyOptionsSchema,
} from "@helm/core";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app.js";

const key = "privacy.messages.v1";
const controls = z.strictObject({
  revision: z.string().uuid().nullable(),
  mode: z.enum(["off", "mask", "block"]),
  images: PrivacyOptionsSchema.shape.images,
  signedHistory: PrivacyOptionsSchema.shape.signedHistory,
  contacts: z.boolean(),
  projects: z.boolean(),
});
const stored = controls.extend({ encryptedTerms: z.string().min(1).optional() });
const termsSchema = PrivacyOptionsSchema.shape.terms;
const edit = controls.extend({ terms: termsSchema.removeDefault().optional() });
const preview = edit.extend({ sample: z.string().min(1).max(8192) });
const path = "/admin/api/settings/client-privacy";

// The ordinary runtime settings have a fail-open recovery policy. Keep this
// policy separate so an invalid blob or a lost key cannot silently disable it.
export async function createClientPrivacy(
  config: ConfigStore,
  minimum: OutboundPrivacyMode,
  encKey: Buffer | null,
) {
  function decode(raw: string | null) {
    const settings = stored.parse(
      raw === null
        ? { revision: null, mode: "off", contacts: false, projects: false }
        : JSON.parse(raw),
    );
    if (settings.encryptedTerms && !encKey)
      throw new Error("Client privacy requires the configured encryption key");
    const terms =
      settings.encryptedTerms && encKey
        ? termsSchema.parse(JSON.parse(decryptSecret(settings.encryptedTerms, encKey)))
        : [];
    return { raw, settings, terms };
  }
  let cache = decode(await config.get(key));
  async function snapshot() {
    const raw = await config.get(key);
    if (cache.raw !== raw) cache = decode(raw);
    return cache;
  }
  const effective = (mode: OutboundPrivacyMode): OutboundPrivacyMode =>
    minimum === "block" || mode === "block" ? "block" : minimum === "mask" ? "mask" : mode;
  function historyOptions(settings: z.infer<typeof stored>) {
    const enabled = settings.mode === "mask" && minimum === "off";
    return {
      images: enabled ? (settings.images ?? "reject") : "reject",
      signedHistory: enabled ? (settings.signedHistory ?? "reject") : "reject",
    } as const;
  }
  async function current() {
    const { settings, terms } = await snapshot();
    return {
      mode: effective(settings.mode),
      ...historyOptions(settings),
      contacts: settings.contacts,
      projects: settings.projects,
      terms,
    };
  }
  async function view() {
    const { settings, terms } = await snapshot();
    return {
      revision: settings.revision,
      mode: settings.mode,
      ...historyOptions(settings),
      contacts: settings.contacts,
      projects: settings.projects,
      minimum,
      encrypted: !!encKey,
      termCount: terms.length,
    };
  }
  async function save(next: z.infer<typeof edit>) {
    // A page may post to another replica. Read only when its revision
    // differs from this replica's cached snapshot. CAS checks the store.
    if (next.revision === null && cache.raw !== null) return 409;
    const { raw, settings, terms } =
      cache.settings.revision === next.revision ? cache : await snapshot();
    if (settings.revision !== next.revision) return 409;
    const words = next.terms ?? terms;
    if (words.length && !encKey) return 400;
    const updated = {
      revision: randomUUID(),
      mode: next.mode,
      ...(next.mode === "mask" && minimum === "off"
        ? {
            images: next.images === "reject" ? undefined : next.images,
            signedHistory: next.signedHistory === "reject" ? undefined : next.signedHistory,
          }
        : {}),
      contacts: next.contacts,
      projects: next.projects,
      encryptedTerms:
        words.length && encKey ? encryptSecret(JSON.stringify(words), encKey) : undefined,
    };
    const json = JSON.stringify(updated);
    if (!config.compareAndSet) return 503;
    if (!(await config.compareAndSet(key, raw, json))) return 409;
    cache = { raw: json, settings: updated, terms: words };
    return 200;
  }
  return { current, save, view };
}

export function registerClientPrivacy(
  app: Hono<AppEnv>,
  policy: Awaited<ReturnType<typeof createClientPrivacy>>,
) {
  app.get(path, async (c) => c.json(await policy.view()));
  app.put(path, async (c) => {
    const parsed = edit.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid privacy policy" }, 400);
    const status = await policy.save(parsed.data);
    if (status !== 200) return c.json({ error: "privacy policy not saved" }, status);
    return c.json(await policy.view());
  });
  app.post(path + "/preview", async (c) => {
    c.header("Cache-Control", "no-store");
    const parsed = preview.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid privacy preview" }, 400);
    const { sample, contacts, projects, terms } = parsed.data;
    try {
      // A fresh scope unrelated to any live user. Return no restored text.
      const privacy = createOutboundPrivacy("mask", {
        contacts,
        projects,
        terms: terms ?? (await policy.current()).terms,
      });
      const masked = privacy.mask(sample);
      return c.json({
        masked,
        count: privacy.count(),
        categories: privacy.categories(),
        roundTrip: privacy.restore(masked) === sample,
      });
    } catch {
      return c.json({ error: "unsupported privacy preview" }, 400);
    }
  });
}
