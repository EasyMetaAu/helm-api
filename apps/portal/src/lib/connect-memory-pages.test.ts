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
    expect(connect).toMatch(/import\s*{[^}]*\bCodeBlock\b[^}]*}\s*from "@helm\/ui"/);
    expect(markup).toContain("<CodeBlock");
    expect(markup).not.toContain("<pre");
    // The old local frame (hairline border, canvas body, secondary Copy) is gone.
    expect(markup).not.toContain("border-border-hair bg-canvas");
    // The shown code carries the masked key; the clipboard gets the real one.
    expect(markup).toContain("copyText=");
    expect(markup).toContain("keyForDisplay");
    expect(markup).toContain("oncopy=");
    expect(markup).toContain('$t("Copy failed. Select and copy the configuration manually.")');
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
