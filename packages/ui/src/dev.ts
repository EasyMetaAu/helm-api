// Development-only diagnostics for primitives that guard a layout rule (a box budget,
// a stat cap). Vite replaces `import.meta.env.DEV` with `false` in a production build, so
// the message costs nothing there.
const isDev = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);

export function devWarn(message: string): void {
  if (isDev) console.warn(message);
}
