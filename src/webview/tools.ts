/**
 * Renderers for tool_use and tool_result blocks, plus the special-case
 * permission-denial card.
 */
import type { AskUserQuestionInput } from '../types';
import { post } from './bridge';
import { ensureContainer, scrollToBottom, appendMsg } from './containers';
import { state, assistantBubbles, assistantBuffers } from './state';
import {
  buildPermissionHint,
  isPermissionDenial,
  isToolUseError,
  newId,
  parsePermissionDenial,
  parseToolUseError,
} from './utils';
import { appendEditCard, appendMultiEditCard, appendWriteCard } from './diff-render';

// ---------- Generic tool_use ------------------------------------------------

export function appendTool(convId: string, name: string, toolInput: unknown): void {
  // Structured tools get bespoke rendering instead of a JSON dump.
  if (name === 'TodoWrite' && toolInput && typeof toolInput === 'object'
      && Array.isArray((toolInput as any).todos)) {
    appendTodos(convId, (toolInput as any).todos);
    return;
  }
  if (name === 'Edit') {
    appendEditCard(convId, toolInput);
    return;
  }
  if (name === 'Write') {
    appendWriteCard(convId, toolInput);
    return;
  }
  if (name === 'MultiEdit') {
    appendMultiEditCard(convId, toolInput);
    return;
  }

  const container = ensureContainer(convId);
  const el = document.createElement('details');
  el.className = 'msg tool';
  // Bash shows the literal command in the summary so the user sees what ran
  // without expanding. Other tools fall back to a short input preview.
  const summary = document.createElement('summary');
  summary.className = 'tool-head';
  const summaryText = bashSummary(name, toolInput) ?? `🔧 ${name}`;
  summary.textContent = summaryText;
  el.appendChild(summary);
  const body = document.createElement('pre');
  body.className = 'tool-body';
  let preview: string;
  try { preview = JSON.stringify(toolInput, null, 2); } catch { preview = String(toolInput); }
  if (preview && preview.length > 600) preview = preview.slice(0, 600) + '…';
  body.textContent = preview ?? '';
  el.appendChild(body);
  container.appendChild(el);
  scrollToBottom(container);
}

/**
 * One-line summary for a Bash tool_use, used as the collapsed `<summary>`.
 * Falls back to undefined for tools we don't special-case.
 */
function bashSummary(name: string, input: unknown): string | undefined {
  if (name !== 'Bash' || !input || typeof input !== 'object') return undefined;
  const inp = input as { command?: string; description?: string };
  const cmd = (inp.command ?? '').replace(/\s+/g, ' ').trim();
  const desc = (inp.description ?? '').trim();
  const oneLine = cmd.length > 80 ? cmd.slice(0, 77) + '…' : cmd;
  // Description (if present) goes after the bullet so the user can skim it.
  return desc ? `🔧 Bash · ${desc} — ${oneLine}` : `🔧 Bash · ${oneLine}`;
}

// ---------- TodoWrite checklist --------------------------------------------

interface TodoItem {
  content?: string;
  status?: 'pending' | 'in_progress' | 'completed' | string;
  activeForm?: string;
}

