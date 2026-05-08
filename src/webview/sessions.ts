/**
 * Past sessions panel — list, filter, click to resume.
 */
import type { SessionListItem } from '../types';
import { post } from './bridge';
import { historyBtn, sessionsClose, sessionsEmpty, sessionsList, sessionsPanel, sessionsSearch } from './dom';
import { state } from './state';
import { humanAgo } from './utils';

function openPanel(): void {
  sessionsPanel.hidden = false;
  state.cachedSessions = [];
  sessionsList.innerHTML = '';
  sessionsEmpty.hidden = true;
  const loading = document.createElement('div');
  loading.className = 'sessions-loading';
  loading.textContent = 'Loading sessions…';
  sessionsList.appendChild(loading);
  sessionsSearch.value = '';
  setTimeout(() => sessionsSearch.focus(), 0);
  post({ type: 'list_sessions' });
}

function closePanel(): void {
  sessionsPanel.hidden = true;
}

export function renderSessions(list: SessionListItem[]): void {
  state.cachedSessions = list;
  sessionsList.innerHTML = '';
  const q = sessionsSearch.value.trim().toLowerCase();
  const filtered = q
    ? list.filter((s) =>
        s.title.toLowerCase().includes(q) ||
        s.cwdLabel.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q),
      )
    : list;

  if (filtered.length === 0) {
    sessionsEmpty.hidden = false;
    sessionsEmpty.textContent = list.length === 0 ? 'No sessions found.' : 'No matches.';
    return;
  }
  sessionsEmpty.hidden = true;

  const frag = document.createDocumentFragment();
  filtered.forEach((s) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'session-row';
    row.dataset.sessionId = s.id;
    row.dataset.title = s.title;
    row.dataset.cwd = s.cwd;

    const dot = document.createElement('span');
    dot.className = 'session-dot';
    row.appendChild(dot);

    const body = document.createElement('span');
    body.className = 'session-body';

    const title = document.createElement('div');
    title.className = 'session-title';
    title.textContent = s.title;
    body.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'session-meta';
    const proj = document.createElement('span');
    proj.className = 'session-proj';
    proj.textContent = s.cwdLabel;
    meta.appendChild(proj);
    meta.appendChild(document.createTextNode(' · '));
    const ago = document.createElement('span');
    ago.className = 'session-ago';
    ago.textContent = humanAgo(s.lastActivity);
    meta.appendChild(ago);
    body.appendChild(meta);

    row.appendChild(body);
    frag.appendChild(row);
  });
  sessionsList.appendChild(frag);
}

historyBtn.addEventListener('click', openPanel);
sessionsClose.addEventListener('click', closePanel);
document.addEventListener('keydown', (e) => {
  if (!sessionsPanel.hidden && e.key === 'Escape') {
    e.preventDefault();
    closePanel();
  }
});
sessionsSearch.addEventListener('input', () => renderSessions(state.cachedSessions));
sessionsList.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const row = t.closest('.session-row') as HTMLElement | null;
  if (!row) return;
  const sessionId = row.dataset.sessionId;
  const title = row.dataset.title || '';
  const cwd = row.dataset.cwd || '';
  if (!sessionId) return;
  post({ type: 'open_session', sessionId, title, cwd });
  closePanel();
});
