import { describe, expect, it } from "vitest";

import { allEnumLabelKeys } from "../format/enum-labels";
import en from "../../locales/en.json";
import es from "../../locales/es.json";
import ja from "../../locales/ja.json";
import ko from "../../locales/ko.json";
import pt from "../../locales/pt.json";
import zhHans from "../../locales/zh-hans.json";
import zhHant from "../../locales/zh-hant.json";

// Every enum label the UI can print must exist in all 7 locales; the CJK ones must
// differ from the English source (es/pt share too many cognates to assert that).
const keys = allEnumLabelKeys();
const all = {
  en,
  "zh-hans": zhHans,
  "zh-hant": zhHant,
  ja,
  ko,
  es,
  pt,
} as Record<string, Record<string, string>>;
const mustDiffer = ["zh-hans", "zh-hant", "ja", "ko"];

describe("enum label locale coverage", () => {
  it.each(Object.keys(all))("%s has every enum label", (locale) => {
    for (const key of keys) {
      expect(all[locale], `${locale} missing ${key}`).toHaveProperty(key);
      expect(all[locale]?.[key], `${locale} empty ${key}`).toBeTruthy();
    }
  });

  it.each(mustDiffer)(
    "%s translates every enum label instead of falling back",
    (locale) => {
      for (const key of keys) {
        expect(all[locale]?.[key], `${locale} untranslated ${key}`).not.toBe(
          key,
        );
      }
    },
  );
});
