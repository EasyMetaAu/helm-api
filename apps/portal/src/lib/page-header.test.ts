import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Every portal page opens with the shared @helm/ui PageHeader — the same title block as
// the admin — instead of a hand-built title. The sign-in screen is the one exception: it is
// a centred card outside the app shell, not a page.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const markup = (path: string) => read(path).split("</script>").pop() ?? "";

// Every page is on the v2 `Page` primitive, which renders the shared PageHeader.
const v2Pages = [
  "../../../../packages/ui/src/request-detail/RequestDetailView.svelte",
  "../routes/+page.svelte",
  "../routes/account/+page.svelte",
  "../routes/connect/+page.svelte",
  "../routes/memory/+page.svelte",
  "../routes/requests/+page.svelte",
];

describe("portal page header", () => {
  it.each(v2Pages)(
    "%s uses Page (the shared PageHeader) and no hand-built title",
    (path) => {
      expect(markup(path)).toContain("<Page");
      expect(markup(path)).not.toContain("<PageHeader");
      expect(markup(path)).not.toMatch(/<h1\b[^>]*class="[^"]*\bpage-title\b/);
    },
  );

  it("calls the key page My key (route stays /account)", () => {
    expect(markup("../routes/account/+page.svelte")).toContain(
      'title={$t("My key")}',
    );
  });

  it("puts the memory explanation on the first card, not behind a round ? button", () => {
    const memory = markup("../routes/memory/+page.svelte");
    expect(memory).not.toContain("btn-help");
    expect(memory).not.toContain("titleExtra");
    expect(memory).toContain('data-testid="memory-explainer"');
    expect(memory).toContain("Helm notes small facts from your conversations");
  });
});

describe("portal error page", () => {
  it("uses the shared ErrorState inside the shell with links to the module and the overview", () => {
    const page = read("../routes/+error.svelte");
    expect(page).toContain("<ErrorState");
    expect(page).toContain("describeError");
    expect(page).toContain('$t("Go to Overview")');
    expect(page).not.toContain("$page.error");
  });
});

describe("portal document", () => {
  it("extends the page under the notch so safe-area insets work", () => {
    expect(read("../app.html")).toContain("viewport-fit=cover");
  });
});
