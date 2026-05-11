import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  buildPermissionHint,
  detectAtContext,
  detectSlashContext,
  escapeAttr,
  escapeHtml,
  filterCommands,
  filterFiles,
  humanAgo,
  isPermissionDenial,
  isToolUseError,
  newId,
  parsePermissionDenial,
  parseSlashCommand,
  parseToolUseError,
  shortenPathForLabel,
  statusLabel,
  subscriptionLooksInconsistent,
  type SlashCommand,
} from '../../src/webview/utils';

describe('escapeHtml', () => {
  it('escapes the standard XSS-relevant chars', () => {
    expect(escapeHtml('<a href="x">"\'&</a>'))
      .toBe('&lt;a href=&quot;x&quot;&gt;&quot;&#39;&amp;&lt;/a&gt;');
  });
  it('coerces non-strings to strings', () => {
    expect(escapeHtml(42)).toBe('42');
    expect(escapeHtml(null)).toBe('null');
  });
});

describe('escapeAttr', () => {
  it('also escapes backticks', () => {
    expect(escapeAttr('a`b')).toBe('a&#96;b');
  });
});

describe('newId', () => {
  it('returns a stable shape', () => {
    const id = newId();
    expect(id).toMatch(/^m-\d+-[a-z0-9]{1,5}$/);
  });
  it('respects a custom prefix', () => {
    expect(newId('a')).toMatch(/^a-\d+-/);
  });
  it('returns distinct ids on consecutive calls', () => {
    const ids = new Set([newId(), newId(), newId(), newId()]);
    expect(ids.size).toBe(4);
  });
});

describe('humanAgo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('returns "just now" for sub-minute deltas', () => {
    expect(humanAgo(Date.now() - 30_000)).toBe('just now');
  });
  it('formats minutes / hours / days / months / years correctly', () => {
    const now = Date.now();
    expect(humanAgo(now - 5 * 60 * 1000)).toBe('5 min ago');
    expect(humanAgo(now - 2 * 60 * 60 * 1000)).toBe('2 hours ago');
    expect(humanAgo(now - 1 * 60 * 60 * 1000)).toBe('1 hour ago');
    expect(humanAgo(now - 3 * 24 * 60 * 60 * 1000)).toBe('3 days ago');
    expect(humanAgo(now - 1 * 24 * 60 * 60 * 1000)).toBe('1 day ago');
    expect(humanAgo(now - 90 * 24 * 60 * 60 * 1000)).toBe('3 months ago');
    expect(humanAgo(now - 400 * 24 * 60 * 60 * 1000)).toBe('1 year ago');
  });
});

describe('subscriptionLooksInconsistent', () => {
  it('returns false when either input is missing — silent until both arrive', () => {
    expect(subscriptionLooksInconsistent(undefined, undefined)).toBe(false);
    expect(subscriptionLooksInconsistent('max', undefined)).toBe(false);
    expect(subscriptionLooksInconsistent(undefined, 'default_claude_max_5x')).toBe(false);
  });
  it('treats matching pairs as consistent (substring, case-insensitive)', () => {
    expect(subscriptionLooksInconsistent('max', 'default_claude_max_5x')).toBe(false);
    expect(subscriptionLooksInconsistent('max', 'default_claude_max_20x')).toBe(false);
    expect(subscriptionLooksInconsistent('pro', 'default_claude_pro')).toBe(false);
    expect(subscriptionLooksInconsistent('Max', 'DEFAULT_CLAUDE_MAX_5X')).toBe(false);
  });
  it('flags pairs where the plan name is missing from the tier — stale credentials', () => {
    // User upgraded to max but the credentials file still encodes pro-tier limits.
    expect(subscriptionLooksInconsistent('max', 'default_claude_pro')).toBe(true);
    expect(subscriptionLooksInconsistent('enterprise', 'default_claude_max_5x')).toBe(true);
  });
});

