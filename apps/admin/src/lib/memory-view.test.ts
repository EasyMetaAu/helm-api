import { describe, expect, it } from 'vitest';
import {
  MCP_TABS,
  memorySearch,
  parseMemoryQuery,
  parseScopeId,
  pickerMode,
  scopeId,
  scopeParts,
  scopePath,
  type MemoryQuery,
} from './memory-view.js';

const scope = { accountId: 'acct', projectId: 'proj-a', resourceId: null, threadId: null };

const NO_FILTER = {
  search: '',
  status: 'active',
  add: false,
  fact: null,
  keys: 'on',
  mcp: null,
} as const;

describe('the keys list filter (?keys=)', () => {
  it('defaults to the keys that have memory on and reads ?keys=all', () => {
    expect(parseMemoryQuery(new URLSearchParams('')).keys).toBe('on');
    expect(parseMemoryQuery(new URLSearchParams('keys=all')).keys).toBe('all');
    expect(parseMemoryQuery(new URLSearchParams('keys=nonsense')).keys).toBe('on');
  });

  it('writes ?keys=all on the list only, and nothing for the default', () => {
    const base = parseMemoryQuery(new URLSearchParams(''));
    expect(memorySearch({ ...base, keys: 'all' })).toBe('keys=all');
    expect(memorySearch({ ...base, keys: 'on' })).toBe('');
    const record = parseMemoryQuery(new URLSearchParams('key=k1'));
    expect(memorySearch({ ...record, keys: 'all' })).toBe('key=k1');
  });
});

describe('the MCP guide in the URL (?mcp=<tab>)', () => {
  it('reads a known tab; an unknown or empty value still opens the guide, on the first tab', () => {
    expect(parseMemoryQuery(new URLSearchParams('mcp=claude')).mcp).toBe('claude');
    expect(parseMemoryQuery(new URLSearchParams('mcp=chatgpt')).mcp).toBe('chatgpt');
    expect(parseMemoryQuery(new URLSearchParams('mcp=other')).mcp).toBe('chatgpt');
    expect(parseMemoryQuery(new URLSearchParams('mcp=zzz')).mcp).toBe('chatgpt');
    expect(parseMemoryQuery(new URLSearchParams('mcp=')).mcp).toBe('chatgpt');
    expect(parseMemoryQuery(new URLSearchParams('')).mcp).toBeNull();
  });

  it('lists the tabs in the order the guide shows them', () => {
    expect([...MCP_TABS]).toEqual(['chatgpt', 'claude', 'codex', 'json', 'curl']);
  });

  it('writes the tab on the list, together with ?keys=all, and never on a record', () => {
    const base = parseMemoryQuery(new URLSearchParams(''));
    expect(memorySearch({ ...base, mcp: 'codex' })).toBe('mcp=codex');
    expect(memorySearch({ ...base, keys: 'all', mcp: 'json' })).toBe('keys=all&mcp=json');
    const record = parseMemoryQuery(new URLSearchParams('key=k1&mcp=json'));
    expect(record.mcp).toBeNull();
  });
});

describe('parseMemoryQuery', () => {
  it('opens the list on the Scope tab when the URL carries no state', () => {
    expect(parseMemoryQuery(new URLSearchParams(''))).toEqual({
      tab: 'scope',
      scope: null,
      key: null,
      ...NO_FILTER,
    });
  });

  it('reads the Key tab of the list (?tab=key)', () => {
    expect(parseMemoryQuery(new URLSearchParams('tab=key'))).toEqual({
      tab: 'key',
      scope: null,
      key: null,
      ...NO_FILTER,
    });
  });

  it('still reads the old ?view=key link as the Key tab', () => {
    expect(parseMemoryQuery(new URLSearchParams('view=key')).tab).toBe('key');
  });

  it('reads a key record (?key=<id>), the link a key detail page has always used', () => {
    expect(parseMemoryQuery(new URLSearchParams('key=k1'))).toEqual({
      tab: 'key',
      scope: null,
      key: 'k1',
      ...NO_FILTER,
    });
    // The old two-part form opens the same record.
    expect(parseMemoryQuery(new URLSearchParams('view=key&key=k1')).key).toBe('k1');
  });

  it('reads a scope record and maps empty levels to null', () => {
    expect(parseMemoryQuery(new URLSearchParams('scope=acct%7Cproj-a%7C%7C'))).toEqual({
      tab: 'scope',
      scope,
      key: null,
      ...NO_FILTER,
    });
  });

  it('reads the search text and the status filter of a record', () => {
    const query = parseMemoryQuery(
      new URLSearchParams('scope=acct%7Cproj-a%7C%7C&q=blue%20cat&status=archived'),
    );
    expect(query.search).toBe('blue cat');
    expect(query.status).toBe('archived');
  });

  it('reads the open dialog of a record: ?add=1 (new fact) or ?fact=<id> (edit one)', () => {
    const add = parseMemoryQuery(new URLSearchParams('scope=acct%7Cproj-a%7C%7C&add=1'));
    expect(add.add).toBe(true);
    expect(add.fact).toBeNull();
    const edit = parseMemoryQuery(new URLSearchParams('key=k1&fact=f-1&add=1'));
    expect(edit.fact).toBe('f-1');
    // Edit wins over add.
    expect(edit.add).toBe(false);
  });

  it('ignores a dialog param on the list (there is no record to open it on)', () => {
    const list = parseMemoryQuery(new URLSearchParams('add=1&fact=f-1'));
    expect(list.add).toBe(false);
    expect(list.fact).toBeNull();
  });

  it('falls back to Active for an unknown status and trims the search', () => {
    const query = parseMemoryQuery(
      new URLSearchParams('scope=acct%7Cp%7C%7C&q=%20x%20&status=nope'),
    );
    expect(query.status).toBe('active');
    expect(query.search).toBe('x');
  });

  it('ignores a malformed scope (no account) and an unknown tab', () => {
    expect(parseMemoryQuery(new URLSearchParams('tab=nope&scope=%7Cproj-a%7C%7C'))).toEqual({
      tab: 'scope',
      scope: null,
      key: null,
      ...NO_FILTER,
    });
  });
});

