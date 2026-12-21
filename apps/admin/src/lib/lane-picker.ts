// Pure helpers for the allowed-lanes picker. Lanes carry no kind metadata (name, purpose,
// primary and fallbacks only), so the list is one alphabetical set rather than guessed groups.

/** Lanes matching the search (any part of the name, case-insensitive), alphabetical. */
export function filterLanes(lanes: readonly string[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  return lanes
    .filter((lane) => needle === '' || lane.toLowerCase().includes(needle))
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/** The chosen lanes with one added or removed; a lane is never listed twice. */
export function toggleLane(selected: readonly string[], lane: string, checked: boolean): string[] {
  const rest = selected.filter((name) => name !== lane);
  return checked ? [...rest, lane] : rest;
}

/** One chip per chosen lane in the chosen order, flagging a lane that no longer exists. */
export function laneChips(
  selected: readonly string[],
  all: readonly string[],
): { name: string; known: boolean }[] {
  const known = new Set(all);
  return selected.map((name) => ({ name, known: known.has(name) }));
}
