import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(`../routes/${path}`, import.meta.url), "utf8");
const connect = read("connect/+page.svelte");
const memory = read("memory/+page.svelte");

describe("Connect page: three vertical steps", () => {
  const markup = connect.split("</script>").pop() ?? "";

  it("shows the three numbered steps in order, each as its own card", () => {
    const steps = [
      "1. Choose a client",
      "2. Apply the configuration",
      "3. Test and verify",
    ];
    const at = steps.map((step) => markup.indexOf(`title={$t("${step}")}`));
    for (const index of at) expect(index).toBeGreaterThan(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(markup).toContain("<Page");
    expect(markup.match(/<Card\b/g)?.length).toBeGreaterThanOrEqual(3);
    expect(markup).not.toContain("<Section");
  });

  it("lays the cards on the shared grid, with no hand-made page columns and no nested cards", () => {
    expect(markup).toContain("<CardGrid");
    expect(markup).not.toMatch(/@min-\[\d+rem\]:grid-cols-\[/);
    expect(markup).not.toMatch(/(?<![-\w])(?:col|row)-span-/);
    expect(markup).not.toMatch(/class="[^"]*(?<![-\w])card(?![-\w])/);
  });

  it("never splits a step by viewport width (only by the width of its own card)", () => {
    expect(markup).not.toMatch(
      /(?<![@\w])(?:sm|md|lg|xl|2xl):(?:grid-cols|flex-row)/,
    );
    expect(markup).not.toContain("minmax(min(100%,40rem)");
  });

  it("offers the clients as one wrapping row of selectable options", () => {
    const start = markup.indexOf('role="tablist"');
    const open = markup.lastIndexOf("<div", start);
    const row = markup.slice(open, markup.indexOf(">", start));
    const picker = markup.slice(open, markup.indexOf("{/each}", start));
    expect(row).toContain("flex-wrap");
    expect(row).not.toContain("flex-col");
    expect(picker).not.toContain("aria-orientation");
    expect(picker).toContain("data-testid={`client-${ct.id}`}");
    expect(picker).toContain("navigate({ client: ct.id");
    // The hint is always visible: the option shows its name and one line about it.
    expect(markup).not.toContain("hidden text-caption");
  });

  it("states the warning as a Callout and the key as a fact row", () => {
    expect(markup).toContain('<Callout tone="warn"');
    expect(markup).toContain("<FactGrid");
  });

  it("draws every snippet with the shared CodeBlock the admin dialogs use, never a local copy", () => {
    expect(connect).toMatch(
      /import\s*{[^}]*\bCodeBlock\b[^}]*}\s*from "@helm\/ui"/,
    );
    expect(markup).toContain("<CodeBlock");
    expect(markup).not.toContain("<pre");
    // The old local frame (hairline border, canvas body, secondary Copy) is gone.
    expect(markup).not.toContain("border-border-hair bg-canvas");
    // The shown code carries the masked key; the clipboard gets the real one.
    expect(markup).toContain("copyText=");
    expect(markup).toContain("keyForDisplay");
    expect(markup).toContain("oncopy=");
    expect(markup).toContain(
      '$t("Copy failed. Select and copy the configuration manually.")',
    );
  });

  it("marks the chosen client with the shared selected look: grey surface, filled dot and the word Selected", () => {
    const start = markup.indexOf('role="tablist"');
    const picker = markup.slice(start, markup.indexOf("{/each}", start));
    expect(picker).toContain("bg-neutral-soft");
    expect(picker).toContain('data-state={tab === ct.id ? "served" : "idle"}');
    expect(picker).toContain('$t("Selected")');
    expect(picker).not.toMatch(/(?:border|ring|outline)-ink/);
    expect(markup).not.toMatch(/(?:border|ring|outline|divide)-ink/);
    expect(markup).not.toMatch(/shadow-\[/);
  });

  it("keeps the client and the shell in the URL", () => {
    expect(connect).toContain("parseConnectQuery");
    expect(connect).toContain("connectSearch");
    expect(connect).toContain("goto(");
  });

  it("offers a macOS / Linux | Windows switch for the setup commands", () => {
    expect(connect).toContain("<Segmented");
    expect(connect).toContain('$t("macOS / Linux")');
    expect(connect).toContain('$t("Windows")');
    expect(connect).toContain("buildClaudeSnippet(os");
    expect(connect).toContain("buildCodexSnippet(os");
  });

  it("picks the lane from a list, explains auto, and still allows a typed name", () => {
    expect(connect).toContain("<Select");
    expect(connect).toContain("laneChoices(me)");
    expect(connect).toContain("CUSTOM_LANE");
    expect(connect).toContain(
      '"auto" lets Helm pick the lane for each request',
    );
  });

  it("keeps the base URL warnings, the key reveal and copy, and the browser test", () => {
    expect(connect).toContain("Base URL must NOT include /v1 for Claude Code");
    expect(connect).toContain('$t("Show full key")');
    expect(connect).toContain('copy(key, "key")');
    expect(connect).toContain("testInferenceConnection");
  });
});

