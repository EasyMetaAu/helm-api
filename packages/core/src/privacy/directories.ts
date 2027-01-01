// Only the client's environment can declare the working directory. A tool result
// can mention other homes or checkouts and must not redefine that context.
export const homes =
  /(^|[^\p{L}\p{N}_./\\~-])((?:file:\/\/)?(?:\/mnt\/[a-z])?\/(?:Users|home)\/|[A-Za-z]:(?:\\{1,4}|\/)Users(?:\\{1,4}|\/))([\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_.@+-]{0,127}(?: [\p{L}\p{M}\p{N}_.@+-]{1,128}){0,5}(?=[/\\]|["\x27]|$)|[\p{L}\p{M}\p{N}_.@+-]{1,128})/gu;
export const reserved = /^(?:shared|public|default|all users|\.\.?)$/i;
const conventional = /^(?:Projects|Workspace|workspace|repos)$/;
const fallback =
  /([/\\](?:Projects|Workspace|workspace|repos)[/\\]{1,4})([\p{L}\p{M}\p{N}_.@+-]+(?: [\p{L}\p{M}\p{N}_.@+-]+)*(?=[/\\'"\r\n]|$)|[\p{L}\p{M}\p{N}_.@+-]+)/gu;
const working =
  /^[ \t]*(?:[-*][ \t]+)?(?:primary working directory|working directory|cwd)[ \t]*[:=][ \t]*([^\r\n]+)$/im;
const environmentHome = /^[ \t]*(?:[-*][ \t]+)?(?:HOME|USERPROFILE)[ \t]*[:=][ \t]*([^\r\n]+)$/im;
function field(text: string, label: RegExp) {
  return label
    .exec(text)?.[1]
    ?.trim()
    .replace(/^(['"\x60])(.*)\1$/, "$2");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readContext(value: unknown) {
  const system = record(value) ? value.system : value;
  const texts = Array.isArray(system) ? system : [system];
  let cwd = record(value) && typeof value.cwd === "string" ? value.cwd : undefined;
  let home: string | undefined;
  for (const item of texts) {
    const text = record(item) && item.type === "text" ? item.text : item;
    if (typeof text !== "string") continue;
    cwd ??= field(text, working) ?? field(text, /<cwd>([^<\r\n]+)<\/cwd>/i);
    home ??= field(text, environmentHome);
  }
  return { cwd, home };
}

function uniqueHome(body: unknown) {
  let name: string | undefined;
  let ambiguous = false;
  function visit(value: unknown) {
    if (ambiguous) return;
    if (typeof value === "string") {
      for (const match of value.matchAll(homes)) {
        const user = match[3];
        if (!user || reserved.test(user)) continue;
        if (name && user !== name) {
          ambiguous = true;
          break;
        }
        name = user;
      }
    } else if (Array.isArray(value)) {
      for (const child of value) visit(child);
    } else if (
      record(value) &&
      value.type !== "thinking" &&
      value.type !== "redacted_thinking" &&
      value.type !== "image"
    ) {
      for (const child of Object.values(value)) visit(child);
    }
  }
  visit(body);
  return ambiguous ? undefined : name;
}

function projectRoot(raw: string | undefined) {
  if (!raw || raw.length > 4096 || !/^(?:\/|[A-Za-z]:[\\/])/.test(raw)) return;
  const path = raw.replace(/[\\/]+$/, "");
  const parts = path.split(/[\\/]+/);
  if (parts.length < 2 || parts.some((part) => part === "." || part === "..")) return;
  const anchor = parts.findIndex((name) => conventional.test(name));
  const home = path.matchAll(homes).next().value;
  // A home or workspace alone is not a project. Without a conventional
  // workspace, the final directory is the only confirmed project name.
  if ((home && home[0] === path) || path === "/home" || path === "/Users") return;
  const first = anchor >= 0 ? anchor + 1 : parts.length - 1;
  if (first >= parts.length) return;
  const separator = path.includes("\\") ? String.raw`(?:\\{1,4}|/)` : "/";
  const escaped = parts.map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"));
  let literal = escaped.join(separator);
  if (home && home.index === 0 && path.startsWith("/")) {
    const depth = home[0].split("/").length;
    const suffix = escaped.slice(depth).join("/");
    if (suffix) literal = "(?:" + literal + "|(?:~|\\$HOME)/" + suffix + ")";
  }
  const pattern = new RegExp(
    String.raw`(?<![\p{L}\p{N}_./\\~-])(?:file://)?(` +
      literal +
      String.raw`)(?=$|[/\\\s'"\x60,;:)\]}<>])`,
    "gu",
  );
  return { pattern, count: parts.length - first };
}

export function directoryContext(body: unknown, projects: boolean) {
  const { cwd, home } = readContext(body);
  const primary = uniqueHome(home) ?? uniqueHome(cwd) ?? uniqueHome(body);
  const root = projects ? projectRoot(cwd) : undefined;
  return {
    primary,
    maskProjects(text: string, hide: (name: string) => string) {
      if (!projects) return text;
      if (root)
        text = text.replace(root.pattern, (full: string, matched: string) => {
          const parts = matched.split(/([\\/]+)/);
          for (let n = 0; n < root.count; n++) {
            const i = parts.length - 1 - n * 2;
            const part = parts[i];
            if (part) parts[i] = hide(part);
          }
          return full.slice(0, -matched.length) + parts.join("");
        });
      return text.replace(
        fallback,
        (_, base: string, name: string) =>
          base + (name === "." || name === ".." ? name : hide(name)),
      );
    },
  };
}
