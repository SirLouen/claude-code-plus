/**
 * Tiny helpers around the top status bar — extracted so multiple modules can
 * call them without each importing the DOM refs directly.
 */
import { statusDot, statusText } from './dom';

export function setStatus(state: string, text: string): void {
  statusDot.className = 'dot ' + state;
  statusText.textContent = text;
}

/**
 * Update only the trailing "perms: …" segment of the status text without
 * clobbering the rest. Useful when permission mode changes mid-session.
 */
export function reflectStatusBarMode(label: string): void {
  const cur = statusText.textContent || '';
  const tail = ` • perms: ${label}`;
  const idx = cur.indexOf(' • perms:');
  statusText.textContent = idx >= 0 ? cur.slice(0, idx) + tail : cur + tail;
}