describe("Memory page: the switch card", () => {
  it("shows whether memory is on with a switch that saves the same setting as the dialog", () => {
    expect(memory).toContain('data-testid="memory-status-strip"');
    expect(memory).toContain("<Switch");
    expect(memory).toContain("updateMemorySettings");
    expect(memory).toContain("toMemorySwitchRequest");
    expect(memory).toContain('$t("Memory is on")');
    expect(memory).toContain('$t("Memory is off")');
    expect(memory).toContain("modeWords");
  });

  it("states whose memory it is, and keeps the settings dialog", () => {
    expect(memory).toContain("Shared with the other keys in project");
    expect(memory).toContain("Only this key uses it");
    expect(memory).toContain("MemorySettingsDialog");
  });

  it("keeps the open settings dialog in the URL, and drops the help flag", () => {
    expect(memory).toContain('"settings"');
    expect(memory).not.toContain('"help"');
  });
});

describe("Memory page: the same record layout as the admin, scope fixed to the key", () => {
  it("uses grid cards only: no hand-made box, no list | detail columns, no pager buttons", () => {
    expect(memory).not.toMatch(/class="[^"]*(?<![-\w])card(?![-\w])/);
    expect(memory).not.toMatch(/(?:col|row)-span-/);
    expect(memory).not.toMatch(/grid-cols-\[/);
    expect(memory).not.toContain("paginationItems");
    expect(memory).not.toMatch(/\bPrevious\b/);
    expect(memory).not.toContain("Load more");
  });

  it("shows the switch card, the summary card, the facts card and the evidence search card", () => {
    expect(memory).toContain("<Card");
    expect(memory).not.toContain("<Section");
    expect(memory).toContain("<MemorySummaryCard");
    expect(memory).toContain('title={$t("Remembered facts")}');
    expect(memory).toContain(
      'title={$t("Find in the original conversations")}',
    );
    expect(memory.match(/<Toolbar/g)).toHaveLength(1);
    expect(memory).toContain('data-testid="add-fact"');
    expect(memory).toContain('aria-label={$t("Search facts")}');
    expect(memory).toContain('label={$t("Fact status filter")}');
    expect(memory).toContain("<Segmented");
  });

  it("lists facts in the shared MemoryFactsTable: the row opens the edit dialog; pin, helpful, disable and delete are in the row menu", () => {
    expect(memory).toContain("<MemoryFactsTable");
    expect(memory).toContain("onOpen=");
    expect(memory).toContain("rowMenu=");
    expect(memory).toMatch(/menu-item-danger/);
    for (const action of [
      "Mark helpful",
      "Pin",
      "Unpin",
      "Disable topic",
      "Restore topic",
    ]) {
      expect(memory).toContain(`$t("${action}")`);
    }
    // The shared table already stacks to subject / fact / time lines on a phone.
    expect(memory).not.toContain("phoneLines");
  });

  it("deletes through the shared confirmation, also from inside the edit dialog", () => {
    expect(memory).toContain("<MemoryConfirmDelete");
    expect(memory).toContain("ondelete={() => askDeleteFact(editingFact)}");
    expect(memory).not.toContain("<Modal");
  });

  it("says what each empty or failed state means, with the next step", () => {
    for (const text of [
      "No facts remembered yet",
      "No facts contain “{query}”",
      "Clear search",
      "Show active facts",
      "The facts could not be loaded.",
      "Try again",
    ]) {
      expect(memory).toContain(`$t("${text}"`);
    }
    // Skeleton rows while the first load runs, a quiet line while more arrive.
    expect(memory).toContain("<SkeletonRows");
    expect(memory).toContain('$t("Loading more…")');
  });

  it("a failed load is a message with a retry, never an empty memory", () => {
    const markup = memory.split("</script>").pop() ?? "";
    // The failure is drawn in its own card, which replaces the summary, search and facts cards.
    expect(markup).toContain('testid="memory-load-error"');
    const failedAt = markup.indexOf("{:else if loadFailed}");
    expect(failedAt).toBeGreaterThan(-1);
    expect(failedAt).toBeLessThan(
      markup.indexOf("<MemorySummaryCard", failedAt),
    );
    expect(failedAt).toBeLessThan(markup.indexOf("<MemoryFactsTable"));
    const card = markup.slice(
      failedAt,
      markup.indexOf("<MemorySummaryCard", failedAt),
    );
    expect(card).toContain('$t("Try again")');
    expect(card).toContain("load(true)");
    expect(card).not.toContain("Add fact");
    // The same failure is not also shown as a banner above.
    expect(markup).toContain("{#if error && !loadFailed}");
  });

  it("a failed numbers read says so next to a retry, and loading draws the numbers, the summary and the facts as grey shapes", () => {
    const markup = memory.split("</script>").pop() ?? "";
    const numbers = markup.slice(
      markup.indexOf('testid="memory-status-card"'),
      markup.indexOf("{#if loading}"),
    );
    // Grey bars only before the first numbers (stats = null); a refresh keeps the old ones.
    expect(numbers).toContain("{#if stats || statsLoading}");
    expect(numbers).toMatch(/<MemoryStats\s+\{stats\}/);
    expect(numbers).toContain('testid="memory-stats-error"');
    expect(numbers).toContain('$t("Try again")');
    expect(numbers).toContain("void loadStats()");
    const loading = markup.slice(
      markup.indexOf(
        "{#if loading}",
        markup.indexOf('testid="memory-status-card"'),
      ),
      markup.indexOf("{:else if disabled}"),
    );
    expect(loading).toContain("<MemorySummaryCard");
    expect(loading).toContain("loading");
    expect(loading).toContain('title={$t("Remembered facts")}');
    expect(loading).toContain("<SkeletonRows");
  });

  it("puts the refresh control first in the header, then the action, as the admin does", () => {
    const markup = memory.split("</script>").pop() ?? "";
    const header = markup.slice(
      markup.indexOf("{#snippet secondary()}"),
      markup.indexOf("{/snippet}", markup.indexOf("{#snippet secondary()}")),
    );
    expect(header.indexOf("<RefreshControl")).toBeGreaterThan(-1);
    expect(header.indexOf("<RefreshControl")).toBeLessThan(
      header.indexOf("Memory settings"),
    );
  });

  it("the evidence search writes a space around the dot and the arrow, and its empty title is body size like every other empty title", () => {
    const search = readFileSync(
      new URL("./components/EvidenceSearch.svelte", import.meta.url),
      "utf8",
    );
    expect(search).toContain('.join(" · ")');
    expect(search).toContain("} → ${");
    const title = /<p class="([^"]*)">\s*\{\$t\("Nothing matched/.exec(search);
    expect(title?.[1]).toContain("text-body");
  });

  it("the settings dialog says in plain words what it changes, does not mention sharing a project it cannot change, and reserves help height without a gap", () => {
    const dialog = readFileSync(
      new URL("./components/MemorySettingsDialog.svelte", import.meta.url),
      "utf8",
    );
    expect(dialog).not.toContain("Only a project you are allowed to use");
    expect(dialog).toContain(
      "Choose whether Helm remembers conversations from this key, and whether it uses them in later requests.",
    );
    // The three one-line helps share one grid cell: the block is as tall as the tallest, so
    // the gap under the first field never changes and never has a blank reserved line.
    expect(dialog).not.toContain("min-h-[2.5rem]");
    expect(dialog).toContain("col-start-1 row-start-1");
  });

  it("the My key card joins a label and its value with the language's own colon, from one translated sentence", () => {
    const account = read("account/+page.svelte");
    expect(account).not.toMatch(/\{\$t\("Shared with project"\)\}:/);
    expect(account).toContain('$t("Shared with project: {project}"');
  });

  it("keeps every failure as a key and translates it when it is drawn, so a language file that loads late cannot leave English behind", () => {
    expect(memory).toContain("problem(");
    expect(memory).toContain("problemText(");
    expect(memory).not.toContain("errorText(");
    expect(memory).not.toMatch(/error = \$t\(/);
  });

  it("keeps ONE last-learned time: in the numbers, not again in the switch strip", () => {
    expect(memory).not.toContain("memory-activity");
    expect(memory).not.toContain("lastLearned");
  });

  it("loads the long list as you scroll (a window over the loaded facts)", () => {
    expect(memory).toContain("onMore=");
    expect(memory).toContain("FACT_WINDOW");
  });

  it("keeps the search text and the status filter in the URL", () => {
    expect(memory).toContain("parseFactFilter");
    expect(memory).toContain("withFactFilter");
    expect(memory).toContain("replaceState");
  });

  it("keeps every dialog", () => {
    for (const dialog of [
      "AddFactDialog",
      "EditFactDialog",
      "EditReflectionDialog",
      "MemorySettingsDialog",
    ]) {
      expect(memory).toContain(`<${dialog}`);
    }
  });

  it("words fact status through the shared labels, never raw lowercase keys", () => {
    expect(memory).not.toMatch(/\$t\("(active|archived|pruned|superseded)"\)/);
    expect(memory).toContain("memoryFactsLabels");
    expect(memory).toContain('$t("Replaced")');
    expect(memory).toContain('$t("Deleted")');
  });
});
