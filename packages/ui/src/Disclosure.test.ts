import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import DisclosureHarness from './test/DisclosureHarness.svelte';

describe('Disclosure', () => {
  it('is a closed button with aria-expanded=false and does not render its content', () => {
    render(DisclosureHarness);
    const button = screen.getByRole('button', { name: /Raw events/ });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('disc-body')).toBeNull();
  });

  it('opens on click, wires aria-controls to the region and writes bind:open back', async () => {
    const user = userEvent.setup();
    render(DisclosureHarness);
    const button = screen.getByRole('button', { name: /Raw events/ });
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('disc-body')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: /Raw events/ });
    expect(button.getAttribute('aria-controls')).toBe(region.id);
    expect(screen.getByTestId('bound')).toHaveTextContent('open');
    await user.click(button);
    expect(screen.queryByTestId('disc-body')).toBeNull();
    expect(screen.getByTestId('bound')).toHaveTextContent('closed');
  });

  it('toggles with the keyboard (Enter and Space on the focused header)', async () => {
    const user = userEvent.setup();
    render(DisclosureHarness);
    const button = screen.getByRole('button', { name: /Raw events/ });
    button.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard(' ');
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the count / summary on the right of the header and can start open', () => {
    render(DisclosureHarness, { initialOpen: true, summary: '14 events' });
    expect(screen.getByTestId('disc')).toHaveTextContent('14 events');
    expect(screen.getByTestId('disc-body')).toBeInTheDocument();
  });

  it('draws a chevron icon instead of the browser triangle and has no <details>', () => {
    const { container } = render(DisclosureHarness);
    expect(container.querySelector('details')).toBeNull();
    expect(container.querySelector('summary')).toBeNull();
    expect(screen.getByRole('button', { name: /Raw events/ }).querySelector('svg')).not.toBeNull();
  });

  it('is data-ui=disclosure and records its kind (raw, log, advanced or long)', () => {
    const { rerender } = render(DisclosureHarness, { kind: 'log' });
    const root = screen.getByTestId('disc');
    expect(root).toHaveAttribute('data-ui', 'disclosure');
    expect(root).toHaveAttribute('data-kind', 'log');
    rerender({ kind: 'advanced' });
    expect(root).toHaveAttribute('data-kind', 'advanced');
  });

  it('is a flat full-width row: hairline dividers, no rounded box', () => {
    render(DisclosureHarness);
    const cls = screen.getByTestId('disc').getAttribute('class') ?? '';
    expect(cls).toContain('border-border-hair');
    expect(cls).not.toMatch(/\brounded/);
  });

  it('tints an error body with the danger tokens', () => {
    render(DisclosureHarness, { tone: 'danger' });
    expect(screen.getByRole('button', { name: /Raw events/ })).toHaveClass('text-danger-fg');
  });

  it('can name its header button for tests (triggerTestid) without touching the wrapper', () => {
    render(DisclosureHarness, { triggerTestid: 'disc-trigger' });
    const trigger = screen.getByTestId('disc-trigger');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('disc')).not.toBe(trigger);
  });
});
