/**
 * Shared mutable state for the webview. All cross-module state lives here so
 * we can find every mutation by grep.
 */
import type { EditorContextWire, SessionListItem } from '../types';

export interface PendingAttachment {
  id: string;
  name: string;
  mime: string;
  /** Full data URL — used for inline rendering of the chip thumbnail. */
  dataUrl: string;
  /** Raw base64 (no data: prefix) — what we ship to the extension. */
  base64: string;
}

/** Aggregate usage stats per conversation, accumulated from each `done` event. */
export interface ConvUsage {
  totalCostUsd: number;
  totalDurationMs: number;
  turnCount: number;
}
export const convUsage = new Map<string, ConvUsage>();

/**
 * Latest per-turn context snapshot per conversation. Drives the toolbar's
 * "% of context used" pill. Updated on every `usage` event (one per assistant
 * message), so it reflects mid-turn tool round-trips too.
 */
export interface ConvContext {
  model: string;
  /** Total input tokens this turn: input + cache_read + cache_creation. */
  inputTokens: number;
  /** Context window size for the model (e.g. 200_000 or 1_000_000). */
  windowSize: number;
}
export const convContext = new Map<string, ConvContext>();

/**
 * Account-wide usage rollup, populated when the settings popup requests it
 * (single broadcast may arrive twice — first stale, then fresh — see chatProvider).
 */
export interface AccountUsageView {
  totalCostUsd: number;
  totalTurns: number;
  totalSessions: number;
  byModel: Array<{ model: string; estimatedCostUsd: number; turnCount: number; outputTokens: number }>;
  computedAt: number;
  stale: boolean;
}
export const accountUsageState: { current?: AccountUsageView; loading: boolean } = {
  current: undefined,
  loading: false,
};

/** Account info (auth method, plan, rate-limit tier, org UUID, CLI version). */
export interface AccountInfoView {
  authMethod: string;
  subscriptionType?: string;
  planLabel?: string;
  rateLimitTier?: string;
  rateLimitLabel?: string;
  organizationUuid?: string;
  manageUrl: string;
  claudeCodeVersion?: string;
  /** mtime of `~/.claude/.credentials.json` — surfaces "last refreshed" age. */
  credentialsMtime?: number;
}
export const accountInfoState: { current?: AccountInfoView } = { current: undefined };

/** Per-conversation message container DOM nodes (the .messages divs). */
export const messageContainers = new Map<string, HTMLElement>();
/** Active assistant bubble lookup, per conversation, per msgId. */
export const assistantBubbles = new Map<string, Map<string, HTMLElement>>();
/** Streaming markdown buffers, per conversation, per msgId. */
export const assistantBuffers = new Map<string, Map<string, string>>();
/** Latest known status string, per tab. */
export const tabStatuses = new Map<string, string>();
/** Latest known title, per tab. */
export const tabTitles = new Map<string, string>();

export const state = {
  activeId: undefined as string | undefined,
  currentPermissionMode: undefined as string | undefined,
  /** Configured model from `ccplus.model` (empty string = CLI default). */
  currentModel: '' as string,
  /** Configured effort from `ccplus.effort` — '' | low | medium | high | xhigh | max. */
  currentEffort: '' as string,
  /** Clipboard images pasted but not yet sent. */
  pendingAttachments: [] as PendingAttachment[],
  /** Most recent sessions list returned from the extension (for filtering). */
  cachedSessions: [] as SessionListItem[],
  /** Latest active-editor snapshot — drives the file-context chip in the toolbar. */
  editorContext: undefined as EditorContextWire | undefined,
};
