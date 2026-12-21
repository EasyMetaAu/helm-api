// Data model + pure helpers for <Select>. Kept free of Svelte so the keyboard maths
// (skip disabled, type-ahead) is easy to reason about and test.

export type SelectValue = string | number | null;

export type SelectOption<T extends SelectValue = string> = {
  value: T;
  label: string;
  /** Optional second line under the label in the listbox. */
  description?: string;
  disabled?: boolean;
};

export type SelectGroup<T extends SelectValue = string> = {
  label: string;
  options: SelectOption<T>[];
};

export type SelectItem<T extends SelectValue = string> = SelectOption<T> | SelectGroup<T>;

export type FlatOption<T extends SelectValue> = SelectOption<T> & { index: number };

export type SelectRow<T extends SelectValue> =
  | { kind: 'option'; option: FlatOption<T> }
  | { kind: 'group'; label: string; options: FlatOption<T>[] };

export function isGroup<T extends SelectValue>(item: SelectItem<T>): item is SelectGroup<T> {
  return 'options' in item;
}

/** Rows for rendering (groups keep their children) plus the flat list used by the keyboard. */
export function buildRows<T extends SelectValue>(
  items: readonly SelectItem<T>[],
): { rows: SelectRow<T>[]; flat: FlatOption<T>[] } {
  const flat: FlatOption<T>[] = [];
  const add = (option: SelectOption<T>): FlatOption<T> => {
    const flatOption = { ...option, index: flat.length };
    flat.push(flatOption);
    return flatOption;
  };
  const rows = items.map((item): SelectRow<T> => {
    if (isGroup(item)) {
      return { kind: 'group', label: item.label, options: item.options.map(add) };
    }
    return { kind: 'option', option: add(item) };
  });
  return { rows, flat };
}

/** First selectable index at or after `from` in direction `dir`; -1 when there is none. */
export function nextEnabled<T extends SelectValue>(
  flat: readonly FlatOption<T>[],
  from: number,
  dir: 1 | -1,
): number {
  for (let i = from; i >= 0 && i < flat.length; i += dir) {
    if (!flat[i]?.disabled) return i;
  }
  return -1;
}

/** Arrow-key step: the next enabled option, or stay put at the ends. */
export function stepActive<T extends SelectValue>(
  flat: readonly FlatOption<T>[],
  current: number,
  dir: 1 | -1,
): number {
  const next = nextEnabled(flat, current + dir, dir);
  return next === -1 ? current : next;
}

/**
 * Type-ahead: the first enabled option whose label starts with `query`, searching from
 * the option after `current` (so repeating one letter cycles) and wrapping around.
 */
export function matchTypeAhead<T extends SelectValue>(
  flat: readonly FlatOption<T>[],
  query: string,
  current: number,
): number {
  const q = query.toLocaleLowerCase();
  if (!q) return -1;
  const repeated = q.length > 1 && [...q].every((ch) => ch === q[0]);
  const needle = repeated ? q[0]! : q;
  const start = q.length === 1 || repeated ? current + 1 : Math.max(current, 0);
  for (let step = 0; step < flat.length; step += 1) {
    const i = (start + step) % flat.length;
    const option = flat[i];
    if (option && !option.disabled && option.label.toLocaleLowerCase().startsWith(needle)) return i;
  }
  return -1;
}

export function serializeValue(value: SelectValue | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}