describe('memorySearch', () => {
  const list = (over: Partial<MemoryQuery> = {}): MemoryQuery => ({
    tab: 'scope',
    scope: null,
    key: null,
    ...NO_FILTER,
    ...over,
  });

  it('is empty for the list on the Scope tab', () => {
    expect(memorySearch(list())).toBe('');
  });

  it('writes the Key tab as ?tab=key', () => {
    expect(memorySearch(list({ tab: 'key' }))).toBe('tab=key');
  });

  it('writes a scope record and a key record, one level only', () => {
    expect(memorySearch(list({ scope }))).toBe('scope=acct%7Cproj-a%7C%7C');
    expect(memorySearch(list({ tab: 'key', key: 'k1' }))).toBe('key=k1');
    // A key wins over a scope that belongs to the other tab; the tab is implied by the record.
    expect(memorySearch(list({ tab: 'key', scope, key: 'k1' }))).toBe('key=k1');
  });

  it('writes the filters only for a record, and the default status not at all', () => {
    expect(memorySearch(list({ scope, search: 'blue', status: 'archived' }))).toBe(
      'scope=acct%7Cproj-a%7C%7C&q=blue&status=archived',
    );
    expect(memorySearch(list({ scope, search: '  ' }))).toBe('scope=acct%7Cproj-a%7C%7C');
    expect(memorySearch(list({ search: 'blue', status: 'all' }))).toBe('');
  });

  it('writes an open dialog (?add=1 or ?fact=<id>) only for a record', () => {
    expect(memorySearch(list({ scope, add: true }))).toBe('scope=acct%7Cproj-a%7C%7C&add=1');
    expect(memorySearch(list({ scope, fact: 'f 1' }))).toBe('scope=acct%7Cproj-a%7C%7C&fact=f+1');
    // Editing wins over adding: one dialog at a time.
    expect(memorySearch(list({ scope, add: true, fact: 'f1' }))).toBe(
      'scope=acct%7Cproj-a%7C%7C&fact=f1',
    );
    expect(memorySearch(list({ add: true, fact: 'f1' }))).toBe('');
  });

  it('round-trips every level through parse -> search -> parse', () => {
    const queries: MemoryQuery[] = [
      list({ scope, add: true }),
      list({ scope, fact: 'f 1/x', status: 'all', search: 'blue' }),
      list(),
      list({ tab: 'key' }),
      list({ tab: 'key', key: 'k 1/x' }),
      list({
        scope: { accountId: 'a|b', projectId: 'p c', resourceId: 'r/1', threadId: null },
        search: 'blue & green',
        status: 'superseded',
      }),
    ];
    for (const query of queries) {
      const back = parseMemoryQuery(new URLSearchParams(memorySearch(query)));
      expect(back).toEqual(query);
    }
  });
});

describe('scopeParts / scopePath', () => {
  it('lists only the levels a scope has, in project / resource / thread order', () => {
    expect(scopeParts({ accountId: 'a', projectId: 'p', resourceId: null, threadId: 't' })).toEqual(
      [
        { kind: 'project', value: 'p' },
        { kind: 'thread', value: 't' },
      ],
    );
    expect(
      scopeParts({ accountId: 'a', projectId: null, resourceId: null, threadId: null }),
    ).toEqual([]);
  });

  it('joins the present levels without placeholder dashes', () => {
    expect(scopePath({ accountId: 'a', projectId: 'ww', resourceId: 'repo', threadId: 'th' })).toBe(
      'ww · repo · th',
    );
    const onlyProject = scopePath({
      accountId: 'a',
      projectId: 'agentcrew',
      resourceId: null,
      threadId: null,
    });
    expect(onlyProject).toBe('agentcrew');
    expect(onlyProject).not.toContain('—');
  });

  it('is empty for an account-wide scope (the caller shows "Whole account")', () => {
    expect(scopePath({ accountId: 'a', projectId: null, resourceId: null, threadId: null })).toBe(
      '',
    );
  });
});

describe('scopeId', () => {
  it('round-trips a scope through one string (the picker option value)', () => {
    const s = { accountId: 'a|b', projectId: 'p c', resourceId: null, threadId: 't' };
    expect(parseScopeId(scopeId(s))).toEqual(s);
  });

  it('gives different scopes different ids and rejects a malformed id', () => {
    expect(scopeId(scope)).not.toBe(scopeId({ ...scope, projectId: 'proj-b' }));
    expect(parseScopeId('nope')).toBeNull();
  });
});

describe('pickerMode', () => {
  it('shows a few items as pills and many as a searchable select', () => {
    expect(pickerMode(1)).toBe('pills');
    expect(pickerMode(6)).toBe('pills');
    expect(pickerMode(7)).toBe('select');
    expect(pickerMode(200)).toBe('select');
  });
});
