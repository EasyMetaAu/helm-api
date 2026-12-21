<script lang="ts">
  // An invisible marker placed after the last row of an auto-loading list. When it comes
  // within a screen of the viewport, `onvisible` asks for the next page. `watch` is any
  // value that changes when the list grows: the observer is re-created then, because a
  // marker that is still on screen after a load would otherwise never fire again.
  let {
    onvisible,
    watch = 0,
    rootMargin = '600px 0px',
  }: {
    onvisible: () => void;
    watch?: unknown;
    rootMargin?: string;
  } = $props();

  let marker = $state<HTMLElement | null>(null);

  $effect(() => {
    void watch;
    if (!marker || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onvisible();
      },
      { rootMargin },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  });
</script>

<div
  bind:this={marker}
  class="h-px w-full"
  aria-hidden="true"
  data-testid="infinite-sentinel"
></div>
