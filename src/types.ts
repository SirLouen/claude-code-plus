/**
 * Shared types between extension host and the webview.
 * Keep this file framework-free — both sides import (effectively) the same shape.
 */

export type ConvStatus = 'idle' | 'thinking' | 'waiting' | 'done' | 'error';

export interface ConversationInfo {
  id: string;
  sessionId?: string;
  title: string;
  status: ConvStatus;
}

export interface AskUserQuestionInput {
  toolUseId: string;
  questions: NormalizedQuestion[];
}

export interface NormalizedQuestion {
  header?: string;
  question: string;
  multiSelect: boolean;
  options: NormalizedOption[];
}

export interface NormalizedOption {
  label: string;
  description?: string;
}

export interface AnswerForQuestion {
  /** Original question text, for echo back to the assistant. */
  question: string;
  /** Chosen option label(s); 1 for single-select, ≥1 for multi-select. */
  selections: string[];
}

/**
 * An image attachment captured from the clipboard. The webview ships base64
 * over the postMessage bridge; the extension materializes it as a temp file
 * so it can be referenced via Claude's `@filepath` syntax.
 */
export interface ImageAttachment {
  /** Display name shown in the user bubble (e.g., 'pasted-image.png'). */
  name: string;
  /** MIME type — image/png, image/jpeg, image/gif, image/webp. */
  mimeType: string;
  /** Raw base64 (no data: prefix). */
  base64: string;
}

/**
 * Snapshot of the user's active VS Code editor, surfaced to the webview as a
 * chip in the chat toolbar. Omitted (or `payload: undefined`) means no
 * file-scheme editor is focused — the chip should hide.
 */
export interface EditorContextWire {
  /** Workspace-relative POSIX path, e.g. "src/foo.ts". Used in the @-mention. */
  relPath: string;
  /** Basename for the chip label (compact display). */
  fileLabel: string;
  /** Present iff the user has a non-empty selection. 1-indexed, inclusive. */
  selection?: { startLine: number; endLine: number };
}

export interface SessionListItem {
  id: string;
  title: string;
  cwd: string;
  cwdLabel: string;
  lastActivity: number;
}

/** A single entry in a replayed session. Mirrors `ReplayEntry` in sessionStore. */
export interface ReplayEntryWire {
  role: 'user' | 'assistant';
  text?: string;
  toolUse?: { name: string; input: unknown };
  question?: AskUserQuestionInput;
  toolResult?: { content: string; isError: boolean };
  timestamp?: string;
}

/** Inbound: webview → extension */
export type InboundMessage =
  | { type: 'ready' }
  | {
      type: 'send';
      convId: string;
      msgId: string;
      text: string;
      attachments?: ImageAttachment[];
    }
  | { type: 'cancel'; convId: string }
  | { type: 'new_conversation' }
  | { type: 'switch_conversation'; convId: string }
  | { type: 'close_conversation'; convId: string }
  | { type: 'mark_seen'; convId: string }
  | { type: 'list_sessions' }
  | { type: 'open_session'; sessionId: string; title: string; cwd?: string }
  | { type: 'rename_conversation'; convId: string; title: string }
  | { type: 'open_settings'; section?: string }
  | { type: 'set_permission_mode'; mode: string }
  | { type: 'set_model'; model: string }
  | { type: 'set_effort'; effort: string }
  | { type: 'request_account_usage' }
  | { type: 'open_url'; url: string }
  | { type: 'reauthenticate' }
  | {
      type: 'accept_permission';
      convId: string;
      /** Pre-allocated assistant msgId for the retry turn. */
      msgId: string;
    }
  | { type: 'cancel_permission'; convId: string }
  | {
      type: 'answer';
      convId: string;
      toolUseId: string;
      /** Pre-allocated assistant msgId for the follow-up turn. */
      msgId: string;
      answers: AnswerForQuestion[];
    };

/** Outbound: extension → webview */
export type OutboundMessage =
  | {
      type: 'init';
      binary: string;
      cwd?: string;
      permissionMode?: string;
      model?: string;
      effort?: string;
    }
  | { type: 'model'; model: string }
  | { type: 'effort'; effort: string }
  | {
      /** Per-turn usage snapshot — drives the toolbar's "context %" indicator. */
      type: 'usage';
      convId: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheCreationTokens: number;
    }
  | {
      type: 'account_usage';
      totalCostUsd: number;
      totalTurns: number;
      totalSessions: number;
      byModel: Array<{ model: string; estimatedCostUsd: number; turnCount: number; outputTokens: number }>;
      computedAt: number;
      stale: boolean;
    }
  | {
      type: 'account_info';
      authMethod: string;
      subscriptionType?: string;
      planLabel?: string;
      rateLimitTier?: string;
      rateLimitLabel?: string;
      organizationUuid?: string;
      manageUrl: string;
      claudeCodeVersion?: string;
      credentialsMtime?: number;
    }
  | { type: 'conversations'; list: ConversationInfo[]; activeId?: string }
  | { type: 'append'; convId: string; msgId: string; text: string }
  | { type: 'tool_use'; convId: string; payload: { name: string; input: unknown } }
  | { type: 'tool_result'; convId: string; payload: { content: string; isError: boolean } }
  | { type: 'question'; convId: string; payload: AskUserQuestionInput }
  | { type: 'system'; convId?: string; text: string }
  | { type: 'error'; convId: string; msgId?: string; text: string }
  | {
      type: 'done';
      convId: string;
      msgId?: string;
      payload?: { durationMs?: number; cost?: number; sessionId?: string };
    }
  | { type: 'cleared'; convId: string }
  | { type: 'permission_mode'; mode: string }
  | { type: 'slash_commands'; commands: string[] }
  | { type: 'workspace_files'; files: string[] }
  | { type: 'sessions'; list: SessionListItem[] }
  | {
      /** Active editor + selection snapshot. `payload: undefined` ⇒ hide chip. */
      type: 'editor_context';
      payload?: EditorContextWire;
    }
  | {
      type: 'replay';
      convId: string;
      entries: ReplayEntryWire[];
      totalCount: number;
      truncated: boolean;
    };
