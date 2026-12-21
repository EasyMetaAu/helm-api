// Label tooltip for icon-only controls (`use:tooltip={{ text, placement }}`), built on the
// shared top-layer floating helper. Used where the label is hidden (the icon rail): it
// appears at once on hover or keyboard focus, never gets clipped by a scroll container,
// and flips/shifts to stay on screen. The native `title` waits about a second.
import type { Placement } from '@floating-ui/dom';
import { floating } from './floating.js';

export type TooltipOptions = { text: string; placement?: Placement };

let seq = 0;

export function tooltip(node: HTMLElement, initial: TooltipOptions) {
  let opts = initial;
  let el: HTMLDivElement | null = null;
  let detach: (() => void) | undefined;
  const id = `helm-tooltip-${++seq}`;

  function show(): void {
    if (!opts.text || el) return;
    el = document.createElement('div');
    el.id = id;
    el.setAttribute('role', 'tooltip');
    el.setAttribute('popover', 'manual');
    el.className = 'tooltip';
    el.textContent = opts.text;
    detach = floating(el, {
      anchor: node,
      placement: opts.placement ?? 'right',
      gap: 8,
    }).destroy;
    node.setAttribute('aria-describedby', id);
  }

  function hide(): void {
    detach?.();
    detach = undefined;
    el = null;
    node.removeAttribute('aria-describedby');
  }

  node.addEventListener('mouseenter', show);
  node.addEventListener('mouseleave', hide);
  node.addEventListener('focus', show);
  node.addEventListener('blur', hide);

  return {
    update(next: TooltipOptions) {
      opts = next;
      if (el) el.textContent = next.text;
    },
    destroy() {
      hide();
      node.removeEventListener('mouseenter', show);
      node.removeEventListener('mouseleave', hide);
      node.removeEventListener('focus', show);
      node.removeEventListener('blur', hide);
    },
  };
}