describe('isPermissionDenial', () => {
  it('matches the canonical denial message', () => {
    expect(isPermissionDenial(
      "Claude requested permissions to write to /foo/bar.txt, but you haven't granted it yet."
    )).toBe(true);
  });
  it('matches with curly apostrophe too', () => {
    expect(isPermissionDenial(
      'Claude requested permission to use Bash, but you haven’t granted it yet.'
    )).toBe(true);
  });
  it('rejects unrelated errors', () => {
    expect(isPermissionDenial('File not found')).toBe(false);
    expect(isPermissionDenial('')).toBe(false);
  });
  it('matches the compound-bash "requires approval" shape', () => {
    expect(isPermissionDenial(
      'This Bash command contains multiple operations. The following part requires approval: grep -v "grep -" ; ls /tmp'
    )).toBe(true);
  });
  it('matches the "sensitive file" variant (no haven\'t-granted tail)', () => {
    expect(isPermissionDenial(
      'Claude requested permissions to edit /home/me/.vscode/settings.json which is a sensitive file.'
    )).toBe(true);
  });
});

describe('parsePermissionDenial', () => {
  it('extracts action + target from a write denial', () => {
    const r = parsePermissionDenial(
      "Claude requested permissions to write to /home/foo/bar.txt, but you haven't granted it yet."
    );
    expect(r.action).toBe('write to');
    expect(r.target).toBe('/home/foo/bar.txt');
  });

  it('strips the "which is a sensitive file" explanation from the target', () => {
    const r = parsePermissionDenial(
      'Claude requested permissions to edit /home/me/.vscode/settings.json which is a sensitive file.'
    );
    expect(r.action).toBe('edit');
    expect(r.target).toBe('/home/me/.vscode/settings.json');
  });

  it('pulls the offending leg out of a compound-bash approval message', () => {
    const r = parsePermissionDenial(
      'This Bash command contains multiple operations. The following part requires approval: grep -v "grep -" ; echo done'
    );
    expect(r.action).toBe('run');
    expect(r.target).toBe('grep -v "grep -" ; echo done');
  });

  it('falls back gracefully when the pattern doesn\'t match', () => {
    const r = parsePermissionDenial('something different entirely');
    expect(r.action).toBe('');
    expect(r.target).toBe('something different entirely');
  });
});

describe('buildPermissionHint', () => {
  it('does not suggest the mode you are already on', () => {
    expect(buildPermissionHint('acceptEdits', 'write to')).not.toMatch(/Switch to "acceptEdits"/i);
    expect(buildPermissionHint('acceptEdits', 'write to')).not.toMatch(/Switch to "Edit automatically"/i);
  });
  it('recommends acceptEdits for edit-ish actions in default mode', () => {
    expect(buildPermissionHint('default', 'write to'))
      .toMatch(/Edit automatically/);
  });
  it('recommends bypass for non-edit actions in default mode', () => {
    expect(buildPermissionHint('default', 'use bash'))
      .toMatch(/Bypass all/);
  });
  it('warns about plan mode', () => {
    expect(buildPermissionHint('plan', 'anything')).toMatch(/Plan mode is active/);
  });
});

describe('detectSlashContext', () => {
  it('returns null when input does not start with /', () => {
    expect(detectSlashContext('hello', 5)).toBeNull();
    expect(detectSlashContext('', 0)).toBeNull();
    expect(detectSlashContext(' /clear', 7)).toBeNull();
  });

  it('returns the empty query right after typing /', () => {
    expect(detectSlashContext('/', 1)).toEqual({ query: '' });
  });

  it('returns the partial query as the user types the command name', () => {
    expect(detectSlashContext('/cl', 3)).toEqual({ query: 'cl' });
    expect(detectSlashContext('/clear', 6)).toEqual({ query: 'clear' });
  });

  it('returns the full slash word when cursor is in the middle of it', () => {
    // "/clear" with cursor at position 4 (before "ar") still gives query "clear"
    expect(detectSlashContext('/clear', 4)).toEqual({ query: 'clear' });
  });

  it('returns null once the cursor has moved past the first space', () => {
    expect(detectSlashContext('/title my new title', 10)).toBeNull();
    expect(detectSlashContext('/title my', 9)).toBeNull();
  });

  it('still returns the query if cursor is at the space (boundary)', () => {
    expect(detectSlashContext('/title hello', 6)).toEqual({ query: 'title' });
  });
});

