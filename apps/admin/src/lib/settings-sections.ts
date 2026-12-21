// The sections of the Settings page, in page order. The current one lives in the address
// (`?section=`): clicking the index sets it, scrolling updates it, and a link to
// `/settings?section=privacy` opens the page there.
export const SETTINGS_SECTIONS = [
  'traffic',
  'privacy',
  'logging',
  'retention',
  'maintenance',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export function parseSection(raw: string | null): SettingsSection {
  return SETTINGS_SECTIONS.find((id) => id === raw) ?? SETTINGS_SECTIONS[0];
}

/** `search` (with or without a leading `?`) with `section` set; always starts with `?`. */
export function sectionSearch(search: string, section: SettingsSection): string {
  const params = new URLSearchParams(search);
  params.set('section', section);
  return `?${params.toString()}`;
}
