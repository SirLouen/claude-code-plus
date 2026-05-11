/**
 * The bottom composer: textarea, send button, paste-image chip strip, and
 * the permission-mode picker popup.
 */
import { post } from './bridge';
import { composer, historyBtn, input, sendBtn, settingsBtn } from './dom';
import { reflectStatusBarMode, setStatus } from './status';
import { convContext, state, type PendingAttachment } from './state';
import { appendUserMsg } from './containers';
import { tabStatuses } from './state';
import { newId } from './utils';
import { handleSlashPaletteKey, updateSlashPalette } from './slash-palette';
import { handleFilePaletteKey, updateFilePalette } from './file-palette';
import { tryHandleLocalCommand } from './slash-local';

// ---------- DOM restructure (composer-row + chip-strip + toolbar) ----------
//
// Final layout produced here:
//   #composer (flex column)
//     #chip-strip                     (attachments preview, hidden by default)
//     .composer-row                   (just the textarea — full width)
//     .composer-toolbar               (utility buttons left, mode picker + send right)
//       .composer-toolbar-left        — ⚙ settings, ⌚ history, context-%  pill
//       .composer-toolbar-right       — mode picker, ▶ send
//
// The `+` new-tab button stays in the tab bar — it's tab management, not a
// chat utility.

const composerRow = document.createElement('div');
composerRow.className = 'composer-row';
while (composer.firstChild) composerRow.appendChild(composer.firstChild);
composer.appendChild(composerRow);

const chipStrip = document.createElement('div');
chipStrip.id = 'chip-strip';
chipStrip.hidden = true;
composer.insertBefore(chipStrip, composerRow);

// Build the toolbar up-front so the mode-picker code below can insert into
// the right side, and so the context-% indicator can be slotted on the left.
const toolbarRow = document.createElement('div');
toolbarRow.className = 'composer-toolbar';

const toolbarLeft = document.createElement('div');
toolbarLeft.className = 'composer-toolbar-left';
// Pull the utility buttons out of the tab bar.
toolbarLeft.appendChild(settingsBtn);
toolbarLeft.appendChild(historyBtn);

// Context-% pill — hidden until we get our first `usage` event for this conv.
const ctxIndicator = document.createElement('div');
ctxIndicator.id = 'ctx-indicator';
ctxIndicator.hidden = true;
ctxIndicator.innerHTML =
  '<span class="ctx-bar"><span class="ctx-bar-fill"></span></span>' +
  '<span class="ctx-pct">--%</span>';
toolbarLeft.appendChild(ctxIndicator);

// File-context chip — auto-tracks the active editor; click to dismiss for
// this conversation (it'll reappear when the user moves the cursor again).
const editorChip = document.createElement('button');
editorChip.type = 'button';
editorChip.id = 'editor-context-chip';
editorChip.hidden = true;
editorChip.title = 'Active file — included as @-mention when you send';
toolbarLeft.appendChild(editorChip);
editorChip.addEventListener('click', () => {
  // Soft-hide for this paint; next editor event will repopulate.
  state.editorContext = undefined;
  syncEditorContextChip();
});

/** Re-render the chip from `state.editorContext`. Called by index.ts on
 *  every `editor_context` message. */
export function syncEditorContextChip(): void {
  const ctx = state.editorContext;
  if (!ctx) {
    editorChip.hidden = true;
    editorChip.textContent = '';
    return;
  }
  const range = ctx.selection
    ? ctx.selection.startLine === ctx.selection.endLine
      ? `:L${ctx.selection.startLine}`
      : `:L${ctx.selection.startLine}-${ctx.selection.endLine}`
    : '';
  editorChip.hidden = false;
  // Plain text — escaped automatically by textContent assignment.
  editorChip.textContent = `📄 ${ctx.fileLabel}${range}`;
  editorChip.title = `@${ctx.relPath}${range} — click to dismiss`;
}