describe('filterCommands', () => {
  const all: SlashCommand[] = [
    { name: 'clear', description: 'Clear conversation' },
    { name: 'compact', description: 'Compact context' },
    { name: 'context' },
    { name: 'cost' },
    { name: 'help' },
    { name: 'security-review' },
    { name: 'cool-thing' },
  ];

  it('returns everything (capped + sorted) for an empty query', () => {
    const out = filterCommands(all, '');
    expect(out.length).toBe(all.length);
    // Length-tiebreak then alphabetical: cost(4), help(4), clear(5), context(7), compact(7), cool-thing(10), security-review(15)
    expect(out[0].name).toBe('cost');
    expect(out[1].name).toBe('help');
  });

  it('matches by case-insensitive prefix', () => {
    expect(filterCommands(all, 'CL').map((c) => c.name)).toEqual(['clear']);
    expect(filterCommands(all, 'co').map((c) => c.name).sort()).toEqual(
      ['compact', 'context', 'cool-thing', 'cost'].sort(),
    );
  });

  it('returns empty when nothing matches', () => {
    expect(filterCommands(all, 'xyz')).toEqual([]);
  });

  it('caps the result at 12 rows', () => {
    const many: SlashCommand[] = Array.from({ length: 30 }, (_, i) => ({
      name: 'cmd' + i.toString().padStart(2, '0'),
    }));
    expect(filterCommands(many, 'cmd').length).toBe(12);
  });
});

describe('detectAtContext', () => {
  it('returns null when no @ is in input', () => {
    expect(detectAtContext('hello', 5)).toBeNull();
    expect(detectAtContext('', 0)).toBeNull();
  });

  it('detects @ at start of input', () => {
    expect(detectAtContext('@', 1)).toEqual({ query: '', at: 0 });
    expect(detectAtContext('@src', 4)).toEqual({ query: 'src', at: 0 });
    expect(detectAtContext('@src/foo.ts', 11)).toEqual({ query: 'src/foo.ts', at: 0 });
  });

  it('detects @ after whitespace', () => {
    expect(detectAtContext('look @src', 9)).toEqual({ query: 'src', at: 5 });
    expect(detectAtContext('a b @s', 6)).toEqual({ query: 's', at: 4 });
  });

  it('rejects @ that is NOT at a word boundary (e.g. inside an email)', () => {
    expect(detectAtContext('email@example.com', 17)).toBeNull();
    expect(detectAtContext('a@b', 3)).toBeNull();
  });

  it('returns null once cursor has crossed whitespace after the @', () => {
    expect(detectAtContext('@src ', 5)).toBeNull();
    expect(detectAtContext('@src foo', 8)).toBeNull();
  });

  it('handles cursor in the middle of an @-token', () => {
    // "@src/foo" cursor=4 → query is "src" (everything from @+1 up to cursor)
    expect(detectAtContext('@src/foo', 4)).toEqual({ query: 'src', at: 0 });
  });

  it('finds the most recent @ when there are multiple', () => {
    // "@a @b" cursor=5 → second @ wins
    expect(detectAtContext('@a @b', 5)).toEqual({ query: 'b', at: 3 });
  });
});

describe('filterFiles', () => {
  const files = [
    'README.md',
    'src/foo.ts',
    'src/bar.ts',
    'src/utils/foo-helper.ts',
    'lib/foo.js',
    'tests/foo.test.ts',
  ];

  it('returns first N files for empty query (capped)', () => {
    expect(filterFiles(files, '', 3)).toEqual(['README.md', 'src/foo.ts', 'src/bar.ts']);
  });

  it('ranks exact basename matches highest', () => {
    const out = filterFiles(files, 'foo.ts');
    expect(out[0]).toBe('src/foo.ts');
  });

  it('ranks basename starts-with above basename contains', () => {
    const out = filterFiles(files, 'foo');
    // src/foo.ts (basename starts-with) before src/utils/foo-helper.ts (also starts-with) before tests/foo.test.ts
    expect(out[0]).toBe('src/foo.ts');
    expect(out.includes('src/utils/foo-helper.ts')).toBe(true);
  });

  it('matches by full-path substring as last resort', () => {
    const out = filterFiles(files, 'tests');
    expect(out).toContain('tests/foo.test.ts');
  });

  it('returns empty when nothing matches', () => {
    expect(filterFiles(files, 'xyzzy')).toEqual([]);
  });

  it('caps results at the requested limit', () => {
    const many = Array.from({ length: 50 }, (_, i) => `src/file${i.toString().padStart(2, '0')}.ts`);
    expect(filterFiles(many, 'file').length).toBe(12);
    expect(filterFiles(many, 'file', 5).length).toBe(5);
  });

  it('is case-insensitive', () => {
    expect(filterFiles(files, 'README')).toContain('README.md');
    expect(filterFiles(files, 'readme')).toContain('README.md');
  });
});

