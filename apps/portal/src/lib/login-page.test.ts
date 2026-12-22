import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const login = readFileSync(
  new URL("../routes/login/+page.svelte", import.meta.url),
  "utf8",
);
const markup = login.split("</script>").pop() ?? "";

describe("Sign-in page", () => {
  it("matches the admin sign-in: brand block, one card with heading, lead, field, button, privacy line, footer", () => {
    expect(markup).toContain("<Logo");
    expect(markup).toContain('$t("LLM Gateway")');
    expect(markup).toContain("<Card");
    expect(markup.match(/<h1\b/g)).toHaveLength(1);
    expect(markup).toContain('$t("Sign in to Helm")');
    expect(markup).toContain('$t("See your usage, requests and key settings.")');
    expect(markup).toContain('data-testid="login-key"');
    expect(markup).toContain('data-testid="login-submit"');
    expect(markup).toContain('$t("Self-hosted LLM gateway")');
    // The privacy line carries the shield icon, like the admin's.
    expect(markup).toMatch(/<svg[\s\S]*?M12 3\.75 5\.25 6/);
  });

  it("keeps the primary button in its enabled look and explains an empty key instead of greying out", () => {
    expect(markup).toContain('class="btn-primary w-full"');
    expect(markup).toMatch(/disabled=\{busy\}/);
    expect(markup).not.toContain("!value.trim()}");
    expect(login).toContain('$t("Enter your API key.")');
  });

  it("puts the language choice under the card, not in a corner", () => {
    expect(markup).toContain("<LocaleSwitcher");
    expect(markup).not.toContain("absolute right-4 top-4");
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
