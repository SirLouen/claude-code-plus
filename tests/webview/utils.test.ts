import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  buildPermissionHint,
  detectSlashContext,
  escapeAttr,
  escapeHtml,
  filterCommands,
  humanAgo,
  isPermissionDenial,
  isToolUseError,
  newId,
  parsePermissionDenial,
  parseSlashCommand,
  parseToolUseError,
  shortenPathForLabel,
  statusLabel,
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
});

describe('parsePermissionDenial', () => {
  it('extracts action + target from a write denial', () => {
    const r = parsePermissionDenial(
      "Claude requested permissions to write to /home/foo/bar.txt, but you haven't granted it yet."
    );
    expect(r.action).toBe('write to');
    expect(r.target).toBe('/home/foo/bar.txt');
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
