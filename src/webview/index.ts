/**
 * Entry point for the CC Plus webview bundle. Wires inbound message dispatch,
 * global click delegation, and orchestrates the side-effecting modules
 * (composer, tabs, sessions, replay) that register their own listeners on
 * import.
 */
import { post } from './bridge';
import type { OutboundMessage } from '../types';
import { messagesHost, newTabBtn } from './dom';
import {
  assistantBubbles,
  assistantBuffers,
  messageContainers,
  state,
  tabStatuses,
} from './state';
import { setupMarked, renderMarkdown } from './markdown';
import { setStatus } from './status';
import { appendMsg, dismissThinkingIndicator } from './containers';
import { syncCtxIndicator, syncEditorContextChip, syncModeButton } from './composer';
import { renderTabs } from './tabs';
import { renderSessions } from './sessions';
import { renderReplay } from './replay';
import { setSlashCommands } from './slash-palette';
import { setWorkspaceFiles } from './file-palette';
import { onAccountInfoChanged, onAccountUsageChanged, onModelChanged, onUsageChanged } from './settings-panel';
import { accountInfoState, accountUsageState, convContext, convUsage } from './state';
import { appendTool, appendToolResult, handlePermissionButtonClick } from './tools';
import { appendQuestion, handleQuestionClick } from './questions';
import { scrollToBottom } from './containers';

// One-time setup of marked + hljs.
setupMarked();

// "+" button in the tab strip → ask extension to create a fresh conversation.
newTabBtn.addEventListener('click', () => {
  post({ type: 'new_conversation' });
});

// "I'm looking at this tab" — fades the green "done" indicator.
messagesHost.addEventListener('mousedown', () => {
  if (state.activeId) post({ type: 'mark_seen', convId: state.activeId });
});

// ---------- Click delegation -----------------------------------------------
// Three responsibilities, in order of priority:
//   1. Permission card buttons (Accept / Cancel / Settings)
//   2. Code-block copy buttons
//   3. AskUserQuestion options + submit
messagesHost.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (!target) return;

  if (handlePermissionButtonClick(target)) return;

  if (target.classList.contains('copy-btn')) {
    const wrap = target.closest('.code-block');
    if (!wrap) return;
    const codeEl = wrap.querySelector('pre code');
    const text = codeEl ? codeEl.textContent || '' : '';
    navigator.clipboard.writeText(text).then(
      () => {
        const orig = target.textContent;
        target.textContent = 'Copied!';
        target.classList.add('copied');
        setTimeout(() => {
          target.textContent = orig || 'Copy';
          target.classList.remove('copied');
        }, 1200);
      },
      () => { target.textContent = 'Failed'; setTimeout(() => (target.textContent = 'Copy'), 1200); },
    );
    return;
  }

  if (handleQuestionClick(target)) return;
});

