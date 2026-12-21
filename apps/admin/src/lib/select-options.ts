import type { SelectOption } from '@helm/ui';

// Select options that are the same in several dialogs and need no translation
// (protocol names are proper nouns).
export type ProxyType = 'http' | 'https' | 'socks5';
export const PROXY_TYPE_OPTIONS: SelectOption<ProxyType>[] = [
  { value: 'http', label: 'HTTP' },
  { value: 'https', label: 'HTTPS' },
  { value: 'socks5', label: 'SOCKS5' },
];

/** Plain values as options (lane names, model ids — data that is shown as-is). */
export function plainOptions(values: readonly string[]): SelectOption<string>[] {
  return values.map((value) => ({ value, label: value }));
}
