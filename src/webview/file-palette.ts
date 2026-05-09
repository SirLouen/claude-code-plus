/**
 * @-mention file-completion popup. Mirrors the slash-palette structure: pure
 * helpers (`detectAtContext`, `filterFiles`) live in `./utils`, this module is
 * DOM-only and side-effecting.
 *
 * Trigger: cursor inside an `@`-token (i.e. an `@` at start-of-line or after
 * whitespace, with no whitespace between the `@` and the cursor).
 *
 * Insertion: replaces `@<query>` with `@<relative-path> ` (trailing space so
 * the cursor exits the @-context cleanly).
 */
import { composer, input } from './dom';
import { detectAtContext, filterFiles } from './utils';

let files: string[] = [];
let visible = false;
let selectedIdx = 0;
let currentFiltered: string[] = [];
/** The position of the `@` we're completing in the input value, or -1. */
let currentAt = -1;

const popup = document.createElement('div');
popup.id = 'file-palette';
popup.hidden = true;
popup.setAttribute('role', 'listbox');
composer.insertBefore(popup, composer.firstChild);

popup.addEventListener('mousedown', (e) => e.preventDefault());
popup.addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest('.file-row') as HTMLElement | null;
  if (!row) return;
  const path = row.dataset.path;
  if (path) commit(path);
});

document.addEventListener('mousedown', (e) => {
  if (!visible) return;
  const t = e.target as Node;
  if (input.contains(t) || popup.contains(t)) return;
  hide();
});

// ---------- Public API -----------------------------------------------------

export function setWorkspaceFiles(list: string[]): void {
  files = list;
  if (visible) refresh();
}

export function updateFilePalette(value: string, cursorPos: number): void {
  const ctx = detectAtContext(value, cursorPos);
  if (!ctx) {
    hide();
    return;
  }
  currentAt = ctx.at;
  show(ctx.query);
}

/**
 * Keydown delegate. Returns true if the palette consumed the event.
 *
 * Enter and Tab both confirm the highlighted file (matches IntelliSense /
 * command-palette conventions). Enter does NOT also send the message — a
 * second Enter (with the palette closed) does that.
 */
export function handleFilePaletteKey(e: KeyboardEvent): boolean {
  if (!visible) return false;
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSel(1); return true; }
  if (e.key === 'ArrowUp')   { e.preventDefault(); moveSel(-1); return true; }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    if (currentFiltered[selectedIdx]) commit(currentFiltered[selectedIdx]);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    hide();
    return true;
  }
  return false;
}

// ---------- Internals ------------------------------------------------------

function show(query: string): void {
  currentFiltered = filterFiles(files, query);
  if (currentFiltered.length === 0) {
    hide();
    return;
  }
  if (selectedIdx >= currentFiltered.length) selectedIdx = 0;
  renderRows();
  popup.hidden = false;
  visible = true;
}

function hide(): void {
  popup.hidden = true;
  visible = false;
  currentFiltered = [];
  selectedIdx = 0;
  currentAt = -1;
}

function refresh(): void {
  const cursor = input.selectionStart ?? input.value.length;
  updateFilePalette(input.value, cursor);
}

function moveSel(delta: number): void {
  if (currentFiltered.length === 0) return;
  selectedIdx = (selectedIdx + delta + currentFiltered.length) % currentFiltered.length;
  renderRows();
}

function renderRows(): void {
  popup.innerHTML = '';
  currentFiltered.forEach((path, idx) => {
    const row = document.createElement('div');
    row.className = 'file-row' + (idx === selectedIdx ? ' selected' : '');
    row.dataset.path = path;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', idx === selectedIdx ? 'true' : 'false');

    const slashIdx = path.lastIndexOf('/');
    const basename = slashIdx >= 0 ? path.slice(slashIdx + 1) : path;
    const dirpath = slashIdx >= 0 ? path.slice(0, slashIdx + 1) : '';

    const nameEl = document.createElement('span');
    nameEl.className = 'file-name';
    nameEl.textContent = basename;
    row.appendChild(nameEl);

    if (dirpath) {
      const dirEl = document.createElement('span');
      dirEl.className = 'file-dir';
      dirEl.textContent = dirpath;
      row.appendChild(dirEl);
    }

    popup.appendChild(row);
  });
  const sel = popup.querySelector('.file-row.selected') as HTMLElement | null;
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}

function commit(path: string): void {
  const value = input.value;
  const cursorPos = input.selectionStart ?? value.length;
  if (currentAt < 0) {
    hide();
    return;
  }
  const before = value.slice(0, currentAt);
  const after = value.slice(cursorPos);
  // Insert as `@<path> ` with a trailing space so the @-context closes
  // cleanly and the cursor lands on a fresh word.
  const newValue = `${before}@${path} ${after}`;
  input.value = newValue;
  const newPos = currentAt + 1 + path.length + 1;
  input.setSelectionRange(newPos, newPos);
  input.focus();
  hide();
  // Re-fire input event so autoResize and any other listeners react.
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
