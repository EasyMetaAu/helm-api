import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The browser's own <select>, checkbox and date inputs look different on every OS, ignore the
// design tokens and clip inside dialogs. The portal uses the @helm/ui controls instead
// (Select, Checkbox, DateRangePicker, DateTimePicker), which render popovers in the top layer.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function svelteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return svelteFiles(path);
    return name.endsWith(".svelte") ? [path] : [];
  });
}

const NATIVE = [
  { name: "<select>", pattern: /<select\b/ },
  { name: 'type="checkbox"', pattern: /type=["']checkbox["']/ },
  { name: 'type="date"', pattern: /type=["']date["']/ },
  { name: 'type="datetime-local"', pattern: /type=["']datetime-local["']/ },
];

describe("native form controls", () => {
  it.each(NATIVE)(
    "no .svelte file uses $name (use @helm/ui)",
    ({ pattern }) => {
      const offenders = svelteFiles(srcDir).filter((file) =>
        pattern.test(readFileSync(file, "utf8")),
      );
      expect(offenders.map((file) => file.slice(srcDir.length))).toEqual([]);
    },
  );
});
