/**
 * Per-conversation message container management + the generic appendMsg /
 * appendUserMsg primitives that everything else builds on.
 */
import { messagesHost } from './dom';
import {
  assistantBubbles,
  assistantBuffers,
  messageContainers,
  state,
  type PendingAttachment,
} from './state';
import { renderMarkdown } from './markdown';

export function ensureContainer(convId: string): HTMLElement {
  const existing = messageContainers.get(convId);
  if (existing) return existing;
  const c = document.createElement('div');
  c.className = 'messages';
  c.dataset.convId = convId;
  c.hidden = true;
  messagesHost.appendChild(c);
  messageContainers.set(convId, c);
  assistantBubbles.set(convId, new Map());
  assistantBuffers.set(convId, new Map());
  return c;
}

export function activeContainer(): HTMLElement | undefined {
  return state.activeId ? messageContainers.get(state.activeId) : undefined;
}

export function scrollToBottom(container?: HTMLElement | null): void {
  const target = container ?? activeContainer();
  if (target) target.scrollTop = target.scrollHeight;
}

/**
 * Show or hide the "Claude is thinking…" inline spinner for a conversation.
 *
 * Lifecycle: shown the moment the conv's status flips to `thinking`, and
 * removed either when status leaves `thinking` OR when the first piece of
 * model output (text / tool_use / tool_result) lands — whichever comes first.
 * Removing on first output keeps the spinner from sitting awkwardly *above*
 * a tool block that's already mid-render.
 */
export function syncThinkingIndicator(convId: string, status: string): void {
  const container = messageContainers.get(convId);
  if (!container) return;
  const existing = container.querySelector('.thinking-indicator') as HTMLElement | null;
  if (status === 'thinking') {
    if (existing) return;
    const el = document.createElement('div');
    el.className = 'thinking-indicator';
    el.setAttribute('aria-live', 'polite');
    el.innerHTML =
      '<span class="thinking-spinner" aria-hidden="true"></span>' +
      '<span class="thinking-label">thinking…</span>';
    container.appendChild(el);
    if (convId === state.activeId) scrollToBottom(container);
  } else if (existing) {
    existing.remove();
  }
}

/** Drop the spinner immediately once real output appears, regardless of
 *  whether the extension has gotten around to broadcasting a status flip. */
export function dismissThinkingIndicator(convId: string): void {
  const container = messageContainers.get(convId);
  container?.querySelector('.thinking-indicator')?.remove();
}

export type MsgKind = 'user' | 'assistant' | 'system' | 'error' | 'tool';

/**
 * Generic message bubble. `assistant` content is rendered as markdown;
 * other kinds are plain text.
 */
export function appendMsg(
  convId: string,
  kind: MsgKind,
  text: string = '',
  id?: string,
): HTMLElement {
  const container = ensureContainer(convId);
  const el = document.createElement('div');
  el.className = 'msg ' + kind;
  if (id) el.dataset.id = id;
  if (kind === 'user' || kind === 'system' || kind === 'error') {
    el.textContent = text;
  } else {
    el.innerHTML = renderMarkdown(text);
  }
  container.appendChild(el);
  scrollToBottom(container);
  return el;
}

/**
 * User bubble that may include inline image thumbnails (from clipboard
 * attachments). Replay still uses `appendMsg('user', ...)` for plain
 * historical bubbles.
 */
export function appendUserMsg(
  convId: string,
  text: string,
  attachments: PendingAttachment[] | undefined,
  id?: string,
): HTMLElement {
  const container = ensureContainer(convId);
  const el = document.createElement('div');
  el.className = 'msg user';
  if (id) el.dataset.id = id;

  const hasAtt = !!attachments && attachments.length > 0;
  if (!hasAtt) {
    el.textContent = text;
  } else {
    if (text) {
      const tx = document.createElement('div');
      tx.className = 'msg-text';
      tx.textContent = text;
      el.appendChild(tx);
    }
    const grid = document.createElement('div');
    grid.className = 'msg-thumbs';
    for (const a of attachments!) {
      const img = document.createElement('img');
      img.src = a.dataUrl;
      img.alt = a.name;
      img.title = a.name;
      grid.appendChild(img);
    }
    el.appendChild(grid);
  }
  container.appendChild(el);
  scrollToBottom(container);
  return el;
}