export function appendTodos(convId: string, todos: TodoItem[]): void {
  const container = ensureContainer(convId);

  const el = document.createElement('div');
  el.className = 'msg todos';

  const head = document.createElement('div');
  head.className = 'todos-head';
  const counts: Record<string, number> = { completed: 0, in_progress: 0, pending: 0 };
  for (const t of todos) {
    const s = (t && t.status) || 'pending';
    counts[s] = (counts[s] || 0) + 1;
  }
  const total = todos.length;
  const parts = [`${counts.completed}/${total} done`];
  if (counts.in_progress) parts.push(`${counts.in_progress} in progress`);
  if (counts.pending) parts.push(`${counts.pending} pending`);
  head.textContent = '📋 Todos · ' + parts.join(' · ');
  el.appendChild(head);

  const list = document.createElement('ul');
  list.className = 'todos-list';
  for (const t of todos) {
    if (!t || typeof t !== 'object') continue;
    const status = String(t.status || 'pending');
    const li = document.createElement('li');
    li.className = 'todo-item todo-' + status;

    const icon = document.createElement('span');
    icon.className = 'todo-icon';
    icon.textContent =
      status === 'completed' ? '✓'
        : status === 'in_progress' ? '◉'
        : '○';
    icon.setAttribute('aria-hidden', 'true');
    li.appendChild(icon);

    const body = document.createElement('span');
    body.className = 'todo-body';

    const content = document.createElement('span');
    content.className = 'todo-content';
    content.textContent = String(t.content || '');
    body.appendChild(content);

    if (status === 'in_progress' && t.activeForm) {
      const af = document.createElement('span');
      af.className = 'todo-active-form';
      af.textContent = '↳ ' + String(t.activeForm);
      body.appendChild(af);
    }

    li.appendChild(body);
    list.appendChild(li);
  }
  el.appendChild(list);

  container.appendChild(el);
  scrollToBottom(container);
}

// ---------- tool_result -----------------------------------------------------

export function appendToolResult(convId: string, content: unknown, isError: boolean): void {
  const txt = (content ?? '').toString();
  if (isError && isPermissionDenial(txt)) {
    appendPermissionDenied(convId, txt);
    return;
  }
  // CLI-level tool guardrails (e.g. "File has not been read yet"). These are
  // not permission denials and not user-actionable in the same way — Claude
  // typically pivots on its own — but they deserve clearer presentation than
  // a scary "result (error)" red block.
  if (isError && isToolUseError(txt)) {
    appendToolUseError(convId, txt);
    return;
  }

  const container = ensureContainer(convId);
  const el = document.createElement('details');
  el.className = 'msg tool';
  if (isError) el.classList.add('tool-error');
  // First non-empty line of the output makes a useful collapsed summary —
  // mirrors what the official Claude Code extension shows in its chat.
  const firstLine = (txt.split('\n').find((l) => l.trim().length > 0) ?? '').trim();
  const linesCount = txt ? txt.split('\n').length : 0;
  const head = document.createElement('summary');
  head.className = 'tool-head';
  const lead = isError ? '↳ result (error)' : '↳ result';
  const meta = linesCount > 1 ? ` · ${linesCount} lines` : '';
  const peek = firstLine
    ? ` — ${firstLine.length > 80 ? firstLine.slice(0, 77) + '…' : firstLine}`
    : '';
  head.textContent = `${lead}${meta}${peek}`;
  const body = document.createElement('pre');
  body.className = 'tool-body';
  const truncated = txt.length > 800 ? txt.slice(0, 800) + '…' : txt;
  body.textContent = truncated;
  el.appendChild(head);
  el.appendChild(body);
  // Errors are auto-expanded — failures are usually what the user wants to see.
  if (isError) el.open = true;
  container.appendChild(el);
  scrollToBottom(container);
}

// ---------- Permission denial card -----------------------------------------

export function appendPermissionDenied(convId: string, content: string): void {
  const container = ensureContainer(convId);
  const { action, target } = parsePermissionDenial(content);

  const el = document.createElement('div');
  el.className = 'msg permission';

  const head = document.createElement('div');
  head.className = 'permission-head';
  head.textContent = '🔒 Permission required';
  el.appendChild(head);

  const lead = document.createElement('div');
  lead.className = 'permission-lead';
  lead.textContent = action
    ? `Claude wants to ${action}:`
    : 'Claude needs permission to perform this action.';
  el.appendChild(lead);

  if (target) {
    const tgt = document.createElement('div');
    tgt.className = 'permission-target';
    tgt.textContent = target;
    el.appendChild(tgt);
  }

  const hint = document.createElement('div');
  hint.className = 'permission-hint';
  hint.textContent = buildPermissionHint(state.currentPermissionMode || 'default', action);
  el.appendChild(hint);

  const actions = document.createElement('div');
  actions.className = 'permission-actions';

  const acceptBtn = document.createElement('button');
  acceptBtn.type = 'button';
  acceptBtn.className = 'permission-btn permission-btn-accept';
  acceptBtn.dataset.action = 'accept';
  acceptBtn.textContent = 'Accept';
  actions.appendChild(acceptBtn);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'permission-btn permission-btn-cancel';
  cancelBtn.dataset.action = 'cancel';
  cancelBtn.textContent = 'Cancel';
  actions.appendChild(cancelBtn);

  const settingsBtn = document.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.className = 'permission-btn permission-btn-settings';
  settingsBtn.dataset.action = 'open-settings';
  settingsBtn.textContent = 'Settings…';
  actions.appendChild(settingsBtn);

  el.appendChild(actions);
  container.appendChild(el);
  scrollToBottom(container);
}

