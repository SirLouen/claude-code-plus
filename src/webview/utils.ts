/**
 * Pure helpers — no DOM, no state. Easy to unit-test.
 */

export function escapeHtml(s: unknown): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(s: unknown): string {
  return escapeHtml(s).replace(/`/g, '&#96;');
}

export function newId(prefix = 'm'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function humanAgo(ms: number): string {
  const diff = Date.now() - ms;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} day${day === 1 ? '' : 's'} ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo} month${mo === 1 ? '' : 's'} ago`;
  const yr = Math.floor(mo / 12);
  return `${yr} year${yr === 1 ? '' : 's'} ago`;
}

// ---------- Permission denial parsing ---------------------------------------

// The CLI's permission-denial messages share a stable lead-in: "Claude
// requested permission(s) to …". The exact tail varies a lot — historical
// shapes we've observed in the wild:
//   "…, but you haven't granted it yet."
//   "…/foo.json which is a sensitive file."
//   "… to edit /foo.json" (truncated)
// Requiring a specific tail keeps producing false negatives (the user has now
// hit three different variants), so we match on the head alone. The phrase
// "Claude requested permissions to" doesn't appear in normal tool output, so
// false positives are not a real concern.
const RE_DENIAL_HEAD = /Claude requested permissions? to/i;
// Newer Bash-tool emission for compound commands: each operator-separated leg
// is permission-checked separately, and if any leg lacks blanket approval the
// CLI returns this phrasing. Treat it as a denial so our Accept/Cancel UI
// surfaces and the user can retry the turn with bypassed permissions.
const RE_BASH_MULTIOP_HEAD = /(?:This\s+)?Bash command contains multiple operations/i;
const RE_BASH_MULTIOP_TAIL = /requires approval/i;

export function isPermissionDenial(s: string): boolean {
  if (!s) return false;
  if (RE_DENIAL_HEAD.test(s)) return true;
  if (RE_BASH_MULTIOP_HEAD.test(s) && RE_BASH_MULTIOP_TAIL.test(s)) return true;
  return false;
}

/**
 * Split a permission denial message into a verb-ish action and the target.
 * Falls back to `{action: '', target: <whole>}` when the pattern doesn't match.
 */
export function parsePermissionDenial(s: string): { action: string; target: string } {
  // New shape — compound-bash approval: pull out the offending leg between
  // "The following part requires approval:" and the next newline (or end).
  if (RE_BASH_MULTIOP_HEAD.test(s)) {
    const m = /requires approval:?\s*([\s\S]+?)(?:\n\n|$)/i.exec(s);
    const target = m ? m[1].trim() : s;
    return { action: 'run', target };
  }
  // Stop the capture at any of the known explanatory tails (",", " but ",
  // " which is ", " — "), so the "sensitive file" variant doesn't leak the
  // explanation into the displayed target.
  const m = /Claude requested permissions? to\s+([\s\S]+?)(?:,| but | which is | —|\.\s|$)/i.exec(s);
  if (!m) return { action: '', target: s };
  const tail = m[1].trim().replace(/\.$/, '');
  const sm = /^([\w\s-]+?\s+to|use|run|execute|read|edit|write|fetch)\s+(.+)$/i.exec(tail);
  if (sm) return { action: sm[1].trim(), target: sm[2].trim() };
  return { action: '', target: tail };
}

/**
 * Build a context-aware hint for the permission card. Never suggests the mode
 * you're already on — the previous bug was suggesting acceptEdits while the
 * user was already on acceptEdits.
 */
export function buildPermissionHint(currentMode: string, action: string): string {
  const isEditish = !!action && /\b(write|edit|read|multi)/i.test(action);
  if (currentMode === 'plan') {
    return 'Plan mode is active — Claude can only propose, never execute. Switch to "Ask before edits" or "Edit automatically" to allow tool execution.';
  }
  if (currentMode === 'bypassPermissions') {
    return 'You are already in "Bypass all" mode — this denial is unexpected.';
  }
  if (currentMode === 'acceptEdits') {
    return 'Edit/Write are auto-approved, but other tools (Bash, MCP, etc.) still ask. Switch to "Bypass all" to auto-approve those too (use with care).';
  }
  if (isEditish) {
    return 'Switch to "Edit automatically" to auto-approve Edit/Write, or use Accept below to allow this one turn.';
  }
  return 'Switch to "Bypass all" to auto-approve every tool, or use Accept below to allow this one turn.';
}

// ---------- Slash-command palette helpers ----------------------------------

export interface SlashCommand {
  name: string;
  description?: string;
}

/**
 * Returns the active slash-word query when the input is in "slash command
 * mode", or null otherwise.
 *
 *   "/clear"     cursor=6  → { query: "clear" }
 *   "/cl"        cursor=3  → { query: "cl" }
 *   "/title my"  cursor=8  → null  (cursor is past the space)
 *   "/title"     cursor=4  → { query: "title" }  (cursor inside the word)
 *   "hello"      cursor=5  → null  (no leading slash)
 */
export function detectSlashContext(
  value: string,
  cursorPos: number,
): { query: string } | null {
  if (!value || !value.startsWith('/')) return null;
  const firstSpace = value.indexOf(' ');
  if (firstSpace !== -1 && cursorPos > firstSpace) return null;
  const wordEnd = firstSpace === -1 ? value.length : firstSpace;
  return { query: value.slice(1, wordEnd) };
}

/**
 * Split a slash-prefixed line into command + remaining args. Returns null
 * for any input that doesn't start with `/`. Whitespace-tolerant.
 *
 *   "/clear"          → { command: "clear",  args: "" }
 *   "/title my plan"  → { command: "title",  args: "my plan" }
 *   "  /help "        → { command: "help",   args: "" }
 *   "hello"           → null
 */
export function parseSlashCommand(text: string): { command: string; args: string } | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const after = trimmed.slice(1);
  const m = /^(\S*)(?:\s+([\s\S]*))?$/.exec(after);
  if (!m) return { command: '', args: '' };
  return { command: m[1] ?? '', args: (m[2] ?? '').trim() };
}