/**
 * Prepend the active-editor @-mention (and a selection note, if any) to the
 * user's typed text. No-op when no chip is showing or when the user already
 * @-mentioned the same path (avoids double-attaching after using the palette).
 */
function withEditorContext(text: string): string {
  const ctx = state.editorContext;
  if (!ctx) return text;
  const mention = `@${ctx.relPath}`;
  if (text.includes(mention)) return text;
  if (ctx.selection) {
    const range = ctx.selection.startLine === ctx.selection.endLine
      ? `L${ctx.selection.startLine}`
      : `L${ctx.selection.startLine}-${ctx.selection.endLine}`;
    // The CLI's @-mention resolves the whole file; the line-range note tells
    // Claude which part the user was actually looking at.
    const prefix = `${mention} (focus: ${range})`;
    return text ? `${prefix}\n\n${text}` : prefix;
  }
  return text ? `${mention}\n\n${text}` : mention;
}

toolbarRow.appendChild(toolbarLeft);

const toolbarRight = document.createElement('div');
toolbarRight.className = 'composer-toolbar-right';
if (sendBtn.parentNode === composerRow) {
  toolbarRight.appendChild(sendBtn);
}
toolbarRow.appendChild(toolbarRight);

composer.appendChild(toolbarRow);

// ---------- Permission-mode picker -----------------------------------------

const PERMISSION_MODE_OPTIONS = [
  {
    mode: 'default',
    icon: '✋',
    label: 'Ask before edits',
    desc: 'Claude asks before each tool use. Use Accept/Cancel inline to grant per-turn.',
  },
  {
    mode: 'acceptEdits',
    icon: '⚡',
    label: 'Edit automatically',
    desc: 'Auto-approve Edit / Write / MultiEdit. Other tools still ask.',
  },
  {
    mode: 'plan',
    icon: '🗺',
    label: 'Plan mode',
    desc: 'Claude proposes a plan; no tools actually run.',
  },
  {
    mode: 'bypassPermissions',
    icon: '🚀',
    label: 'Bypass all',
    desc: 'Auto-approve every tool. Use with care.',
  },
] as const;

const modeWrap = document.createElement('div');
modeWrap.id = 'mode-picker-wrap';
const modeBtn = document.createElement('button');
modeBtn.type = 'button';
modeBtn.id = 'mode-picker-btn';
modeBtn.title = 'Permission mode';
modeBtn.innerHTML =
  '<span class="mode-icon">✋</span><span class="mode-label">…</span><span class="mode-caret">▾</span>';
modeWrap.appendChild(modeBtn);

const modePop = document.createElement('div');
modePop.id = 'mode-picker-pop';
modePop.hidden = true;
for (const opt of PERMISSION_MODE_OPTIONS) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'mode-option';
  row.dataset.mode = opt.mode;
  const ic = document.createElement('span');
  ic.className = 'mode-option-icon';
  ic.textContent = opt.icon;
  row.appendChild(ic);
  const body = document.createElement('span');
  body.className = 'mode-option-body';
  const name = document.createElement('span');
  name.className = 'mode-option-name';
  name.textContent = opt.label;
  body.appendChild(name);
  const desc = document.createElement('span');
  desc.className = 'mode-option-desc';
  desc.textContent = opt.desc;
  body.appendChild(desc);
  row.appendChild(body);
  modePop.appendChild(row);
}
modeWrap.appendChild(modePop);

// Slot the mode picker into the toolbar's right group, just before the send
// button.
if (sendBtn.parentNode === toolbarRight) {
  toolbarRight.insertBefore(modeWrap, sendBtn);
} else {
  toolbarRight.appendChild(modeWrap);
}

export function syncModeButton(): void {
  const m = state.currentPermissionMode || 'default';
  const opt = PERMISSION_MODE_OPTIONS.find((o) => o.mode === m) || PERMISSION_MODE_OPTIONS[0];
  const ic = modeBtn.querySelector('.mode-icon');
  const lbl = modeBtn.querySelector('.mode-label');
  if (ic) ic.textContent = opt.icon;
  if (lbl) lbl.textContent = opt.label;
  modeBtn.title = `Permission mode: ${opt.label}`;
  modePop.querySelectorAll('.mode-option').forEach((row) => {
    row.classList.toggle('active', (row as HTMLElement).dataset.mode === m);
  });
  if (state.currentPermissionMode) {
    reflectStatusBarMode(opt.label);
  }
}

