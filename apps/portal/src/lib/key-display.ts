// The key pill's short form for narrow headers: a few leading characters and the last
// three, never the middle. The longer form (`keyFingerprint`) shows from 1024px up.
export function shortKeyFingerprint(key: string | null): string {
  if (!key) return "";
  return `${key.slice(0, 4)}…${key.slice(-3)}`;
}
