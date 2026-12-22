// The calendar-day presets the range control offers. Each app keeps its own wider list of
// range keys (the admin also resolves old rolling `1h/6h/24h` links); the control only ever
// reports one of these.
export const RANGE_PRESETS = ['today', 'yesterday', '7d', '30d', 'all'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