/**
 * Refresh the toolbar's context-% pill from the active conversation's latest
 * snapshot. Called from `index.ts` whenever a `usage` event arrives for the
 * active tab AND whenever the active tab changes.
 */
export function syncCtxIndicator(): void {
  const fillEl = ctxIndicator.querySelector('.ctx-bar-fill') as HTMLElement | null;
  const pctEl  = ctxIndicator.querySelector('.ctx-pct')      as HTMLElement | null;
  const ctx = state.activeId ? convContext.get(state.activeId) : undefined;
  if (!ctx || !ctx.windowSize) {
    ctxIndicator.hidden = true;
    return;
  }
  const pct = Math.min(100, Math.max(0, (ctx.inputTokens / ctx.windowSize) * 100));
  ctxIndicator.hidden = false;
  ctxIndicator.classList.toggle('warn', pct >= 50 && pct < 80);
  ctxIndicator.classList.toggle('danger', pct >= 80);
  if (fillEl) fillEl.style.width = `${pct.toFixed(1)}%`;
  if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
  // Tooltip with the exact numbers for power users.
  const used = ctx.inputTokens.toLocaleString();
  const win  = ctx.windowSize.toLocaleString();
  ctxIndicator.title =
    `Context: ${used} / ${win} tokens (${pct.toFixed(1)}%) · ${ctx.model}`;
}

modeBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  modePop.hidden = !modePop.hidden;
});
modePop.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const row = t.closest('.mode-option') as HTMLElement | null;
  if (!row) return;
  const mode = row.dataset.mode;
  if (!mode || mode === state.currentPermissionMode) {
    modePop.hidden = true;
    return;
  }
  state.currentPermissionMode = mode;
  syncModeButton();
  modePop.hidden = true;
  post({ type: 'set_permission_mode', mode });
});
document.addEventListener('click', (e) => {
  if (modePop.hidden) return;
  if (!modeWrap.contains(e.target as Node)) modePop.hidden = true;
});

// ---------- Clipboard image attachments ------------------------------------

function addAttachment(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = String(reader.result || '');
    const base64 = dataUrl.includes(',') ? dataUrl.split(',', 2)[1] : '';
    if (!base64) return;
    const ext = (file.type && file.type.split('/')[1]) || 'png';
    const att: PendingAttachment = {
      id: 'a-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name: file.name && file.name !== 'image.png' ? file.name : `pasted-image.${ext}`,
      mime: file.type || 'image/png',
      dataUrl,
      base64,
    };
    state.pendingAttachments.push(att);
    renderChipStrip();
  };
  reader.readAsDataURL(file);
}

function renderChipStrip(): void {
  chipStrip.innerHTML = '';
  if (state.pendingAttachments.length === 0) {
    chipStrip.hidden = true;
    return;
  }
  chipStrip.hidden = false;
  for (const att of state.pendingAttachments) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.dataset.id = att.id;

    const thumb = document.createElement('img');
    thumb.src = att.dataUrl;
    thumb.alt = att.name;
    chip.appendChild(thumb);

    const name = document.createElement('span');
    name.className = 'chip-name';
    name.textContent = att.name;
    chip.appendChild(name);

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'chip-remove';
    x.title = 'Remove attachment';
    x.setAttribute('aria-label', 'Remove attachment');
    x.textContent = '×';
    chip.appendChild(x);

    chipStrip.appendChild(chip);
  }
}

input.addEventListener('paste', (e) => {
  const data = e.clipboardData;
  if (!data) return;
  let captured = false;
  for (const item of data.items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        captured = true;
        addAttachment(file);
      }
    }
  }
  if (captured) e.preventDefault();
});

