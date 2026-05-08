/**
 * Webview ↔ extension bridge. The webview side of the postMessage protocol.
 */
import type { InboundMessage, OutboundMessage } from '../types';

// VSCode injects this global into webview contexts.
declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

export const vscode = acquireVsCodeApi();

/** Send an inbound message to the extension host. */
export function post(msg: InboundMessage): void {
  vscode.postMessage(msg);
}

/** Type alias re-exported for handlers. */
export type { OutboundMessage };
