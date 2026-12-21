import { render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PanelHarness from './test/PanelHarness.svelte';

afterEach(() => vi.restoreAllMocks());

describe('Panel', () => {
  it('is the one box: data-ui=panel with the frame border and the panel padding token', () => {
    render(PanelHarness);
    const panel = screen.getByTestId('panel-under-test');
    expect(panel).toHaveAttribute('data-ui', 'panel');
    expect(panel).toHaveClass('border', 'border-border-frame', 'bg-surface');
    expect(panel.getAttribute('class')).toContain('p-(--space-panel)');
    expect(screen.getByTestId('panel-child')).toBeInTheDocument();
  });

  it('padding="none" leaves the padding to the content (tables own their edges)', () => {
    render(PanelHarness, { padding: 'none' });
    expect(screen.getByTestId('panel-under-test').getAttribute('class')).not.toContain(
      '--space-panel',
    );
  });

  it('exposes the tone for status panels', () => {
    render(PanelHarness, { tone: 'warn' });
    expect(screen.getByTestId('panel-under-test')).toHaveAttribute('data-tone', 'warn');
  });

  it('renders an anchor when href is given', () => {
    render(PanelHarness, { href: '/keys/1' });
    const panel = screen.getByTestId('panel-under-test');
    expect(panel.tagName).toBe('A');
    expect(panel).toHaveAttribute('href', '/keys/1');
  });

  it('warns once when panels are nested (a panel is never nestable)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(PanelHarness, { nested: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/Panel.*nest/i);
  });

  it('stays silent for a single panel', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(PanelHarness);
    expect(warn).not.toHaveBeenCalled();
  });
});