// ---------- Inbound dispatch -----------------------------------------------
window.addEventListener('message', (e: MessageEvent) => {
  const msg = e.data as OutboundMessage;
  switch (msg.type) {
    case 'init':
      state.currentPermissionMode = msg.permissionMode || 'default';
      state.currentModel = msg.model ?? '';
      state.currentEffort = msg.effort ?? '';
      setStatus(
        'ok',
        `connected • ${msg.binary ?? 'claude'} • perms: ${state.currentPermissionMode}`,
      );
      syncModeButton();
      onModelChanged();
      break;

    case 'permission_mode':
      state.currentPermissionMode = msg.mode;
      syncModeButton();
      break;

    case 'model':
      state.currentModel = msg.model;
      onModelChanged();
      break;

    case 'effort':
      state.currentEffort = msg.effort;
      onModelChanged();
      break;

    case 'account_usage':
      accountUsageState.current = {
        totalCostUsd: msg.totalCostUsd,
        totalTurns: msg.totalTurns,
        totalSessions: msg.totalSessions,
        byModel: msg.byModel,
        computedAt: msg.computedAt,
        stale: msg.stale,
      };
      // Loading flips off as soon as a fresh (non-stale) snapshot arrives.
      if (!msg.stale) accountUsageState.loading = false;
      onAccountUsageChanged();
      break;

    case 'account_info':
      accountInfoState.current = {
        authMethod: msg.authMethod,
        subscriptionType: msg.subscriptionType,
        planLabel: msg.planLabel,
        rateLimitTier: msg.rateLimitTier,
        rateLimitLabel: msg.rateLimitLabel,
        organizationUuid: msg.organizationUuid,
        manageUrl: msg.manageUrl,
        claudeCodeVersion: msg.claudeCodeVersion,
        credentialsMtime: msg.credentialsMtime,
      };
      onAccountInfoChanged();
      break;

    case 'slash_commands':
      setSlashCommands(msg.commands || []);
      break;

    case 'workspace_files':
      setWorkspaceFiles(msg.files || []);
      break;

    case 'editor_context':
      state.editorContext = msg.payload;
      syncEditorContextChip();
      break;

    case 'conversations':
      renderTabs(msg.list, msg.activeId);
      break;

    case 'append': {
      // Lazy-create the assistant bubble: a turn may interleave text and
      // tool_use blocks (text → bash → text → bash → text). Each tool_use /
      // tool_result *seals* the current bubble by removing it from the
      // lookup map; the next text segment lands in a brand-new bubble appended
      // AFTER the tool, so DOM order mirrors chronological order.
      const buffers = assistantBuffers.get(msg.convId);
      const bubbles = assistantBubbles.get(msg.convId);
      if (!buffers || !bubbles) break;
      let bubble = bubbles.get(msg.msgId);
      if (!bubble) {
        // First piece of output for this turn (or post-tool segment) — drop
        // the "thinking…" spinner so the text takes its place instead of
        // appearing beneath it.
        dismissThinkingIndicator(msg.convId);
        bubble = appendMsg(msg.convId, 'assistant', '', msg.msgId);
        bubbles.set(msg.msgId, bubble);
        buffers.set(msg.msgId, '');
      }
      const buf = (buffers.get(msg.msgId) ?? '') + (msg.text ?? '');
      buffers.set(msg.msgId, buf);
      bubble.innerHTML = renderMarkdown(buf);
      if (msg.convId === state.activeId) scrollToBottom();
      break;
    }

    case 'tool_use':
      // Seal in-progress assistant bubbles — subsequent `append` events will
      // spawn a fresh bubble appended after this tool block. The tool_use
      // event doesn't carry a msgId, so we clear the whole per-conv lookup;
      // any sealed bubble stays in the DOM, just no longer mutated.
      dismissThinkingIndicator(msg.convId);
      assistantBubbles.get(msg.convId)?.clear();
      assistantBuffers.get(msg.convId)?.clear();
      appendTool(msg.convId, msg.payload.name, msg.payload.input);
      break;

    case 'usage': {
      // Latest input the model had to process this turn = input + everything
      // it read from cache + everything it just wrote to cache. That's the
      // current context fill, in tokens.
      const used = msg.inputTokens + msg.cacheReadTokens + msg.cacheCreationTokens;
      // Window-size detection is fuzzy: the CLI emits the bare model id
      // (e.g. `claude-opus-4-7`) even when running on the `[1m]` variant, so
      // we can't tell from the model field alone. Auto-grow to 1M the first
      // time we observe usage that exceeds the 200K default — once promoted,
      // stay promoted for the rest of the conversation.
      const prev = convContext.get(msg.convId);
      const detected = windowSizeFor(msg.model);
      const windowSize = Math.max(
        detected,
        prev?.windowSize ?? 0,
        used > 200_000 ? 1_000_000 : 0,
      );
      convContext.set(msg.convId, {
        model: msg.model,
        inputTokens: used,
        windowSize,
      });
      if (msg.convId === state.activeId) syncCtxIndicator();
      break;
    }

    case 'tool_result':
      // Same seal trick as tool_use — text that follows a tool_result must
      // land in a fresh bubble below the result, not retroactively above it.
      assistantBubbles.get(msg.convId)?.clear();
      assistantBuffers.get(msg.convId)?.clear();
      appendToolResult(msg.convId, msg.payload.content, msg.payload.isError);
      break;

    case 'question':
      appendQuestion(msg.convId, msg.payload);
      break;

    case 'system':
      if (msg.convId) appendMsg(msg.convId, 'system', msg.text ?? '');
      break;

    case 'error':
      appendMsg(msg.convId, 'error', msg.text ?? 'Unknown error');
      break;

    case 'done': {
      const p = msg.payload ?? {};
      const bubbles = assistantBubbles.get(msg.convId);
      const bubble = msg.msgId ? bubbles?.get(msg.msgId) : undefined;
      if (bubble && (p.durationMs != null || p.cost != null)) {
        const meta = document.createElement('div');
        meta.className = 'meta';
        const parts: string[] = [];
        if (p.durationMs != null) parts.push(Math.round(p.durationMs) + 'ms');
        if (p.cost != null) parts.push('$' + Number(p.cost).toFixed(4));
        meta.textContent = parts.join(' • ');
        bubble.appendChild(meta);
      }
      // Aggregate per-conversation usage so the settings popup can show totals.
      const u = convUsage.get(msg.convId) ?? { totalCostUsd: 0, totalDurationMs: 0, turnCount: 0 };
      if (p.cost != null) u.totalCostUsd += Number(p.cost);
      if (p.durationMs != null) u.totalDurationMs += Number(p.durationMs);
      u.turnCount += 1;
      convUsage.set(msg.convId, u);
      onUsageChanged();
      if (msg.msgId) {
        bubbles?.delete(msg.msgId);
        assistantBuffers.get(msg.convId)?.delete(msg.msgId);
      }
      break;
    }

    case 'cleared': {
      const c = messageContainers.get(msg.convId);
      if (c) c.innerHTML = '';
      assistantBubbles.get(msg.convId)?.clear();
      assistantBuffers.get(msg.convId)?.clear();
      convUsage.delete(msg.convId);
      convContext.delete(msg.convId);
      onUsageChanged();
      if (msg.convId === state.activeId) syncCtxIndicator();
      appendMsg(msg.convId, 'system', 'Chat cleared.');
      break;
    }

    case 'sessions':
      renderSessions(msg.list || []);
      break;

    case 'replay':
      renderReplay(msg.convId, msg.entries || [], msg.totalCount || 0, !!msg.truncated);
      break;
  }
});

// Avoid unused suppressions (these are imported for their import-time side effects).
void tabStatuses;

/**
 * Best-effort context-window lookup. The `[1m]` suffix Anthropic exposes
 * (e.g. `claude-opus-4-7[1m]`) maps to the 1M-token window. The CLI does NOT
 * always include that suffix in the model field of streamed assistant
 * messages — so this is just a first-guess; the `usage` handler auto-grows
 * to 1M as soon as observed usage exceeds the 200K default.
 */
function windowSizeFor(model: string): number {
  if (!model) return 200_000;
  if (model.endsWith('[1m]')) return 1_000_000;
  return 200_000;
}

// ---------- Bootstrap ------------------------------------------------------
post({ type: 'ready' });
