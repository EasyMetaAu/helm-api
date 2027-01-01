import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";

export const PrivacyOptionsSchema = z.strictObject({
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
const homes =
  /(^|[^\p{L}\p{N}_./\\~-])((?:file:\/\/)?(?:\/mnt\/[a-z])?\/(?:Users|home)\/|[A-Za-z]:(?:\\{1,4}|\/)Users(?:\\{1,4}|\/))([\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_.@+-]{0,127}(?: [\p{L}\p{M}\p{N}_.@+-]{1,128}){0,5}(?=[/\\]|["\x27]|$)|[\p{L}\p{M}\p{N}_.@+-]{1,128})/gu;
const projects =
  /([/\\](?:Projects|Workspace|workspace|repos|src)[/\\])([\p{L}\p{M}\p{N}_.+-]{1,128})/gu;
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
const reserved = /^(?:shared|public|default|all users|\.\.?)$/i;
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

export class OutboundPrivacyError extends Error {
  constructor() {
    super(
      "Outbound privacy cannot safely process this request or stream; nothing further was forwarded.",
    );
  }
}

// Only aliases are stable across turns. No other request can resolve an alias
// unless its own input supplied the original, even on a shared gateway.
export function environmentMask(options: PrivacyOptions, block: boolean) {
  const { scope, contacts, projects: hideProjects, terms } = PrivacyOptionsSchema.parse(options);
  const key = scope ?? randomBytes(32);
  const values = new Map<string, string>();
  const tokens = new Map<string, string>();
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
    if (values.has(s)) return s;
    if (s.match(alias)?.some((a) => values.has(a))) throw new OutboundPrivacyError();
    if (block) throw new OutboundPrivacyError();
    const known = tokens.get(s);
    if (known) return known;
    if (values.size >= 1024 || /[\p{Cc}"\\]/u.test(s)) throw new OutboundPrivacyError();
    const token = aliasStart + createHmac("sha256", key).update(s).digest("hex").slice(0, 24) + "q";
    if (values.has(token)) throw new OutboundPrivacyError();
    values.set(token, s);
    tokens.set(s, token);
    counts[category] = (counts[category] ?? 0) + 1;
    return token;
  };
  const loginPair = (_: string, start: string, user: string, host: string) =>
    start + put(user, "username") + "@" + put(host, "hostname");
  function mask(text: string) {
    let out = text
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
    if (hideProjects)
      out = out.replace(projects, (_, base: string, name: string) => base + put(name, "project"));
    out = out
      .replace(ssh, loginPair)
      .replace(login, loginPair)
      .replace(secrets, (value) => put(value, "secret"));
    // Do not mistake a numeric run in a generated alias for a phone number,
    // or a substring for a custom term. Never mask an alias a second time.
    const protect = (pattern: RegExp, category: Category) =>
      out
        .split(/(zqhp[0-9a-f]{24}q)/g)
        .map((s) => (values.has(s) ? s : s.replace(pattern, (value) => put(value, category))))
        .join("");
    if (contacts) out = protect(contact, "contact");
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
      return protect ? token : (values.get(token) ?? token);
    });
  }
  // Signed history can contain aliases from a previous turn before
  // any plaintext has been supplied. Never add these to the restore map.
  function cleanSignedText(text: string) {
    return text.split(alias).every((part) => mask(part) === part);
  }
  return { mask, restore, values, put, cleanSignedText, categories: () => ({ ...counts }) };
}
