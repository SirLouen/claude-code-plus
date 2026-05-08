/**
 * Shared mutable state for the webview. All cross-module state lives here so
 * we can find every mutation by grep.
 */
import type { SessionListItem } from '../types';

export interface PendingAttachment {
  id: string;
  name: string;
  mime: string;
  /** Full data URL — used for inline rendering of the chip thumbnail. */
  dataUrl: string;
  /** Raw base64 (no data: prefix) — what we ship to the extension. */
  base64: string;
}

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
  /** Clipboard images pasted but not yet sent. */
  pendingAttachments: [] as PendingAttachment[],
  /** Most recent sessions list returned from the extension (for filtering). */
  cachedSessions: [] as SessionListItem[],
};
