// What the shared components need from the app they run in: the translate function and the
// active language. Each app binds its own stores once (see `bindUiEnv`); until then the
// English key is the text, so a component rendered alone (a test, a story) reads in English.
//
// Pure TypeScript on purpose: the portal's plain-node tests import it through the
// `@helm/ui/lib/*` subpath without touching any `.svelte` file.
import { type Readable, writable } from 'svelte/store';

type Vars = Record<string, string | number | undefined>;
export type TranslateFn = (key: string, vars?: Vars) => string;

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = vars[name];
    return value === undefined ? '' : String(value);
  });
}

const translate = writable<TranslateFn>((key, vars) => interpolate(key, vars));
const activeLocale = writable<string>('en');

/** The app's translate function, reactive: `$t('Save')`, `$t('{count} items', { count })`. */
export const t: Readable<TranslateFn> = { subscribe: translate.subscribe };

/** The app's active language code (for date and number formats). */
export const locale: Readable<string> = { subscribe: activeLocale.subscribe };

/**
 * Connect the shared components to the app's own i18n stores. Call it once where the app
 * creates them; the returned function undoes both bindings.
 */
export function bindUiEnv(source: { t: Readable<TranslateFn>; locale: Readable<string> }): () => void {
  const stopT = source.t.subscribe((fn) => translate.set(fn));
  const stopLocale = source.locale.subscribe((code) => activeLocale.set(code));
  return () => {
    stopT();
    stopLocale();
  };
}