chipStrip.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (!t || !t.classList.contains('chip-remove')) return;
  const chip = t.closest('.chip') as HTMLElement | null;
  const id = chip?.dataset.id;
  if (!id) return;
  state.pendingAttachments = state.pendingAttachments.filter((a) => a.id !== id);
  renderChipStrip();
});

// ---------- Send / cancel ---------------------------------------------------

export function setBusy(busy: boolean): void {
  sendBtn.classList.toggle('busy', busy);
  sendBtn.title = busy ? 'Stop' : 'Send (Enter)';
  sendBtn.textContent = busy ? '■' : '▶';
}

function autoResize(): void {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 200) + 'px';
}

function sendOrCancel(): void {
  if (!state.activeId) return;
  const status = tabStatuses.get(state.activeId);
  if (status === 'thinking') {
    post({ type: 'cancel', convId: state.activeId });
    return;
  }
  const rawText = input.value.trim();
  if (!rawText && state.pendingAttachments.length === 0) return;
  // Prepend the editor-context @-mention (if any) so Claude sees the active
  // file. The user sees the augmented text in their bubble — matches how the
  // existing @-mention palette works.
  const text = withEditorContext(rawText);

  // Intercept locally-handled slash commands (clear, help, title, exit,
  // resume) BEFORE forwarding anything to Claude. Anything tryHandleLocalCommand
  // doesn't recognize falls through to the normal send path — which is what
  // we want for skill-contributed commands like /init, /review, etc.
  if (text && tryHandleLocalCommand(text)) {
    input.value = '';
    state.pendingAttachments = [];
    autoResize();
    return;
  }

  const id = newId();
  appendUserMsg(state.activeId, text, state.pendingAttachments, id + '-u');
  // NOTE: we used to pre-create the assistant bubble here, but that puts the
  // bubble *above* any tool_use blocks emitted later in the same turn — so a
  // multi-round turn (text → bash → text → bash → text) collapsed all text
  // into one top bubble, with tools dangling below in the wrong order.
  // The bubble is now created lazily by index.ts on the first `append` event,
  // and re-created after every tool_use / tool_result so the chronological
  // order in the DOM mirrors what Claude actually produced.

  const wireAttachments = state.pendingAttachments.map((a) => ({
    name: a.name,
    mimeType: a.mime,
    base64: a.base64,
  }));

  post({
    type: 'send',
    convId: state.activeId,
    msgId: id,
    text,
    attachments: wireAttachments.length > 0 ? wireAttachments : undefined,
  });
  input.value = '';
  state.pendingAttachments = [];
  renderChipStrip();
  autoResize();
}

sendBtn.addEventListener('click', sendOrCancel);
input.addEventListener('keydown', (e) => {
  // Both palettes get a crack at arrow keys / Enter / Tab / Esc when open.
  // Slash and file palettes are mutually exclusive at any given cursor
  // position (input either starts with `/` or has an `@`-token before the
  // cursor), so order between them doesn't matter — only one will return true.
  // Enter while a palette is open *commits the highlighted item* (matching
  // IntelliSense/command-palette convention) and does NOT also send. The
  // user presses Enter a second time, with the palette closed, to send.
  if (handleSlashPaletteKey(e)) return;
  if (handleFilePaletteKey(e)) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendOrCancel();
  }
});
function syncPalettes(): void {
  const cursor = input.selectionStart ?? input.value.length;
  updateSlashPalette(input.value, cursor);
  updateFilePalette(input.value, cursor);
}
input.addEventListener('input', () => {
  syncPalettes();
  autoResize();
});
// Cursor moves can also shift palette context (click into the middle of a
// word, or use arrow keys to leave a token).
input.addEventListener('click', syncPalettes);
input.addEventListener('keyup', (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
    syncPalettes();
  }
});

// Initial sizing.
autoResize();

// Initial status (overwritten by 'init' inbound).
setStatus('busy', 'connecting…');