export function lockPermissionCard(convId: string, status: 'accepted' | 'cancelled'): void {
  const container = ensureContainer(convId);
  const cards = container.querySelectorAll('.msg.permission:not(.locked)');
  const card = cards[cards.length - 1] as HTMLElement | undefined;
  if (!card) return;
  card.classList.add('locked');
  const actionsEl = card.querySelector('.permission-actions');
  if (actionsEl) actionsEl.remove();
  const echo = document.createElement('div');
  echo.className = 'permission-echo';
  echo.textContent = status === 'accepted'
    ? '→ Accepted (retrying with bypass)'
    : '→ Cancelled';
  card.appendChild(echo);
}

// ---------- Tool-use guardrail card ----------------------------------------
// Distinct from `permission`: this fires when the CLI's own tool implementation
// rejects an action (e.g. "Read this file first"). No user buttons — Claude
// will typically pivot. We just want to render it as a clear advisory rather
// than a generic red error.

export function appendToolUseError(convId: string, content: string): void {
  const container = ensureContainer(convId);
  const { kind, message } = parseToolUseError(content);

  const el = document.createElement('div');
  el.className = 'msg tool-guardrail';

  const head = document.createElement('div');
  head.className = 'guardrail-head';
  head.textContent = '🛡 Tool guardrail';
  el.appendChild(head);

  const lead = document.createElement('div');
  lead.className = 'guardrail-lead';

  if (kind === 'read-first') {
    lead.textContent = 'Claude tried to Edit/Write a file without first Reading it.';
    el.appendChild(lead);

    const hint = document.createElement('div');
    hint.className = 'guardrail-hint';
    hint.textContent =
      'The CLI requires Reading existing files before modifying them, so Claude '
      + 'has the current contents in context. Claude will usually retry by '
      + 'Reading first, or fall back to another approach (e.g. a Bash command).';
    el.appendChild(hint);
  } else {
    // Unknown kind — show the inner message verbatim, but in the friendly
    // amber card rather than a red error block.
    lead.textContent = message || 'A tool guardrail prevented this action.';
    el.appendChild(lead);
  }

  container.appendChild(el);
  scrollToBottom(container);
}

/** Wire click handling for the Accept / Cancel / Settings buttons. */
export function handlePermissionButtonClick(target: HTMLElement): boolean {
  if (!target.classList.contains('permission-btn')) return false;
  const action = target.dataset.action;
  if (!state.activeId) return true;
  if (action === 'open-settings') {
    post({ type: 'open_settings', section: 'ccplus.permissionMode' });
  } else if (action === 'accept') {
    const msgId = newId();
    const bubble = appendMsg(state.activeId, 'assistant', '', msgId);
    assistantBubbles.get(state.activeId)?.set(msgId, bubble);
    assistantBuffers.get(state.activeId)?.set(msgId, '');
    lockPermissionCard(state.activeId, 'accepted');
    post({ type: 'accept_permission', convId: state.activeId, msgId });
  } else if (action === 'cancel') {
    lockPermissionCard(state.activeId, 'cancelled');
    post({ type: 'cancel_permission', convId: state.activeId });
  }
  return true;
}

// AskUserQuestionInput is re-exported for the questions module's signature.
export type { AskUserQuestionInput };
