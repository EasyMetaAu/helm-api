<script lang="ts">
  import { onDestroy, untrack } from 'svelte';

  // The one copy-paste snippet: a light frame, a caption row (mono label on the left, the
  // small primary Copy button on the right) and the code in a <pre> that wraps long lines
  // instead of scrolling the page. The admin "Connect a client" dialogs and the portal
  // Connect page both draw their snippets with this.
  //
  // `copyText` is what lands on the clipboard when it differs from the shown `code` (the
  // portal shows a masked key and copies the real one). The clipboard may be missing
  // (insecure context) or refuse the write: the button then stays on "Copy", `oncopy(false)`
  // tells the page, and the code is never put into an error. The button words come in already
  // translated: this library has no i18n.
  let {
    code,
    label,
    testid,
    copyLabel,
    copiedLabel,
    copyText,
    copyTone = 'primary',
    oncopy,
  }: {
    code: string;
    /** Caption on the left of the header row (what the snippet is: "Terminal command"). */
    label?: string;
    /** Test id of the <pre>. */
    testid?: string;
    copyLabel: string;
    copiedLabel: string;
    /** Clipboard text when it must differ from the shown code. */
    copyText?: string;
    /** `secondary` is the quiet outlined button, for a dialog whose primary action is elsewhere. */
    copyTone?: 'primary' | 'secondary';
    /** Called after every copy try: true when the clipboard took it. */
    oncopy?: (ok: boolean) => void;
  } = $props();

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Another snippet is another copy: the "Copied" word never stays on changed code.
  $effect(() => {
    void code;
    void copyText;
    untrack(() => {
      copied = false;
      clearTimeout(timer);
    });
  });
  onDestroy(() => clearTimeout(timer));

  async function copy(): Promise<void> {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(copyText ?? code);
        ok = true;
      }
    } catch {
      ok = false;
    }
    copied = ok;
    clearTimeout(timer);
    if (ok) timer = setTimeout(() => (copied = false), 1500);
    oncopy?.(ok);
  }
</script>

<div data-ui="code-block" class="overflow-hidden rounded-lg border border-border-frame">
  <div
    class="flex items-center justify-between gap-2 border-b border-border-frame bg-canvas px-3 py-1.5"
  >
    <span class="min-w-0 truncate text-caption text-ink-muted">{label ?? ''}</span>
    <button
      type="button"
      class="{copyTone === 'secondary' ? 'btn-secondary' : 'btn-primary-sm'} shrink-0"
      onclick={copy}
      >{copied ? copiedLabel : copyLabel}</button
    >
  </div>
  <pre
    data-testid={testid}
    class="whitespace-pre-wrap break-words bg-surface p-3 font-mono text-caption leading-relaxed text-ink-strong [overflow-wrap:anywhere]">{code}</pre>
</div>