/**
 * Slash commands that are interactive-only in the upstream Claude CLI and
 * fail with confusing "No conversation found…" errors when invoked via
 * `claude --print`. Filtered out of the palette so users can't reach them.
 */
export const UNSUPPORTED_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  'compact',
  'cost',
  'context',
  'usage',
  'insights',
  'extra-usage',
  'model',
  'memory',
  'fast-mode',
]);

/**
 * Slash commands the webview handles locally — intercepted at send time and
 * never forwarded to Claude. Order is significant for help text only.
 */
export const LOCAL_SLASH_COMMANDS: ReadonlyArray<{ name: string; description: string }> = [
  { name: 'clear',  description: 'Clear this conversation' },
  { name: 'help',   description: 'Show CC Plus help' },
  { name: 'title',  description: 'Rename this conversation (e.g. /title my plan)' },
  { name: 'exit',   description: 'Close this tab' },
  { name: 'resume', description: 'Open the past-sessions panel' },
];

/**
 * Filter and rank commands by prefix-match against `query`. Empty query
 * returns every command unmodified (sorted alphabetically, capped). Capped at
 * 12 rows so the popup stays compact even with hundreds of skill commands.
 */
export function filterCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  return commands
    .filter((c) => c.name.toLowerCase().startsWith(q))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, 12);
}

// ---------- @-mention file palette helpers ---------------------------------

/**
 * Returns the active `@`-token query when the input cursor is inside an
 * `@`-mention, or null otherwise.
 *
 * Rules:
 *  - The `@` must be at start of input or preceded by whitespace (so we don't
 *    fire inside `email@example.com`).
 *  - The query is everything between the `@` and the cursor — and must not
 *    contain whitespace (typing a space ends the `@`-context).
 *
 *   "@"               cursor=1  → { query: "",        at: 0 }
 *   "@src"            cursor=4  → { query: "src",     at: 0 }
 *   "look @src/f"     cursor=11 → { query: "src/f",   at: 5 }
 *   "@src "           cursor=5  → null  (whitespace inside slice)
 *   "email@example"   cursor=13 → null  (no whitespace before @)
 */
export function detectAtContext(
  value: string,
  cursorPos: number,
): { query: string; at: number } | null {
  // Walk backwards from the cursor — first non-whitespace char that's an
  // unescaped @ at a valid boundary wins. Bail on whitespace (would have
  // ended the @-token).
  for (let i = cursorPos - 1; i >= 0; i--) {
    const ch = value[i];
    if (ch === '@') {
      const prev = i > 0 ? value[i - 1] : '';
      if (i !== 0 && !/\s/.test(prev)) return null;
      const between = value.slice(i + 1, cursorPos);
      if (/\s/.test(between)) return null;
      return { query: between, at: i };
    }
    if (/\s/.test(ch)) return null;
  }
  return null;
}

/**
 * Rank workspace files by relevance to `query`. Empty query returns the first
 * `limit` files unchanged. Otherwise, prioritize:
 *   1. exact basename match
 *   2. basename starts with query
 *   3. basename contains query
 *   4. full path contains query
 * Ties broken by shorter-path-first.
 */
