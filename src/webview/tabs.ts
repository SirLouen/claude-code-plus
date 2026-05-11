/**
 * Tab strip rendering, tab click delegation (switch / close / rename) and the
 * global status bar mirror.
 */
import { post } from './bridge';
import type { ConversationInfo } from '../types';
import { input, tabStrip } from './dom';
import { messageContainers, state, tabStatuses, tabTitles } from './state';
import { ensureContainer, syncThinkingIndicator } from './containers';
import { setBusy, syncCtxIndicator } from './composer';
import { setStatus } from './status';
import { statusLabel } from './utils';

export function renderTabs(list: ConversationInfo[], newActiveId?: string): void {
  tabStrip.innerHTML = '';
  tabStatuses.clear();
  tabTitles.clear();
  list.forEach((c) => {
    tabStatuses.set(c.id, c.status);
    tabTitles.set(c.id, c.title);
    // Show/hide the inline spinner whenever the backend reports a status
    // change — works across tab switches and replay scenarios.
    syncThinkingIndicator(c.id, c.status);

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab';
    tab.dataset.convId = c.id;
    tab.setAttribute('role', 'tab');
    if (c.id === newActiveId) tab.classList.add('active');

    const dot = document.createElement('span');
    dot.className = 'tab-dot ' + c.status;
    dot.title = statusLabel(c.status);
    tab.appendChild(dot);

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = c.title;
    title.title = c.title + ' — double-click to rename';
    tab.appendChild(title);

    const rename = document.createElement('span');
    rename.className = 'tab-rename';
    rename.textContent = '✎';
    rename.title = 'Rename';
    tab.appendChild(rename);

    const close = document.createElement('span');
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = 'Close';
    tab.appendChild(close);

    tabStrip.appendChild(tab);
  });

  state.activeId = newActiveId;
  messageContainers.forEach((el, id) => {
    el.hidden = id !== newActiveId;
  });
  if (newActiveId) ensureContainer(newActiveId).hidden = false;

  const s = newActiveId ? tabStatuses.get(newActiveId) : undefined;
  if (s) reflectStatusBar(s);
  else reflectStatusBar('idle');

  setBusy(s === 'thinking');
  input.disabled = false;
  // Reflect this tab's latest context-% snapshot in the toolbar pill.
  syncCtxIndicator();
}

function reflectStatusBar(s: string): void {
  setStatus(
    s === 'thinking' ? 'busy'
      : s === 'error' ? 'error'
      : s === 'waiting' ? 'waiting'
      : 'ok',
    statusLabel(s),
  );
}

// ---------- Inline rename ---------------------------------------------------

function startRename(tabEl: HTMLElement, convId: string): void {
  const titleEl = tabEl.querySelector('.tab-title');
  if (!titleEl || tabEl.querySelector('.tab-title-input')) return;
  const orig = titleEl.textContent || '';

  const inputEl = document.createElement('input');
  inputEl.type = 'text';
  inputEl.className = 'tab-title-input';
  inputEl.value = orig;
  inputEl.maxLength = 80;
  titleEl.replaceWith(inputEl);
  inputEl.focus();
  inputEl.select();

  let done = false;
  const commit = (newTitle: string) => {
    if (done) return;
    done = true;
    const replacement = document.createElement('span');
    replacement.className = 'tab-title';
    replacement.textContent = newTitle || orig;
    replacement.title = (newTitle || orig) + ' — double-click to rename';
    inputEl.replaceWith(replacement);
    if (newTitle && newTitle !== orig) {
      post({ type: 'rename_conversation', convId, title: newTitle });
    }
  };

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit(inputEl.value.trim());
    } else if (e.key === 'Escape') {
      e.preventDefault();
      commit(orig);
    }
  });
  inputEl.addEventListener('blur', () => commit(inputEl.value.trim()));
  inputEl.addEventListener('click', (e) => e.stopPropagation());
}

tabStrip.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const tabEl = t.closest('.tab') as HTMLElement | null;
  if (!tabEl) return;
  const convId = tabEl.dataset.convId;
  if (!convId) return;
  if (t.classList.contains('tab-close')) {
    e.stopPropagation();
    post({ type: 'close_conversation', convId });
    return;
  }
  if (t.classList.contains('tab-rename')) {
    e.stopPropagation();
    startRename(tabEl, convId);
    return;
  }
  if (convId !== state.activeId) {
    post({ type: 'switch_conversation', convId });
  }
});

tabStrip.addEventListener('dblclick', (e) => {
  const t = e.target as HTMLElement;
  if (!t.classList.contains('tab-title')) return;
  const tabEl = t.closest('.tab') as HTMLElement | null;
  const convId = tabEl?.dataset.convId;
  if (tabEl && convId) startRename(tabEl, convId);
});
