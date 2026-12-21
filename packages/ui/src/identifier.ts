// Identifiers (hashes, session refs, key ids) are shown whole or shortened, never broken
// mid-token across lines. This keeps the head and the tail (where they differ most) and
// leaves the full value to a `title` or a copy control.
export function shortenIdentifier(
  value: string | null | undefined,
  head: number,
  tail: number,
): string {
  if (!value) return '';
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