describe('parseSlashCommand', () => {
  it('returns null for non-slash input', () => {
    expect(parseSlashCommand('hello')).toBeNull();
    expect(parseSlashCommand('')).toBeNull();
    expect(parseSlashCommand('  ')).toBeNull();
  });

  it('parses bare commands', () => {
    expect(parseSlashCommand('/clear')).toEqual({ command: 'clear', args: '' });
    expect(parseSlashCommand('/help')).toEqual({ command: 'help', args: '' });
  });

  it('parses commands with single-word args', () => {
    expect(parseSlashCommand('/title foo')).toEqual({ command: 'title', args: 'foo' });
  });

  it('preserves multi-word args verbatim', () => {
    expect(parseSlashCommand('/title my plan v2')).toEqual({
      command: 'title',
      args: 'my plan v2',
    });
  });

  it('trims surrounding whitespace and tolerates extra spaces', () => {
    expect(parseSlashCommand('  /clear  ')).toEqual({ command: 'clear', args: '' });
    expect(parseSlashCommand('/title    spaced   args')).toEqual({
      command: 'title',
      args: 'spaced   args',
    });
  });

  it('returns an empty command for a lone slash', () => {
    expect(parseSlashCommand('/')).toEqual({ command: '', args: '' });
  });
});

describe('isToolUseError', () => {
  it('matches the canonical wrapper', () => {
    expect(isToolUseError(
      "<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>"
    )).toBe(true);
  });
  it('matches with surrounding whitespace and case-insensitive tag', () => {
    expect(isToolUseError(
      "  <Tool_Use_Error>something went wrong</Tool_Use_Error>  "
    )).toBe(true);
  });
  it('rejects unrelated text', () => {
    expect(isToolUseError('plain error message')).toBe(false);
    expect(isToolUseError('')).toBe(false);
    expect(isToolUseError(null as any)).toBe(false);
  });
  it('does not match a half-open tag', () => {
    expect(isToolUseError('<tool_use_error>oops')).toBe(false);
  });
});

describe('parseToolUseError', () => {
  it('extracts the inner message and classifies read-first', () => {
    const r = parseToolUseError(
      "<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>"
    );
    expect(r.kind).toBe('read-first');
    expect(r.message).toBe('File has not been read yet. Read it first before writing to it.');
  });

  it('classifies unknown for other inner messages', () => {
    const r = parseToolUseError("<tool_use_error>Bash exited with code 1</tool_use_error>");
    expect(r.kind).toBe('unknown');
    expect(r.message).toBe('Bash exited with code 1');
  });

  it('falls back to the raw input when the wrapper is absent', () => {
    const r = parseToolUseError("plain error string");
    expect(r.kind).toBe('unknown');
    expect(r.message).toBe('plain error string');
  });

  it('handles empty input', () => {
    const r = parseToolUseError("");
    expect(r.kind).toBe('unknown');
    expect(r.message).toBe('');
  });
});

describe('shortenPathForLabel', () => {
  it('passes through paths under the limit', () => {
    expect(shortenPathForLabel('/home/me/foo.ts')).toBe('/home/me/foo.ts');
  });

  it('returns empty for empty input', () => {
    expect(shortenPathForLabel('')).toBe('');
  });

  it('keeps the basename when the path is long', () => {
    const long = '/home/mcamargo/vozitel/crm/docker/asterisk/etc/extensions.conf';
    const out = shortenPathForLabel(long);
    expect(out.startsWith('…/')).toBe(true);
    expect(out.endsWith('/extensions.conf')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(60);
  });

  it('respects a custom max', () => {
    const long = '/a/b/c/d/e/f/g/h/i/j.ts';
    const out = shortenPathForLabel(long, 12);
    expect(out.length).toBeLessThanOrEqual(12);
    expect(out.endsWith('/j.ts')).toBe(true);
  });

  it('falls back to a tail truncation when the basename itself overflows', () => {
    const out = shortenPathForLabel('a-very-long-single-segment-with-no-slashes.txt', 20);
    expect(out.startsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(20);
  });
});

describe('statusLabel', () => {
  it.each([
    ['thinking', 'thinking…'],
    ['waiting', 'waiting for your input'],
    ['done', 'done'],
    ['error', 'error'],
    ['idle', 'idle'],
    [undefined, 'idle'],
    ['anything-else', 'idle'],
  ])('maps %s → %s', (input, expected) => {
    expect(statusLabel(input)).toBe(expected);
  });
});
