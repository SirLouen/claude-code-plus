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

const RE_DENIAL_HEAD = /Claude requested permissions? to/i;
const RE_DENIAL_TAIL = /haven['’]t\s+granted/i;

export function isPermissionDenial(s: string): boolean {
  if (!s) return false;
  return RE_DENIAL_HEAD.test(s) && RE_DENIAL_TAIL.test(s);
}

/**
 * Split a permission denial message into a verb-ish action and the target.
 * Falls back to `{action: '', target: <whole>}` when the pattern doesn't match.
 */
export function parsePermissionDenial(s: string): { action: string; target: string } {
  const m = /Claude requested permissions? to\s+([^,]+?)(?:,|$)/i.exec(s);
  if (!m) return { action: '', target: s };
  const tail = m[1].trim();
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

export function statusLabel(s: string | undefined): string {
  switch (s) {
    case 'thinking': return 'thinking…';
    case 'waiting':  return 'waiting for your input';
    case 'done':     return 'done';
    case 'error':    return 'error';
    default:         return 'idle';
  }
}
