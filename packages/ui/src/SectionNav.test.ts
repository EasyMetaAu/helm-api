import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SectionNavHarness from './test/SectionNavHarness.svelte';

beforeEach(() => {
  window.history.replaceState({}, '', '/settings?x=1');
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function placeSections(tops: Record<string, [number, number]>): void {
  for (const [id, [top, bottom]] of Object.entries(tops)) {
    const el = screen.getByTestId(`sec-${id}`);
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      top,
      bottom,
      left: 0,
      right: 0,
      width: 0,
      height: bottom - top,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
  }
}

describe('SectionNav', () => {
  it('is a nav with one link per section, each pointing at ?section= and keeping other params', () => {
    render(SectionNavHarness);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(nav).toHaveAttribute('data-ui', 'section-nav');
    expect(nav).toHaveClass('sticky');
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.textContent?.trim())).toEqual(['Traffic', 'Privacy', 'Logging']);
    expect(links[1]).toHaveAttribute('href', '/settings?x=1&section=privacy');
  });

  it('puts the testid of an item on its link', () => {
    render(SectionNavHarness);
    expect(screen.getByTestId('tab-privacy')).toHaveAttribute('href', '/settings?x=1&section=privacy');
  });

  it('marks the current section with aria-current (the first one by default)', () => {
    render(SectionNavHarness);
    expect(screen.getByRole('link', { name: 'Traffic' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    expect(screen.getByRole('link', { name: 'Privacy' })).not.toHaveAttribute('aria-current');
  });

  it('follows the active prop (the URL) and scrolls it into view on mount', () => {
    const scrolled: string[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this.id);
    });
    render(SectionNavHarness, { active: 'logging' });
    expect(screen.getByRole('link', { name: 'Logging' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    expect(scrolled).toEqual(['logging']);
  });

  it('a click scrolls to the section and PUSHES the new ?section= URL', async () => {
    const user = userEvent.setup();
    const scrolled: string[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this.id);
    });
    const push = vi.spyOn(window.history, 'pushState');
    render(SectionNavHarness);
    await user.click(screen.getByRole('link', { name: 'Privacy' }));
    expect(scrolled).toEqual(['privacy']);
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?x=1&section=privacy');
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'aria-current',
      'location',
    );
  });

  it('hands the push to onpush when the page owns navigation (SvelteKit)', async () => {
    const user = userEvent.setup();
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const push = vi.spyOn(window.history, 'pushState');
    const onpush = vi.fn();
    render(SectionNavHarness, { onpush });
    await user.click(screen.getByRole('link', { name: 'Logging' }));
    expect(onpush).toHaveBeenCalledWith('logging');
    expect(push).not.toHaveBeenCalled();
  });

  it('scroll-spy: scrolling to another section REPLACES the URL (no history entry)', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    render(SectionNavHarness);
    placeSections({ traffic: [-500, -100], privacy: [10, 300], logging: [320, 700] });
    document.dispatchEvent(new Event('scroll'));
    await tick();
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    expect(replace).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?x=1&section=privacy');
    expect(push).not.toHaveBeenCalled();
  });

  it('does not rewrite the URL when the visible section did not change', () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    render(SectionNavHarness);
    placeSections({ traffic: [0, 300], privacy: [320, 600], logging: [620, 900] });
    document.dispatchEvent(new Event('scroll'));
    expect(replace).not.toHaveBeenCalled();
  });

  it('a deep link is not overridden by the scroll its own jump causes', () => {
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const onreplace = vi.fn();
    render(SectionNavHarness, { active: 'logging', onreplace });
    // A short page cannot bring the last section to the top, so the spy would pick an earlier one.
    placeSections({ traffic: [-500, -100], privacy: [-90, -10], logging: [120, 400] });
    document.dispatchEvent(new Event('scroll'));
    expect(onreplace).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Logging' })).toHaveAttribute(
      'aria-current',
      'location',
    );
  });

  it('uses onreplace when given', () => {
    const onreplace = vi.fn();
    render(SectionNavHarness, { onreplace });
    placeSections({ traffic: [-500, -100], privacy: [-90, -10], logging: [10, 400] });
    document.dispatchEvent(new Event('scroll'));
    expect(onreplace).toHaveBeenCalledWith('logging');
  });
});
