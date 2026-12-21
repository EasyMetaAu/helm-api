// Copy rules for the Chinese locales that a plain "untranslated" check cannot catch.
import { describe, expect, it } from "vitest";

import zhHans from "../../locales/zh-hans.json";
import zhHant from "../../locales/zh-hant.json";

const LOCALES = { "zh-hans": zhHans, "zh-hant": zhHant } as Record<
  string,
  Record<string, string>
>;

describe.each(Object.keys(LOCALES))("%s copy rules", (name) => {
  const dict = LOCALES[name] as Record<string, string>;

  it("localizes the date range chips instead of printing 7d / 30d", () => {
    expect(dict["7d"]).toMatch(/7\s?天/);
    expect(dict["30d"]).toMatch(/30\s?天/);
  });

  it("calls the throughput KPI average speed, not TPS", () => {
    expect(dict["Avg TPS"]).toBe("平均速度");
  });

  it("uses the backup term only for a backup model/account, never for a default value", () => {
    const backup = name === "zh-hans" ? "备用" : "備用";
    const dflt = name === "zh-hans" ? "默认" : "預設";
    const key =
      "The fallback limit for any key without its own per-key value. 0 means unlimited.";
    if (key in dict) {
      expect(dict[key]).not.toContain(backup);
      expect(dict[key]).toContain(dflt);
    }
    // decided_by "fallback" means the default lane was used, not a backup model.
    expect(dict["fallback"]).not.toContain(backup);
  });

  it("writes 密钥/金鑰 instead of a bare English Key", () => {
    const offenders = Object.entries(dict)
      .filter(([, v]) => /\bKeys?\b/.test(v.replace(/API Keys?/gi, "")))
      .map(([k]) => k);
    expect(offenders).toEqual([]);
  });
});
