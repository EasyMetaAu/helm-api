import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Every portal page opens with the shared @helm/ui PageHeader — the same title block as
// the admin — instead of a hand-built title. The sign-in screen is the one exception: it is
// a centred card outside the app shell, not a page.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const markup = (path: string) => read(path).split("</script>").pop() ?? "";

const pages = [
  "../routes/requests/+page.svelte",
  "../routes/memory/+page.svelte",
  "../routes/connect/+page.svelte",
];

// Pages on the v2 `Page` primitive get the same title block through it.
const v2Pages = [
  "./components/RequestDetailView.svelte",
  "../routes/+page.svelte",
  "../routes/account/+page.svelte",
];

describe("portal page header", () => {
  it.each(pages)("%s uses PageHeader and no hand-built title", (path) => {
    expect(markup(path)).toContain("<PageHeader");
    expect(markup(path)).not.toMatch(/<h1\b[^>]*class="[^"]*\bpage-title\b/);
  });

  it.each(v2Pages)(
    "%s uses Page (the shared PageHeader) and no hand-built title",
    (path) => {
      expect(markup(path)).toContain("<Page");
      expect(markup(path)).not.toMatch(/<h1\b[^>]*class="[^"]*\bpage-title\b/);
    },
  );

  it("calls the key page My key (route stays /account)", () => {
    expect(markup("../routes/account/+page.svelte")).toContain(
      'title={$t("My key")}',
    );
  });

  it("keeps the memory help toggle next to the title", () => {
    const memory = markup("../routes/memory/+page.svelte");
    expect(memory).toMatch(/snippet titleExtra[\s\S]*btn-help/);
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
