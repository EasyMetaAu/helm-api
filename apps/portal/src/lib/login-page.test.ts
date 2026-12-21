import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const login = readFileSync(
  new URL("../routes/login/+page.svelte", import.meta.url),
  "utf8",
);
const markup = login.split("</script>").pop() ?? "";

describe("Sign-in page", () => {
  it("is one calm centred column: mark, heading, key input, button, one help line", () => {
    expect(markup).toContain("<Logo");
    expect(markup.match(/<h1\b/g)).toHaveLength(1);
    expect(markup).toContain('data-testid="login-key"');
    expect(markup).toContain('data-testid="login-submit"');
    expect(markup.match(/field-help|text-caption text-ink-muted/g)).toHaveLength(1);
  });

  it("has no nested boxes and no raw text sizes", () => {
    expect(markup).not.toMatch(/class="[^"]*(?<![-\w])card(?![-\w])/);
    expect(markup).not.toMatch(/(?<![-\w])text-(?:xs|sm|base|lg|xl)(?![-\w])/);
  });

  it("lets the visitor show and hide the key while typing", () => {
    expect(markup).toContain('data-testid="login-toggle"');
    expect(markup).toMatch(/type=\{show \? "text" : "password"\}/);
    expect(markup).toContain('$t("Show key")');
    expect(markup).toContain('$t("Hide")');
  });

  it("keeps the verification flow and the redirect when already signed in", () => {
    expect(login).toContain("/api/me");
    expect(login).toContain("setKey(key)");
    expect(login).toContain("getKey()");
    expect(login).toContain('$t("That key is not valid.")');
  });
});
