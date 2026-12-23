import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FactGridHarness from './test/FactGridHarness.svelte';

afterEach(() => vi.restoreAllMocks());

describe('FactGrid', () => {
  it('is the one label/value implementation: label left, value right, in a description list', () => {
    render(FactGridHarness);
    const grid = screen.getByTestId('facts-under-test');
    expect(grid).toHaveAttribute('data-ui', 'fact-grid');
    expect(grid.tagName).toBe('DL');
    const fact = screen.getByTestId('fact-model');
    expect(within(fact).getByText('Model').tagName).toBe('DT');
    expect(within(fact).getByText('Model')).toHaveClass('fact-label');
    expect(within(fact).getByText('gpt-6.3-astra').closest('dd')).toHaveClass('fact-value');
  });

  it('omits facts with an empty value (null, undefined, empty string) but keeps 0', () => {
    render(FactGridHarness);
    expect(screen.queryByText('Empty')).toBeNull();
    expect(screen.queryByText('Missing')).toBeNull();
    expect(screen.getByTestId('fact-zero')).toHaveTextContent('0');
  });

  it('renders nothing when every fact is empty', () => {
    render(FactGridHarness, {
      items: [
        { label: 'A', value: null },
        { label: 'B', value: '' },
      ],
    });
    expect(screen.queryByTestId('facts-under-test')).toBeNull();
  });

  it('a content snippet counts as a value', () => {
    render(FactGridHarness, { items: [{ label: 'Rich', withContent: true }] });
    expect(screen.getByTestId('rich')).toBeInTheDocument();
  });

  it('layout=rows is marked for the single-column hairline variant', () => {
    render(FactGridHarness, { layout: 'rows' });
    expect(screen.getByTestId('facts-under-test')).toHaveAttribute('data-layout', 'rows');
  });

  it('alignLabels gives every row the same label column, so all values start at one x', () => {
    render(FactGridHarness, { alignLabels: true });
    expect(screen.getByTestId('facts-under-test')).toHaveAttribute('data-labels', 'aligned');
  });

  it('by default each row sizes its own label column', () => {
    render(FactGridHarness);
    expect(screen.getByTestId('facts-under-test')).not.toHaveAttribute('data-labels');
  });

  it('sets the column minimum as a custom property so 1440 gets 3-4 columns', () => {
    render(FactGridHarness, { min: '15rem' });
    expect(screen.getByTestId('facts-under-test').getAttribute('style')).toContain(
      '--fact-min: 15rem',
    );
  });

  it('shortens a long mono identifier and keeps the whole value in title', () => {
    const id = 'fcd01c81-1bff-40cc-9d3a-aa11bb22cc33';
    render(FactGridHarness, {
      items: [{ label: 'Trace', value: id, mono: true, testid: 'fact-id' }],
    });
    const value = screen.getByTestId('fact-id').querySelector('dd [title]') as HTMLElement;
    expect(value).toHaveAttribute('title', id);
    expect(value.textContent).toBe('fcd01c81-1bf…cc33');
    expect(value.textContent?.length).toBeLessThan(id.length);
    expect(value).toHaveClass('font-mono');
  });

  it('does not shorten a short mono value', () => {
    render(FactGridHarness, {
      items: [{ label: 'Key', value: 'helm_live_7SLV', mono: true, testid: 'fact-key' }],
    });
    expect(screen.getByTestId('fact-key')).toHaveTextContent('helm_live_7SLV');
  });

  it('links a value that has an href', () => {
    render(FactGridHarness, { items: [{ label: 'Key', value: 'Lukin', href: '/keys/k1' }] });
    expect(screen.getByRole('link', { name: 'Lukin' })).toHaveAttribute('href', '/keys/k1');
  });

  it('copy puts the full value on the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const id = 'fcd01c81-1bff-40cc-9d3a-aa11bb22cc33';
    render(FactGridHarness, { items: [{ label: 'Trace', value: id, mono: true, copy: true }] });
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(id);
  });

  it('puts valueTestid on the link, or on the plain text when there is no link', () => {
    render(FactGridHarness, {
      items: [
        { label: 'Key', value: 'Lukin', href: '/keys/k1', valueTestid: 'link-key' },
        { label: 'Lane', value: 'gpt-astra', valueTestid: 'link-lane' },
      ],
    });
    expect(screen.getByTestId('link-key').tagName).toBe('A');
    expect(screen.getByTestId('link-key')).toHaveAttribute('href', '/keys/k1');
    expect(screen.getByTestId('link-lane').tagName).toBe('SPAN');
  });

  it('a `whole` value (a model name) is never shortened and may only wrap after a slash', () => {
    const model = 'anthropic/claude-opus-5-5-20261101';
    render(FactGridHarness, {
      items: [{ label: 'Served model', value: model, mono: true, whole: true, testid: 'fact-m' }],
    });
    const value = screen.getByTestId('fact-m').querySelector('dd span') as HTMLElement;
    expect(value.textContent).toBe(model);
    expect(value).not.toHaveAttribute('title');
    // one break opportunity, right after the slash and nowhere else
    expect(value.querySelectorAll('wbr')).toHaveLength(1);
    const texts = [...value.childNodes].filter((n) => n.nodeType === 3 || n.nodeName === 'WBR');
    const marked = texts.map((n) => (n.nodeName === 'WBR' ? '|' : n.textContent)).join('');
    expect(marked).toBe('anthropic/|claude-opus-5-5-20261101');
  });

  it('`shorten` shortens a long link text that is not mono, keeps the full text in title, and copies it', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const id = 'ca41bc18-cf05-4e9b-bc9c-0123456789ab';
    render(FactGridHarness, {
      items: [
        {
          label: 'Session',
          value: id,
          href: '/requests?session_ref=x',
          shorten: true,
          copy: true,
          valueTestid: 'link-session',
        },
      ],
    });
    const link = screen.getByTestId('link-session');
    expect(link.textContent).toBe('ca41bc18-cf0…89ab');
    expect(link).toHaveAttribute('title', id);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(id);
  });

  it('`emphasis` marks the row so the total can stand out', () => {
    render(FactGridHarness, {
      items: [
        { label: 'Routing', value: '$0.1', testid: 'fact-a' },
        { label: 'Total', value: '$0.3', emphasis: true, testid: 'fact-b' },
      ],
    });
    expect(screen.getByTestId('fact-b')).toHaveAttribute('data-emphasis', 'true');
    expect(screen.getByTestId('fact-a')).not.toHaveAttribute('data-emphasis');
  });
});
