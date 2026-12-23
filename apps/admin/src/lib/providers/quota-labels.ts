// Names for plans, quota windows and limits, in the active language. The main account list and
// the upstream-usage card both read these, so "7d · Opus" or "Weekly" is spelled one way.
type Translate = (key: string, values?: Record<string, string | number>) => string;

interface LabelledWindow {
  key: string;
  windowMinutes?: number | null;
  limitName?: string | null;
  limitId?: string | null;
}

export function planLabel(plan: string): string {
  return plan
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(' ');
}

export function titleFromSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) =>
      part.length <= 3 ? part.toUpperCase() : `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`,
    )
    .join(' ');
}

export function quotaLabels(t: Translate) {
  // The quota duration is authoritative; the primary/secondary key is only a neutral fallback
  // when no duration is reported (Codex plan shapes are not stable).
  function durationWindowLabel(windowMinutes: number | null | undefined): string | null {
    if (windowMinutes == null || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return null;
    if (windowMinutes === 300) return '5h';
    if (windowMinutes === 10_080) return t('Weekly');
    if (windowMinutes % 1_440 === 0) return `${windowMinutes / 1_440}d`;
    if (windowMinutes % 60 === 0) return `${windowMinutes / 60}h`;
    return `${windowMinutes}m`;
  }

  function windowLabel(key: string, windowMinutes: number | null | undefined = null): string {
    const durationLabel = durationWindowLabel(windowMinutes);
    if (
      durationLabel &&
      (key === 'primary' ||
        key === 'secondary' ||
        key.endsWith('-primary') ||
        key.endsWith('-secondary'))
    ) {
      return durationLabel;
    }
    const map: Record<string, string> = {
      '5h': '5h',
      '7d': '7d',
      '7d-opus': '7d · Opus',
      '7d-sonnet': '7d · Sonnet',
      '7d-fable': '7d · Fable',
      primary: t('Primary'),
      secondary: t('Secondary'),
    };
    if (map[key]) return map[key];
    if (key.endsWith('-primary')) return t('Primary');
    if (key.endsWith('-secondary')) return t('Secondary');
    if (key.startsWith('7d-')) return `7d · ${titleFromSlug(key.slice(3))}`;
    return key;
  }

  function quotaWindowLabel(window: LabelledWindow): string {
    const base = windowLabel(window.key, window.windowMinutes);
    const scope =
      window.limitName?.trim() ||
      (window.limitId && window.limitId !== 'codex' ? titleFromSlug(window.limitId) : null);
    return scope ? `${scope} · ${base}` : base;
  }

  function rateLimitReachedLabel(type: string | null | undefined): string | null {
    switch (type) {
      case 'rate_limit_reached':
        return t('Rate limit reached');
      case 'workspace_owner_credits_depleted':
      case 'workspace_member_credits_depleted':
        return t('Workspace credits depleted');
      case 'workspace_owner_usage_limit_reached':
      case 'workspace_member_usage_limit_reached':
        return t('Workspace usage limit reached');
      default:
        return null;
    }
  }

  return { windowLabel, quotaWindowLabel, rateLimitReachedLabel };
}
