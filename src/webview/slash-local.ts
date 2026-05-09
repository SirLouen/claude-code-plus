/**
 * Webview-side interception of slash commands that map to local extension
 * actions (clear, help, title, exit, resume). When `tryHandleLocalCommand`
 * returns true, the caller must NOT forward the line to Claude.
 *
 * Anything not handled here falls through to the normal send path — which is
 * the right behavior for skill-contributed commands (`/init`, `/review`, …)
 * that Claude actually does process when sent as a prompt.
 */
import { post } from './bridge';
import {
  assistantBubbles,
  assistantBuffers,
  messageContainers,
  state,
} from './state';
import { appendMsg } from './containers';
import { parseSlashCommand } from './utils';

const HELP_TEXT = `**CC Plus slash commands**

**Local** (handled by this extension)
- \`/clear\` — clear this conversation
- \`/help\` — show this help
- \`/title <name>\` — rename this conversation
- \`/exit\` — close this tab
- \`/resume\` — open the past-sessions panel

**Skill commands** (handled by Claude — appear in the palette as the CLI advertises them)
- \`/init\`, \`/review\`, \`/security-review\`, \`/update-config\`, …

**Tip**: Tab to insert from the palette, then add arguments before pressing Enter.`;

/**
 * Returns true if the line was a recognized local command and was handled.
 * False means "send normally".
 */
export function tryHandleLocalCommand(text: string): boolean {
  const parsed = parseSlashCommand(text);
  if (!parsed) return false;
  switch (parsed.command) {
    case 'clear':
      doClear();
      return true;
    case 'help':
      doHelp();
      return true;
    case 'title':
      doTitle(parsed.args);
      return true;
    case 'exit':
      doExit();
      return true;
    case 'resume':
      doResume();
      return true;
    default:
      return false;
  }
}

// ---------- Individual handlers --------------------------------------------

function doClear(): void {
  const id = state.activeId;
  if (!id) return;
  const c = messageContainers.get(id);
  if (c) c.innerHTML = '';
  assistantBubbles.get(id)?.clear();
  assistantBuffers.get(id)?.clear();
  appendMsg(id, 'system', 'Chat cleared. Local only — Claude still has the full session history server-side.');
}

function doHelp(): void {
  const id = state.activeId;
  if (!id) return;
  // Use 'assistant' kind so markdown is rendered (bold, lists, code).
  appendMsg(id, 'assistant', HELP_TEXT);
}

function doTitle(args: string): void {
  const id = state.activeId;
  if (!id) return;
  const trimmed = args.trim();
  if (!trimmed) {
    appendMsg(id, 'system', 'Usage: /title <new name>. Or double-click the tab title to rename inline.');
    return;
  }
  post({ type: 'rename_conversation', convId: id, title: trimmed });
  appendMsg(id, 'system', `Renamed this conversation to "${trimmed}".`);
}

function doExit(): void {
  const id = state.activeId;
  if (!id) return;
  post({ type: 'close_conversation', convId: id });
}

function doResume(): void {
  // The history button has all the wire-up (load + render + open). Programmatic
  // click is the cleanest way to trigger it without exporting more internals.
  const btn = document.getElementById('history-btn') as HTMLButtonElement | null;
  btn?.click();
}
