/**
 * The bottom composer: textarea, send button, paste-image chip strip, and
 * the permission-mode picker popup.
 */
import { post } from './bridge';
import { composer, input, sendBtn } from './dom';
import { reflectStatusBarMode, setStatus } from './status';
import { state, type PendingAttachment } from './state';
import { appendMsg, appendUserMsg } from './containers';
import { assistantBubbles, assistantBuffers, tabStatuses } from './state';
import { newId } from './utils';
import { handleSlashPaletteKey, updateSlashPalette } from './slash-palette';
import { handleFilePaletteKey, updateFilePalette } from './file-palette';
import { tryHandleLocalCommand } from './slash-local';

// ---------- DOM restructure (composer-row + chip-strip + picker) ------------

// Wrap the existing [textarea, send] children of #composer in a row so we
// can stack a chip strip above them and slot the picker before send.
const composerRow = document.createElement('div');
composerRow.className = 'composer-row';
while (composer.firstChild) composerRow.appendChild(composer.firstChild);
composer.appendChild(composerRow);

const chipStrip = document.createElement('div');
chipStrip.id = 'chip-strip';
chipStrip.hidden = true;
composer.insertBefore(chipStrip, composerRow);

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

if (sendBtn.parentNode === composerRow) {
  composerRow.insertBefore(modeWrap, sendBtn);
} else {
  composerRow.appendChild(modeWrap);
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
  const text = input.value.trim();
  if (!text && state.pendingAttachments.length === 0) return;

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
  const bubble = appendMsg(state.activeId, 'assistant', '', id);
  assistantBubbles.get(state.activeId)?.set(id, bubble);
  assistantBuffers.get(state.activeId)?.set(id, '');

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
