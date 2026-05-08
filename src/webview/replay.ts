/**
 * Render a batch of historical messages into a freshly opened tab.
 */
import type { ReplayEntryWire } from '../types';
import { ensureContainer, scrollToBottom, appendMsg } from './containers';
import { assistantBubbles, assistantBuffers } from './state';
import { appendTool, appendToolResult } from './tools';
import { appendQuestion } from './questions';

export function renderReplay(
  convId: string,
  entries: ReplayEntryWire[],
  totalCount: number,
  truncated: boolean,
): void {
  const container = ensureContainer(convId);
  container.innerHTML = '';
  assistantBubbles.get(convId)?.clear();
  assistantBuffers.get(convId)?.clear();

  const banner = document.createElement('div');
  banner.className = 'msg system replay-sep replay-sep-start';
  if (entries.length === 0) {
    banner.textContent = '── No prior messages found in this session ──';
  } else if (truncated) {
    banner.textContent =
      `── Showing last ${entries.length} of ${totalCount} messages — earlier history continues server-side ──`;
  } else {
    banner.textContent = `── ${entries.length} historical message${entries.length === 1 ? '' : 's'} ──`;
  }
  container.appendChild(banner);

  for (const e of entries) {
    if (e.role === 'user') {
      if (e.text) appendMsg(convId, 'user', e.text);
      if (e.toolResult) appendToolResult(convId, e.toolResult.content, e.toolResult.isError);
    } else if (e.role === 'assistant') {
      if (e.text) appendMsg(convId, 'assistant', e.text);
      if (e.toolUse) appendTool(convId, e.toolUse.name, e.toolUse.input);
      if (e.question) {
        appendQuestion(convId, e.question);
        // Lock the question card — it was already answered in the past.
        const cards = container.querySelectorAll('.msg.question:not(.locked)');
        const last = cards[cards.length - 1];
        if (last) {
          last.classList.add('locked');
          last.querySelectorAll('.opt-btn, .opt-submit').forEach((b) => {
            (b as HTMLButtonElement).setAttribute('disabled', 'true');
          });
        }
      }
    }
  }

  if (entries.length > 0) {
    const tail = document.createElement('div');
    tail.className = 'msg system replay-sep replay-sep-end';
    tail.textContent = '── End of history. Continue the conversation below. ──';
    container.appendChild(tail);
  }

  scrollToBottom(container);
}
