// The status words of an account, decided once for the main list and the upstream-usage card:
// the same account state reads the same in both, with the same colour and the same group.
import type { StatusGroup } from '../../routes/providers/account-list';

export type Tone = 'ok' | 'warning' | 'error' | 'neutral';
type Translate = (key: string) => string;
export interface AccountStatus {
  tone: Tone;
  label: string;
  group: StatusGroup;
}

export function subscriptionStatus(
  t: Translate,
  account: {
    healthy: boolean;
    schedulable: boolean;
    /** Parked by a usage limit right now. */
    limited: boolean;
    /** The account keeps spending its credits while limited. */
    spendsCreditsWhenLimited?: boolean;
  },
): AccountStatus {
  if (!account.healthy) return { tone: 'error', label: t('Needs sign-in'), group: 'attention' };
  if (account.limited) {
    return account.spendsCreditsWhenLimited
      ? { tone: 'warning', label: t('Limited · using credits'), group: 'attention' }
      : { tone: 'error', label: t('Rate limited'), group: 'attention' };
  }
  if (!account.schedulable) return { tone: 'neutral', label: t('Paused'), group: 'paused' };
  return { tone: 'ok', label: t('Normal'), group: 'ok' };
}

export function keyAccountStatus(
  t: Translate,
  account: { enabled: boolean; state: 'ready' | 'cooldown' | 'quota_exhausted' | 'invalid' },
): AccountStatus {
  if (!account.enabled) return { tone: 'neutral', label: t('Paused'), group: 'paused' };
  switch (account.state) {
    case 'ready':
      return { tone: 'ok', label: t('Normal'), group: 'ok' };
    case 'cooldown':
      return { tone: 'warning', label: t('Rate limited'), group: 'attention' };
    case 'quota_exhausted':
      return { tone: 'warning', label: t('Quota exhausted'), group: 'attention' };
    case 'invalid':
      return { tone: 'error', label: t('Key not working'), group: 'attention' };
  }
}
