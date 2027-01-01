import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { directoryContext, homes, reserved } from "./directories.js";

const historyChoice = z.enum(["reject", "omit", "original"]).optional();
export const PrivacyOptionsSchema = z.strictObject({
  images: historyChoice,
  signedHistory: historyChoice,
  scope: z.string().min(1).optional(),
  contacts: z.boolean().default(false),
  projects: z.boolean().default(false),
  terms: z
    .array(
      z
        .string()
        .min(3)
        .max(96)
        .regex(/^[\p{L}\p{M}\p{N}._@+ -]+$/u),
    )
    .max(32)
    .default([]),
});
export type PrivacyOptions = z.input<typeof PrivacyOptionsSchema>;

const secrets =
  /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g;
const labels =
  /(\b(?:hostname|username|logname|password|passwd|api[_-]?key|access[_-]?token)["']?[ \t]*[:=][ \t]*["']?)([^\s"'\\,;<>}{]{1,256})/gi;
// Only explicit environment fields. Do not alter dates, inline calendar
// requests or commands such as "TZ=Asia/Tokyo date".
const zoneLine =
  /^([ \t]*(?:-[ \t]+)?(?:(?:local[ \t]+)?time[ _-]?zone[ \t]*[:=]|TZ=)[ \t]*)(UTC|[a-z_+-]+(?:\/[a-z0-9_+-]+)+)(?=[ \t]*$)/gim;
