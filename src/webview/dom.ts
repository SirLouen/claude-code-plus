/**
 * Strongly-typed references to the DOM elements rendered by chatProvider.ts.
 * Each ID is guaranteed to exist by the HTML template — we throw loudly at
 * import time if any are missing, since the rest of the app assumes them.
 */

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`[ccplus] missing #${id}`);
  return el as T;
}

export const tabStrip       = $('tab-strip');
export const newTabBtn      = $<HTMLButtonElement>('new-tab');
export const historyBtn     = $<HTMLButtonElement>('history-btn');
export const settingsBtn    = $<HTMLButtonElement>('settings-btn');
export const messagesHost   = $('messages-host');
export const input          = $<HTMLTextAreaElement>('input');
export const sendBtn        = $<HTMLButtonElement>('send');
export const statusDot      = $('status-dot');
export const statusText     = $('status-text');
export const sessionsPanel  = $('sessions-panel');
export const sessionsSearch = $<HTMLInputElement>('sessions-search');
export const sessionsClose  = $<HTMLButtonElement>('sessions-close');
export const sessionsList   = $('sessions-list');
export const sessionsEmpty  = $('sessions-empty');
export const composer       = $('composer');
