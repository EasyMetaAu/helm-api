import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CodeBlock from './CodeBlock.svelte';

const base = { code: 'export A=1', copyLabel: 'Copy', copiedLabel: 'Copied' };

function stubClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

describe('CodeBlock', () => {
  afterEach(() => stubClipboard(undefined));

  it('renders the framed block: caption, Copy button and the code in a <pre> carrying the testid', () => {
    render(CodeBlock, { ...base, label: 'claude', testid: 'snippet-claude' });
    const pre = screen.getByTestId('snippet-claude');
    expect(pre.tagName).toBe('PRE');
    expect(pre).toHaveTextContent('export A=1');
    expect(screen.getByText('claude')).not.toHaveClass('font-mono');
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveClass('btn-primary-sm');
    expect(pre.closest('[data-ui="code-block"]')).toHaveClass('border-border-frame');
  });

  it('copies the code and flips the button to the copied label', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    const oncopy = vi.fn();
    render(CodeBlock, { ...base, oncopy });
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledWith('export A=1');
    expect(oncopy).toHaveBeenCalledWith(true);
  });

  it('copies copyText instead of the displayed code when given (the shown key is masked)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    render(CodeBlock, { ...base, code: 'key=helm_abc…xyz', copyText: 'key=helm_abcdefxyz' });
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('key=helm_abcdefxyz'));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('reports a rejected clipboard write as oncopy(false), stays on Copy and does not throw', async () => {
    stubClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    const oncopy = vi.fn();
    render(CodeBlock, { ...base, oncopy });
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(oncopy).toHaveBeenCalledWith(false));
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('reports oncopy(false) and never claims success when the Clipboard API is missing', async () => {
    stubClipboard(undefined);
    const oncopy = vi.fn();
    render(CodeBlock, { ...base, oncopy });
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(oncopy).toHaveBeenCalledWith(false));
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('goes back to the copy label when the code changes', async () => {
    stubClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    const { rerender } = render(CodeBlock, base);
    await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
    await rerender({ ...base, code: 'export B=2' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument());
  });

  it('can wear the quiet secondary copy button', () => {
    render(CodeBlock, { code: 'x', copyLabel: 'Copy', copiedLabel: 'Copied', copyTone: 'secondary' });
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveClass('btn-secondary');
  });
});
