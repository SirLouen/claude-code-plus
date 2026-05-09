/**
 * Slash-command autocomplete popup. Appears above the composer when the input
 * starts with `/`, lists matching commands, supports keyboard navigation.
 *
 * Pure helpers (`detectSlashContext`, `filterCommands`) live in `./utils` so
 * they're trivially unit-testable. This file is DOM-only.
 */
import { composer, input } from './dom';
import {
  LOCAL_SLASH_COMMANDS,
  UNSUPPORTED_SLASH_COMMANDS,
  detectSlashContext,
  filterCommands,
  type SlashCommand,
} from './utils';

// Hardcoded descriptions for well-known built-in commands. Skill-contributed
// commands (received via `setSlashCommands`) get just their name unless they
// happen to collide with a built-in here.
//
// NOTE: commands listed in `UNSUPPORTED_SLASH_COMMANDS` are *intentionally
// absent* — they fail in `claude --print` with a confusing error, so showing
// them in the palette is worse than hiding them. Locally-handled commands
// (LOCAL_SLASH_COMMANDS) ARE included with their friendly descriptions.
const BUILTIN_DESCRIPTIONS: Record<string, string> = {
  // Locally handled — see slash-local.ts
  clear:             'Clear this conversation (local)',
  help:              'Show CC Plus help (local)',
  title:             'Rename this conversation (local; e.g. /title my plan)',
  exit:              'Close this tab (local)',
  resume:            'Open the past-sessions panel (local)',
  // Pass-through skills
  review:                  'Review pending changes',
  init:                    'Initialize CLAUDE.md for this project',
  'security-review':       'Run a security review',
  debug:                   'Debug a problem step-by-step',
  simplify:                'Review code for reuse, quality, and efficiency',
  'fewer-permission-prompts': 'Allowlist common safe commands',
  loop:                    'Run a prompt on a recurring interval',
  schedule:                'Manage scheduled remote agents',
  'claude-api':            'Build / debug Claude API apps',
};

// Start with the built-ins so the palette is useful before the first
// `system/init` event arrives. Replaced/merged when `setSlashCommands` fires.
let commands: SlashCommand[] = Object.entries(BUILTIN_DESCRIPTIONS).map(
  ([name, description]) => ({ name, description }),
);

let visible = false;
let selectedIdx = 0;
let currentFiltered: SlashCommand[] = [];

// ---------- DOM construction (one-shot) ------------------------------------

const popup = document.createElement('div');
popup.id = 'slash-palette';
popup.hidden = true;
popup.setAttribute('role', 'listbox');
composer.insertBefore(popup, composer.firstChild);

// Prevent the input from losing focus when the user mouses-down on the popup.
popup.addEventListener('mousedown', (e) => e.preventDefault());

popup.addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest('.slash-row') as HTMLElement | null;
  if (!row) return;
  const name = row.dataset.name;
  if (name) commitSelection(name);
});

// Close when clicking anywhere outside the input or popup.
document.addEventListener('mousedown', (e) => {
  if (!visible) return;
  const t = e.target as Node;
  if (input.contains(t) || popup.contains(t)) return;
  hide();
});

// ---------- Public API -----------------------------------------------------

/**
 * Replace/extend the command list (called when the extension forwards the
 * `slash_commands` array from `system/init`). Built-in descriptions are
 * preserved; unknown command names appear with no description.
 */
export function setSlashCommands(names: string[]): void {
  const seen = new Map<string, SlashCommand>();
  // Seed with built-ins so we keep their descriptions even if the dynamic list
  // doesn't include them.
  for (const [name, description] of Object.entries(BUILTIN_DESCRIPTIONS)) {
    seen.set(name, { name, description });
  }
  // Make sure all locally-handled commands are present, even if the upstream
  // CLI's slash_commands list doesn't advertise them (e.g. /title isn't in
  // the dynamic list, but we want it in the palette).
  for (const lc of LOCAL_SLASH_COMMANDS) {
    if (!seen.has(lc.name)) seen.set(lc.name, lc);
  }
  for (const n of names) {
    if (UNSUPPORTED_SLASH_COMMANDS.has(n)) continue;
    if (!seen.has(n)) seen.set(n, { name: n, description: BUILTIN_DESCRIPTIONS[n] });
  }
  commands = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  if (visible) refresh();
}

/** Reactive update — call from the input's `input` and `click` listeners. */
export function updateSlashPalette(value: string, cursorPos: number): void {
  const ctx = detectSlashContext(value, cursorPos);
  if (!ctx) {
    hide();
    return;
  }
  show(ctx.query);
}

/**
 * Keydown delegate. Returns true if the palette consumed the event (caller
 * should `return` rather than running its own handlers).
 */
export function handleSlashPaletteKey(e: KeyboardEvent): boolean {
  if (!visible) return false;
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSel(1); return true; }
  if (e.key === 'ArrowUp')   { e.preventDefault(); moveSel(-1); return true; }
  // Enter and Tab both confirm the highlighted item (matches IntelliSense /
  // command-palette conventions everywhere else in VSCode). Enter does NOT
  // also send the message — the user presses Enter a second time for that.
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    if (currentFiltered[selectedIdx]) commitSelection(currentFiltered[selectedIdx].name);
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
  currentFiltered = filterCommands(commands, query);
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
}

function refresh(): void {
  // Re-evaluate based on current input value/cursor.
  const cursor = input.selectionStart ?? input.value.length;
  updateSlashPalette(input.value, cursor);
}

function moveSel(delta: number): void {
  if (currentFiltered.length === 0) return;
  selectedIdx = (selectedIdx + delta + currentFiltered.length) % currentFiltered.length;
  renderRows();
}

function renderRows(): void {
  popup.innerHTML = '';
  currentFiltered.forEach((cmd, idx) => {
    const row = document.createElement('div');
    row.className = 'slash-row' + (idx === selectedIdx ? ' selected' : '');
    row.dataset.name = cmd.name;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', idx === selectedIdx ? 'true' : 'false');

    const name = document.createElement('span');
    name.className = 'slash-name';
    name.textContent = '/' + cmd.name;
    row.appendChild(name);

    if (cmd.description) {
      const desc = document.createElement('span');
      desc.className = 'slash-desc';
      desc.textContent = cmd.description;
      row.appendChild(desc);
    }

    popup.appendChild(row);
  });
  // Keep the highlighted row in view if the list overflows.
  const sel = popup.querySelector('.slash-row.selected') as HTMLElement | null;
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}

function commitSelection(name: string): void {
  const value = input.value;
  const cursorPos = input.selectionStart ?? value.length;
  const ctx = detectSlashContext(value, cursorPos);
  if (!ctx) {
    hide();
    return;
  }
  const firstSpace = value.indexOf(' ');
  const wordEnd = firstSpace === -1 ? value.length : firstSpace;
  const after = value.slice(wordEnd);
  const newValue = '/' + name + after;
  input.value = newValue;
  const newPos = 1 + name.length;
  input.setSelectionRange(newPos, newPos);
  input.focus();
  hide();
  // Re-fire the input event so the autoResize listener (and anything else) can react.
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
