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

  it('keeps the row density unless asked for inline (dense data views)', () => {
    render(DisclosureHarness);
    expect(screen.getByTestId('disc')).toHaveAttribute('data-density', 'row');
    expect(screen.getByRole('button', { name: /Raw events/ })).toHaveClass('min-h-11');
  });

  it('inline density has no divider rule and no 44px row, but is still a real button', () => {
    render(DisclosureHarness, { density: 'inline', initialOpen: true });
    const root = screen.getByTestId('disc');
    expect(root).toHaveAttribute('data-density', 'inline');
    expect(root.getAttribute('class') ?? '').not.toContain('border-y');
    const button = screen.getByRole('button', { name: /Raw events/ });
    expect(button).not.toHaveClass('min-h-11');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('disc-body')).toBeInTheDocument();
  });

  it('renders a rich header snippet inside the header button instead of the plain label', async () => {
    const user = userEvent.setup();
    render(DisclosureHarness, { rich: true });
    const button = screen.getByRole('button', { name: /#4 content Hi/ });
    expect(button).toContainElement(screen.getByTestId('disc-header'));
    expect(screen.queryByText('Raw events')).toBeNull();
    await user.click(button);
    expect(screen.getByTestId('disc-body')).toBeInTheDocument();
  });

  it('can name its header button for tests (triggerTestid) without touching the wrapper', () => {
    render(DisclosureHarness, { triggerTestid: 'disc-trigger' });
    const trigger = screen.getByTestId('disc-trigger');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('disc')).not.toBe(trigger);
  });
});
