import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import UserMenu from './UserMenu.svelte';

vi.mock('$lib/api/gateway.js', () => ({
  getVersion: () => Promise.reject(new Error('offline')),
}));
vi.mock('$lib/api/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./../api/github.js')>();
  return { ...actual, getStarCount: () => Promise.resolve(null) };
});

describe('UserMenu', () => {
  it('is one button that opens the account menu with language, privacy, version/GitHub and sign out', async () => {
    const user = userEvent.setup();
    render(UserMenu);
    const button = screen.getByRole('button', { name: 'Account menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    const menu = screen.getByRole('dialog', { name: 'Account menu' });
    expect(menu.parentElement).toBe(document.body);
    expect(screen.getByRole('radiogroup', { name: 'Language' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Privacy mode' })).toBeInTheDocument();
    expect(screen.getByTestId('github-link')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('closes with Escape and gives focus back to the button', async () => {
    const user = userEvent.setup();
    render(UserMenu);
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account menu' })).toHaveFocus();
  });
});
