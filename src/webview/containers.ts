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