const zoneTag = /(<timezone>[ \t]*)(UTC|[a-z_+-]+(?:\/[a-z0-9_+-]+)+)(?=[ \t]*<\/timezone>)/gi;
type Category = "username" | "hostname" | "secret" | "timezone" | "project" | "contact" | "custom";
const userLine = /(^[ \t]*user:[ \t]*)([\p{L}\p{M}\p{N}._-]+)(?=[ \t]*$)/gimu;
const login =
  /(^|[\s[(])([a-z_][a-z0-9_.-]{0,63})@([a-z0-9._-]{1,253})(?=:[~/]|[ \t]+[~/]|[$%#>]|\s*$)/gim;
const ssh = /(\b(?:ssh|scp|sftp|rsync)\s+)([a-z_][a-z0-9_.-]{0,63})@([a-z0-9._-]{1,253})/gi;
const contact =
  /[\p{L}\p{N}_.+-]{1,64}@[\p{L}\p{N}.-]{1,180}\.[a-z]{2,20}\b|(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)|\+\d{8,15}\b|\+\d{1,3}(?:[ -]\d{2,4}){2,4}\b/giu;
const alias = /zqhp[a-f0-9]{24}q/g;
const remote = /(?:https?:|\/\/|!\[[^\]\n]*\]\(|\bsrc\s*=)/i;
// Carry only URL status and an unfinished scheme across event boundaries.
export function linkContext(previous: string, chunk: string): string {
  const joined = previous + chunk;
  // Quoted relative image sources can also cause requests. Remember the
  // attribute through an opening quote, even when SSE splits it at "=".
  if (/\b(?:src|srcset)\s*=\s*["']?[^\s"']*$/i.test(joined)) return "src=";
  if (/\b(?:src|srcset)\s*$/i.test(joined)) return "src";
  const last = joined.split(/[\s"']+/).at(-1) ?? "";
  const word = last.replace(/^file:\/\/\//i, "/");
  if (remote.test(word) && !/^file:\/{1,2}$/i.test(last)) return "https://";
  return word.slice(-12);
}
export const aliasStart = "zqhp";
export const aliasLength = 29;

const privacyFailure = {
  unsupported: "Outbound privacy cannot safely process this request or stream.",
  destination:
    "Outbound privacy can return retained history only to the original Claude API through a native request.",
  image:
    "Outbound privacy cannot process this image. Check image blocks in the current message and earlier tool results.",
  signed_history:
    "Outbound privacy cannot change protected thinking in this history without invalidating its signature.",
  protected_field:
    "Outbound privacy cannot mask an identifier, object key or tool schema without changing its meaning.",
  opaque:
    "Outbound privacy cannot inspect this document or opaque continuation. Use self-contained messages.",
  blocked: "Outbound privacy blocked a sensitive value under the current policy.",
  request_size: "Outbound privacy on this endpoint supports request bodies up to 1 MiB.",
  response:
    "Outbound privacy could not safely restore the upstream response. Do not automatically repeat tool actions.",
};

export class OutboundPrivacyError extends Error {
  constructor(readonly reason: keyof typeof privacyFailure = "unsupported") {
    super(privacyFailure[reason]);
  }
}

function aliasFor(key: string | Buffer, value: string) {
  return aliasStart + createHmac("sha256", key).update(value).digest("hex").slice(0, 24) + "q";
}

// Only aliases are stable across turns. No other request can resolve an alias
// unless its own input supplied the original, even on a shared gateway.
export function environmentMask(options: PrivacyOptions, block: boolean) {
  const { scope, contacts, projects: hideProjects, terms } = PrivacyOptionsSchema.parse(options);
  const key = scope ?? randomBytes(32);
  const values = new Map<string, string>();
  const tokens = new Map<string, string>();
  const environment = new Map<string, string>();
  const primaryTokens = new Set<string>();
  let directories: ReturnType<typeof directoryContext> | undefined;
  function prepareDirectories(body: unknown) {
    // Freeze the original client hints before any memory injection or retry.
    directories ??= directoryContext(body, hideProjects);
    return directories;
  }
  const deviceValues = new Map<string, string>();
  const issued = (token: string) => values.has(token) || deviceValues.has(token);
  const custom = terms.length
    ? new RegExp(
        [...terms]
          .sort((a, b) => b.length - a.length)
          .map((t) => t.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
          .join("|"),
        "gu",
      )
    : null;
  const counts: Partial<Record<Category, number>> = {};
  const put = (s: string, category: Category) => {
    if (issued(s)) return s;
    if (s.match(alias)?.some(issued)) throw new OutboundPrivacyError();
    if (block) throw new OutboundPrivacyError("blocked");
    // A password or custom term can also occur as a username. Do not give
    // these occurrences the same alias or promote secrets to device scope.
    const stable =
      category === "username" ||
      category === "hostname" ||
      category === "timezone" ||
      category === "project";
    const primary = category === "username" && directories?.primary === s;
    const input = primary ? "\0home\0" + s : stable ? "\0env\0" + s : s;
    const known = tokens.get(input);
    if (known) return known;
    if (values.size >= 1024 || /[\p{Cc}"\\]/u.test(s)) throw new OutboundPrivacyError();
    const token = aliasFor(key, input);
    if (issued(token)) throw new OutboundPrivacyError();
    values.set(token, s);
    tokens.set(input, token);
    if (stable) environment.set(token, s);
    if (primary) primaryTokens.add(token);
    counts[category] = (counts[category] ?? 0) + 1;
    return token;
  };
  // Bind only aliases issued for this request, after OAuth account selection.
  // Each attempt starts from the same ingress copy, including A -> B -> A retries.
  function forDevice(serverKey: Buffer, ownerId: string, deviceId: string) {
    const deviceKey = createHmac("sha256", serverKey)
      .update(JSON.stringify(["privacy.device.v1", ownerId, deviceId]))
      .digest();
    const translated = new Map<string, string>();
    return (text: string) =>
      text.replace(alias, (token) => {
        const value = environment.get(token) ?? deviceValues.get(token);
        if (value === undefined) return token;
        const known = translated.get(token);
        if (known) return known;
        const primary = primaryTokens.has(token);
        const bound = aliasFor(deviceKey, primary ? "\0primary-home.v1" : value);
        if (values.has(bound) || (deviceValues.has(bound) && deviceValues.get(bound) !== value))
          throw new OutboundPrivacyError();
        deviceValues.set(bound, value);
        if (primary) primaryTokens.add(bound);
        translated.set(token, bound);
        return bound;
      });
  }
  const loginPair = (_: string, start: string, user: string, host: string) =>
    start + put(user, "username") + "@" + put(host, "hostname");
  function mask(text: string) {
    let out = (
      directories?.maskProjects(text, (name) => {
        // On later passes a known alias can be followed by ordinary prose.
        const first = name.split(" ", 1)[0];
        return first && issued(first) ? name : put(name, "project");
      }) ?? text
    )
      .replace(zoneLine, (_, label: string, v: string) => label + put(v, "timezone"))
      .replace(zoneTag, (_, label: string, v: string) => label + put(v, "timezone"))
      .replace(
        labels,
        (_, label: string, v: string) =>
          label +
          put(
            v,
            /hostname/i.test(label)
              ? "hostname"
              : /username|logname/i.test(label)
                ? "username"
                : "secret",
          ),
      )
      .replace(userLine, (_, label: string, v: string) => label + put(v, "username"))
      .replace(
        homes,
        (_, start: string, root: string, name: string) =>
          start + root + (reserved.test(name) ? name : put(name, "username")),
      );
    out = out.replace(ssh, loginPair).replace(secrets, (value) => put(value, "secret"));
    // Do not mistake a numeric run in a generated alias for a phone number,
    // or a substring for a custom term. Never mask an alias a second time.
    const protect = (pattern: RegExp, category: Category) =>
      out
        .split(/(zqhp[0-9a-f]{24}q)/g)
        .map((s) => (issued(s) ? s : s.replace(pattern, (value) => put(value, category))))
        .join("");
    // A standalone email also matches the shell login pattern. Apply the
    // contact policy first, after explicit SSH commands have been recognized.
    if (contacts) out = protect(contact, "contact");
    out = out.replace(login, loginPair);
    if (custom) out = protect(custom, "custom");
    return out;
  }
  function restore(text: string, previous = "") {
    // Remote links may be fetched automatically. Never put original values
    // into those destinations, including Markdown split between SSE events.
    let cursor = 0;
    return text.replace(alias, (token: string, offset: number) => {
      previous = linkContext(previous, text.slice(cursor, offset));
      cursor = offset + token.length;
      const protect = remote.test(previous);
      previous = protect ? "https://" : "alias";
      return protect ? token : (values.get(token) ?? deviceValues.get(token) ?? token);
    });
  }
  // Signed history can contain aliases from a previous turn before
  // any plaintext has been supplied. Never add these to the restore map.
  function cleanSignedText(text: string) {
    return text.split(alias).every((part) => mask(part) === part);
  }
  return {
    mask,
    prepareDirectories,
    restore,
    values,
    put,
    forDevice,
    cleanSignedText,
    categories: () => ({ ...counts }),
  };
}
