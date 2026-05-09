/**
 * Inline diff rendering for `Edit`, `Write`, and `MultiEdit` tool_use blocks.
 *
 * Diffs are computed in the webview from the tool_use input alone (the
 * `old_string` / `new_string` fields), so we visualize what Claude *intended*
 * to do regardless of whether the change succeeded or got blocked by
 * permissions. We use jsdiff's `diffLines` for proper LCS-based grouping —
 * naive line-zip diffs misalign whenever a line is inserted or removed.
 */
import { diffLines } from 'diff';
import { ensureContainer, scrollToBottom } from './containers';
import { shortenPathForLabel } from './utils';

/** Soft cap on visible lines per diff card to keep huge edits from dominating the chat. */
const MAX_DIFF_LINES = 200;

interface EditInput {
  file_path?: string;
  old_string?: string;
  new_string?: string;
  replace_all?: boolean;
}

interface WriteInput {
  file_path?: string;
  content?: string;
}

interface MultiEditInput {
  file_path?: string;
  edits?: Array<{ old_string?: string; new_string?: string; replace_all?: boolean }>;
}

// ---------- Public entry points --------------------------------------------

export function appendEditCard(convId: string, input: unknown): void {
  const i = (input ?? {}) as EditInput;
  const filePath = String(i.file_path ?? '');
  const card = buildCard({
    toolLabel: 'Edit',
    filePath,
    extra: i.replace_all ? 'replace all' : undefined,
    diffs: [{ kind: 'edit', old: String(i.old_string ?? ''), new: String(i.new_string ?? '') }],
  });
  appendInto(convId, card);
}

export function appendWriteCard(convId: string, input: unknown): void {
  const i = (input ?? {}) as WriteInput;
  const filePath = String(i.file_path ?? '');
  const content = String(i.content ?? '');
  const card = buildCard({
    toolLabel: 'Write',
    filePath,
    diffs: [{ kind: 'write', content }],
  });
  appendInto(convId, card);
}

export function appendMultiEditCard(convId: string, input: unknown): void {
  const i = (input ?? {}) as MultiEditInput;
  const filePath = String(i.file_path ?? '');
  const edits = Array.isArray(i.edits) ? i.edits : [];
  const card = buildCard({
    toolLabel: 'MultiEdit',
    filePath,
    extra: edits.length > 0 ? `${edits.length} edit${edits.length === 1 ? '' : 's'}` : undefined,
    diffs: edits.map((e) => ({
      kind: 'edit' as const,
      old: String(e?.old_string ?? ''),
      new: String(e?.new_string ?? ''),
    })),
  });
  appendInto(convId, card);
}

// ---------- Internals ------------------------------------------------------

interface CardSpec {
  toolLabel: string;
  filePath: string;
  extra?: string;
  diffs: Array<
    | { kind: 'edit'; old: string; new: string }
    | { kind: 'write'; content: string }
  >;
}

function buildCard(spec: CardSpec): HTMLElement {
  const card = document.createElement('div');
  card.className = 'msg diff-card';

  // Header: icon · tool label (· extra) · file path
  const head = document.createElement('div');
  head.className = 'diff-head';

  const icon = document.createElement('span');
  icon.className = 'diff-icon';
  icon.textContent = spec.toolLabel === 'Write' ? '＋' : '✎';
  head.appendChild(icon);

  const label = document.createElement('span');
  label.className = 'diff-label';
  label.textContent = spec.extra ? `${spec.toolLabel} · ${spec.extra}` : spec.toolLabel;
  head.appendChild(label);

  const path = document.createElement('span');
  path.className = 'diff-path';
  path.textContent = shortenPathForLabel(spec.filePath);
  if (spec.filePath) path.title = spec.filePath;
  head.appendChild(path);

  card.appendChild(head);

  // Body: one or more diff blocks
  const body = document.createElement('div');
  body.className = 'diff-body';

  let lineBudget = MAX_DIFF_LINES;

  spec.diffs.forEach((d, idx) => {
    if (spec.diffs.length > 1) {
      const sep = document.createElement('div');
      sep.className = 'diff-edit-sep';
      sep.textContent = `Edit ${idx + 1} of ${spec.diffs.length}`;
      body.appendChild(sep);
    }
    const block = document.createElement('div');
    block.className = 'diff-block';
    const used = d.kind === 'edit'
      ? renderEditDiff(block, d.old, d.new, lineBudget)
      : renderWriteContent(block, d.content, lineBudget);
    lineBudget = Math.max(0, lineBudget - used);
    body.appendChild(block);
  });

  card.appendChild(body);
  return card;
}

/**
 * Render a unified line-level diff into `target`. Returns the number of lines
 * actually added to the DOM so the caller can budget across multiple blocks.
 */
function renderEditDiff(
  target: HTMLElement,
  oldText: string,
  newText: string,
  budget: number,
): number {
  const chunks = diffLines(oldText, newText);
  let added = 0;
  let totalAvailable = 0;

  for (const chunk of chunks) {
    const lines = splitChunkLines(chunk.value);
    totalAvailable += lines.length;
    for (const line of lines) {
      if (added >= budget) continue;
      target.appendChild(makeLine(line, chunk.added ? 'add' : chunk.removed ? 'del' : 'eq'));
      added++;
    }
  }

  if (totalAvailable > added) {
    target.appendChild(makeMore(totalAvailable - added));
  }
  return added + (totalAvailable > added ? 1 : 0);
}

function renderWriteContent(target: HTMLElement, content: string, budget: number): number {
  const lines = splitChunkLines(content);
  let added = 0;
  for (const line of lines) {
    if (added >= budget) break;
    target.appendChild(makeLine(line, 'add'));
    added++;
  }
  if (lines.length > added) {
    target.appendChild(makeMore(lines.length - added));
  }
  return added + (lines.length > added ? 1 : 0);
}

/**
 * `diffLines` returns chunks whose `.value` ends with `\n` for non-final
 * chunks, so naive `.split('\n')` produces an empty trailing element. Drop it.
 */
function splitChunkLines(text: string): string[] {
  const parts = text.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

function makeLine(text: string, kind: 'add' | 'del' | 'eq'): HTMLElement {
  const el = document.createElement('div');
  el.className = 'diff-line diff-' + kind;
  const sign = document.createElement('span');
  sign.className = 'diff-sign';
  sign.textContent = kind === 'add' ? '+' : kind === 'del' ? '−' : ' ';
  el.appendChild(sign);
  const content = document.createElement('span');
  content.className = 'diff-content';
  content.textContent = text;
  el.appendChild(content);
  return el;
}

function makeMore(n: number): HTMLElement {
  const el = document.createElement('div');
  el.className = 'diff-line diff-more';
  el.textContent = `… ${n} more line${n === 1 ? '' : 's'}`;
  return el;
}

function appendInto(convId: string, card: HTMLElement): void {
  const container = ensureContainer(convId);
  container.appendChild(card);
  scrollToBottom(container);
}
