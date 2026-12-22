import { expect, it } from "vitest";
import { cases, promptFor, score } from "./cases.js";
it("freezes 40 distinct questions without answers in the prompt or data outside consent", () => {
  expect(new Set(cases.map((c) => c.question)).size).toBe(40);
  expect(
    [...new Set(cases.map((c) => c.category))].map(
      (k) => cases.filter((c) => c.category === k).length,
    ),
  ).toEqual([8, 8, 8, 8, 8]);
  for (const c of cases) {
    const p = promptFor(c.question, []);
    if (c.answers.length) for (const a of c.answers) expect(p).not.toContain(a);
    expect(score(c, c.answers.join("、") || "不知道")).toBe(true);
    expect(score(c, "不确定，可能是" + c.answers.join("、"))).toBe(false);
    if (c.category === "跨会话") expect(score(c, c.answers[0]!)).toBe(false);
    if (c.category === "撤回与权限") expect(c.blocked).toBeTruthy();
  }
});

it("uses the same stored corpus and enforces withdrawal before every retrieval variant", async () => {
  const { evaluate } = await import("./evaluate.js");
  const rows = await evaluate();
  expect(rows.length).toBe(160);
  for (const r of rows) {
    expect(r.records.length).toBeLessThanOrEqual(4);
    expect(r.records.join("\n").length).toBeLessThanOrEqual(400);
    expect(r.leaked).toBe(false);
    if (cases[r.i]!.category === "跨会话" && r.kind === "expanded")
      expect(r.supported).toBe(true);
  }
}, 60000);