export function filterFiles(files: string[], query: string, limit = 12): string[] {
  if (!query) return files.slice(0, limit);
  const q = query.toLowerCase();

  type Match = { path: string; score: number };
  const matches: Match[] = [];

  for (const path of files) {
    const p = path.toLowerCase();
    const slashIdx = p.lastIndexOf('/');
    const basename = slashIdx >= 0 ? p.slice(slashIdx + 1) : p;

    let score = 0;
    if (basename === q) score = 1000;
    else if (basename.startsWith(q)) score = 100;
    else if (basename.includes(q)) score = 50;
    else if (p.includes(q)) score = 25;
    else continue;

    matches.push({ path, score });
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.path.length - b.path.length;
  });
  return matches.slice(0, limit).map((m) => m.path);
}

// ---------- Tool-use guardrail parsing -------------------------------------
// Claude Code wraps tool-implementation errors in
//   <tool_use_error>...</tool_use_error>
// The most common case is the read-first guardrail (Edit/Write against an
// existing file the model hasn't called Read on yet). We surface these as a
// dedicated, friendlier "guardrail" card instead of a scary red error block.

export type ToolUseErrorKind =
  | 'read-first'    // "File has not been read yet. Read it first before writing to it."
  | 'unknown';      // anything else inside the wrapper

const RE_TOOL_USE_ERROR = /<tool_use_error\b[^>]*>([\s\S]*?)<\/tool_use_error>/i;

export function isToolUseError(s: string): boolean {
  if (!s) return false;
  return RE_TOOL_USE_ERROR.test(s);
}

export function parseToolUseError(s: string): { kind: ToolUseErrorKind; message: string } {
  const m = RE_TOOL_USE_ERROR.exec(s || '');
  const message = (m ? m[1] : s || '').trim();
  return { kind: classifyToolUseError(message), message };
}

function classifyToolUseError(msg: string): ToolUseErrorKind {
  if (/has not been read yet/i.test(msg) || /Read it first before/i.test(msg)) {
    return 'read-first';
  }
  return 'unknown';
}

/**
 * Cosmetic path label for diff card headers — keeps just the last few path
 * segments when the path is very long, so the header stays readable. The full
 * path always lives in `title=` for hover.
 *
 * Examples:
 *   /home/me/proj/src/foo.ts          (≤ 60 chars) → unchanged
 *   /home/me/very/deep/.../file.conf  (> 60 chars) → "…/last/two/segments/file.conf"
 */
export function shortenPathForLabel(p: string, max = 60): string {
  if (!p) return '';
  if (p.length <= max) return p;
  const segs = p.split('/').filter(Boolean);
  // Walk from the tail, accumulating segments until adding one would exceed
  // the cap. This handles all cases — short paths, deep paths, single
  // overflowing segment — without an early-return shortcut that could skip
  // the cap.
  const tail: string[] = [];
  let len = 1; // for the leading "…/"
  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = segs[i];
    const addLen = seg.length + (tail.length === 0 ? 0 : 1); // +1 for "/"
    if (len + addLen > max) break;
    tail.unshift(seg);
    len += addLen;
  }
  if (tail.length === 0) {
    // Even the basename is longer than `max` — straight tail truncation.
    return '…' + p.slice(-(max - 1));
  }
  return '…/' + tail.join('/');
}

/**
 * Heuristic: does the `rateLimitTier` field look out of sync with the
 * `subscriptionType` field stored in the same OAuth credentials object?
 *
 * Observed shapes:
 *   max + default_claude_max_5x     ✓ consistent
 *   max + default_claude_max_20x    ✓ consistent
 *   pro + default_claude_pro        ✓ consistent
 *   max + default_claude_pro        ✗ inconsistent — file is stale
 *
 * Rule of thumb: the subscription name should appear (case-insensitively) in
 * the tier string. If it doesn't, the credentials file is almost certainly
 * stale and re-authentication will fix it.
 */
export function subscriptionLooksInconsistent(
  subscriptionType: string | undefined,
  rateLimitTier: string | undefined,
): boolean {
  if (!subscriptionType || !rateLimitTier) return false;
  return !rateLimitTier.toLowerCase().includes(subscriptionType.toLowerCase());
}

export function statusLabel(s: string | undefined): string {
  switch (s) {
    case 'thinking': return 'thinking…';
    case 'waiting':  return 'waiting for your input';
    case 'done':     return 'done';
    case 'error':    return 'error';
    default:         return 'idle';
  }
}
