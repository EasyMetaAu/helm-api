// The sections of the Classification page, in page order. The current one lives in the
// address (`?section=`). Older links used `?tab=rules|review` for the same two parts, so a
// `?tab=` link still opens the matching section.
export const CLASSIFIER_SECTIONS = ['rules', 'review'] as const;
export type ClassifierSection = (typeof CLASSIFIER_SECTIONS)[number];

const asSection = (raw: string | null): ClassifierSection | undefined =>
  CLASSIFIER_SECTIONS.find((id) => id === raw);

/** The section a query string names: `?section=` first, then the legacy `?tab=`, else the first. */
export function classifierSection(search: string): ClassifierSection {
  const params = new URLSearchParams(search);
  return (
    asSection(params.get('section')) ?? asSection(params.get('tab')) ?? CLASSIFIER_SECTIONS[0]
  );
}

/** `search` with `section` set and the legacy `tab` removed; always starts with `?`. */
export function classifierSectionSearch(search: string, section: ClassifierSection): string {
  const params = new URLSearchParams(search);
  params.delete('tab');
  params.set('section', section);
  return `?${params.toString()}`;
}
