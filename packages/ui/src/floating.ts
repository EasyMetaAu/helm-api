// Top-layer floating surface for popovers (Select listbox, DateRangePicker panel).
//
// The element is moved to <body> (so no `overflow:hidden` ancestor, scroll container or
// transformed parent can clip it) and, where the Popover API exists, promoted to the
// browser's top layer with `popover="manual"` (so a modal's z-index can never cover it).
// Placement is floating-ui: offset + flip + shift + size, kept in sync with `autoUpdate`.
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  type Placement,
  shift,
  size,
} from '@floating-ui/dom';

export type FloatingOptions = {
  /** The element the surface is anchored to. */
  anchor: HTMLElement;
  placement?: Placement;
  /** Gap between anchor and surface, px. */
  gap?: number;
  /** Keep this far from the viewport edge, px. */
  padding?: number;
  /** Make the surface at least as wide as the anchor. */
  matchWidth?: boolean;
  /** Cap the surface height to the free space (px upper bound). */
  maxHeight?: number;
};

type PopoverElement = HTMLElement & { showPopover?: () => void; hidePopover?: () => void };

export function floating(node: HTMLElement, initial: FloatingOptions) {
  let opts = initial;
  let stop: (() => void) | undefined;
  const el = node as PopoverElement;

  function start(): void {
    stop?.();
    stop = autoUpdate(opts.anchor, node, update);
  }

  function update(): void {
    const {
      anchor,
      placement = 'bottom-start',
      gap = 4,
      padding = 8,
      matchWidth,
      maxHeight,
    } = opts;
    void computePosition(anchor, node, {
      placement,
      strategy: 'fixed',
      middleware: [
        offset(gap),
        flip({ padding }),
        shift({ padding }),
        size({
          padding,
          apply({ availableHeight, rects, elements }) {
            const cap = maxHeight ? Math.min(availableHeight, maxHeight) : availableHeight;
            elements.floating.style.maxHeight = `${Math.max(120, Math.floor(cap))}px`;
            if (matchWidth)
              elements.floating.style.minWidth = `${Math.round(rects.reference.width)}px`;
          },
        }),
      ],
    }).then(({ x, y }) => {
      node.style.left = `${Math.round(x)}px`;
      node.style.top = `${Math.round(y)}px`;
    });
  }

  // Portal to <body>; reset the Popover API's UA box (inset:0, margin:auto, …).
  document.body.append(node);
  Object.assign(node.style, {
    position: 'fixed',
    inset: 'auto',
    margin: '0',
    left: '0px',
    top: '0px',
  });
  if (typeof el.showPopover === 'function') {
    try {
      el.showPopover();
    } catch {
      // Already open or detached — the fixed-position fallback still works.
    }
  }
  start();

  return {
    update(next: FloatingOptions) {
      const anchorChanged = next.anchor !== opts.anchor;
      opts = next;
      if (anchorChanged) start();
      else update();
    },
    destroy() {
      stop?.();
      if (typeof el.hidePopover === 'function') {
        try {
          el.hidePopover();
        } catch {
          // Not showing — nothing to hide.
        }
      }
      node.remove();
    },
  };
}
