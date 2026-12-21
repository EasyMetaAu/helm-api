<script lang="ts">
  // Underline tab strip for the detail page's content (对话 / 请求原文 / 上游请求 / 响应 / 图片).
  // The caller renders the matching panel inside `role="tabpanel"` with
  // `id="{idPrefix}-panel"` and `aria-labelledby="{idPrefix}-tab-{active}"`. Arrow keys,
  // Home and End move between tabs; the strip scrolls sideways when it does not fit.
  let {
    tabs,
    active,
    onselect,
    label,
    idPrefix,
  }: {
    tabs: Array<{ id: string; label: string; testid?: string }>;
    active: string;
    onselect: (id: string) => void;
    label: string;
    idPrefix: string;
  } = $props();

  function onkeydown(event: KeyboardEvent): void {
    const index = tabs.findIndex((tab) => tab.id === active);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    onselect(target.id);
    queueMicrotask(() =>
      document.getElementById(`${idPrefix}-tab-${target.id}`)?.focus({ preventScroll: true }),
    );
  }
</script>

<div
  role="tablist"
  aria-label={label}
  tabindex="-1"
  data-testid="detail-tabs"
  class="flex gap-5 overflow-x-auto border-b border-border-hair"
  {onkeydown}
>
  {#each tabs as tab (tab.id)}
    <button
      type="button"
      role="tab"
      id="{idPrefix}-tab-{tab.id}"
      data-testid={tab.testid ?? `tab-${tab.id}`}
      aria-selected={tab.id === active}
      aria-controls="{idPrefix}-panel"
      tabindex={tab.id === active ? 0 : -1}
      class="tab-btn min-h-11 shrink-0 whitespace-nowrap fine:min-h-0"
      onclick={() => onselect(tab.id)}
    >
      {tab.label}
    </button>
  {/each}
</div>
