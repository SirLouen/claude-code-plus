// @ts-check
(() => {
  const vscode = acquireVsCodeApi();

  /** @type {HTMLElement} */ const tabStrip = /** @type {any} */ (document.getElementById('tab-strip'));
  /** @type {HTMLButtonElement} */ const newTabBtn = /** @type {any} */ (document.getElementById('new-tab'));
  /** @type {HTMLButtonElement} */ const historyBtn = /** @type {any} */ (document.getElementById('history-btn'));
  /** @type {HTMLElement} */ const messagesHost = /** @type {any} */ (document.getElementById('messages-host'));
  /** @type {HTMLTextAreaElement} */ const input = /** @type {any} */ (document.getElementById('input'));
  /** @type {HTMLButtonElement} */ const sendBtn = /** @type {any} */ (document.getElementById('send'));
  /** @type {HTMLElement} */ const statusDot = /** @type {any} */ (document.getElementById('status-dot'));
  /** @type {HTMLElement} */ const statusText = /** @type {any} */ (document.getElementById('status-text'));
  /** @type {HTMLElement} */ const sessionsPanel = /** @type {any} */ (document.getElementById('sessions-panel'));
  /** @type {HTMLInputElement} */ const sessionsSearch = /** @type {any} */ (document.getElementById('sessions-search'));
  /** @type {HTMLButtonElement} */ const sessionsClose = /** @type {any} */ (document.getElementById('sessions-close'));
  /** @type {HTMLElement} */ const sessionsList = /** @type {any} */ (document.getElementById('sessions-list'));
  /** @type {HTMLElement} */ const sessionsEmpty = /** @type {any} */ (document.getElementById('sessions-empty'));

  // Per-conversation DOM containers + state.
  /** @type {Map<string, HTMLElement>} */ const messageContainers = new Map();
  /** @type {Map<string, Map<string, HTMLElement>>} */ const assistantBubbles = new Map();
  /** @type {Map<string, Map<string, string>>} */ const assistantBuffers = new Map();
  /** @type {Map<string, string>} */ const tabStatuses = new Map();
  /** @type {Map<string, string>} */ const tabTitles = new Map();
  let activeId = /** @type {string | undefined} */ (undefined);
  let currentPermissionMode = /** @type {string | undefined} */ (undefined);

  // ---------- Markdown -------------------------------------------------------
  const marked = /** @type {any} */ (window).marked;
  const hljs = /** @type {any} */ (window).hljs;

  if (marked && typeof marked.use === 'function') {
    marked.use({
      breaks: true,
      gfm: true,
      renderer: {
        code(token) {
          const raw = typeof token === 'object' ? token.text : arguments[0];
          const lang = typeof token === 'object' ? (token.lang || '') : (arguments[1] || '');
          const langTrimmed = String(lang).trim().split(/\s+/)[0];
          const code = String(raw ?? '');
          let highlighted;
          let resolvedLang = 'plaintext';
          try {
            if (langTrimmed && hljs.getLanguage(langTrimmed)) {
              resolvedLang = langTrimmed;
              highlighted = hljs.highlight(code, { language: langTrimmed, ignoreIllegals: true }).value;
            } else {
              const auto = hljs.highlightAuto(code);
              resolvedLang = auto.language || 'plaintext';
              highlighted = auto.value;
            }
          } catch {
            highlighted = escapeHtml(code);
          }
          return (
            `<div class="code-block" data-lang="${escapeAttr(resolvedLang)}">` +
              `<div class="code-toolbar">` +
                `<span class="code-lang">${escapeHtml(resolvedLang)}</span>` +
                `<button class="copy-btn" type="button" title="Copy">Copy</button>` +
              `</div>` +
              `<pre class="hljs"><code class="hljs language-${escapeAttr(resolvedLang)}">${highlighted}</code></pre>` +
            `</div>`
          );
        },
      },
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escapeAttr(s) { return escapeHtml(s).replace(/`/g, '&#96;'); }
  function renderMarkdown(text) {
    if (!marked) return escapeHtml(text);
    try { return marked.parse(text); } catch { return escapeHtml(text); }
  }

  // ---------- helpers --------------------------------------------------------

  function setStatus(state, text) {
    statusDot.className = 'dot ' + state;
    statusText.textContent = text;
  }

  function setBusy(b) {
    sendBtn.classList.toggle('busy', b);
    sendBtn.title = b ? 'Stop' : 'Send (Enter)';
    sendBtn.textContent = b ? '■' : '▶';
  }

  function autoResize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 200) + 'px';
  }

  function newId() {
    return 'm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  }

  // ---------- Clipboard image attachments ------------------------------------
  // Items the user has pasted into the composer but not yet sent.
  /** @type {Array<{id:string,name:string,mime:string,dataUrl:string,base64:string}>} */
  let pendingAttachments = [];

  // Restructure composer to allow a chip strip above the [textarea, button] row.
  const composer = document.getElementById('composer');
  const composerRow = document.createElement('div');
  composerRow.className = 'composer-row';
  while (composer && composer.firstChild) composerRow.appendChild(composer.firstChild);
  if (composer) composer.appendChild(composerRow);
  const chipStrip = document.createElement('div');
  chipStrip.id = 'chip-strip';
  chipStrip.hidden = true;
  if (composer) composer.insertBefore(chipStrip, composerRow);

  // Inject the permission-mode picker just before the send button.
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
  ];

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
  // Place the picker just before the send button in the composer row.
  if (sendBtn && sendBtn.parentNode === composerRow) {
    composerRow.insertBefore(modeWrap, sendBtn);
  } else {
    composerRow.appendChild(modeWrap);
  }

  function syncModeButton() {
    const m = currentPermissionMode || 'default';
    const opt = PERMISSION_MODE_OPTIONS.find((o) => o.mode === m) || PERMISSION_MODE_OPTIONS[0];
    const ic = modeBtn.querySelector('.mode-icon');
    const lbl = modeBtn.querySelector('.mode-label');
    if (ic) ic.textContent = opt.icon;
    if (lbl) lbl.textContent = opt.label;
    modeBtn.title = `Permission mode: ${opt.label}`;
    // Highlight current option in the popup.
    modePop.querySelectorAll('.mode-option').forEach((row) => {
      row.classList.toggle('active', row.dataset.mode === m);
    });
    // Mirror in the status bar.
    if (currentPermissionMode) {
      reflectStatusBarMode(opt.label);
    }
  }

  function reflectStatusBarMode(label) {
    // Status text is "connected • <bin> • perms: <mode>". Update just the perms tail.
    const cur = statusText.textContent || '';
    const tail = ` • perms: ${label}`;
    const idx = cur.indexOf(' • perms:');
    statusText.textContent = idx >= 0 ? cur.slice(0, idx) + tail : cur + tail;
  }

  modeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    modePop.hidden = !modePop.hidden;
  });
  modePop.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const row = /** @type {HTMLElement | null} */ (t.closest('.mode-option'));
    if (!row) return;
    const mode = row.dataset.mode;
    if (!mode || mode === currentPermissionMode) {
      modePop.hidden = true;
      return;
    }
    currentPermissionMode = mode;
    syncModeButton();
    modePop.hidden = true;
    vscode.postMessage({ type: 'set_permission_mode', mode });
  });
  // Close popup on outside click.
  document.addEventListener('click', (e) => {
    if (modePop.hidden) return;
    if (!modeWrap.contains(/** @type {Node} */ (e.target))) modePop.hidden = true;
  });

  function addAttachment(file) {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',', 2)[1] : '';
      if (!base64) return;
      const ext = (file.type && file.type.split('/')[1]) || 'png';
      const att = {
        id: 'a-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        name: file.name && file.name !== 'image.png' ? file.name : `pasted-image.${ext}`,
        mime: file.type || 'image/png',
        dataUrl,
        base64,
      };
      pendingAttachments.push(att);
      renderChipStrip();
    };
    reader.readAsDataURL(file);
  }

  function renderChipStrip() {
    chipStrip.innerHTML = '';
    if (pendingAttachments.length === 0) {
      chipStrip.hidden = true;
      return;
    }
    chipStrip.hidden = false;
    for (const att of pendingAttachments) {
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

  // Paste handler — capture image/* clipboard items into pendingAttachments.
  input.addEventListener('paste', (e) => {
    const data = /** @type {ClipboardEvent} */(e).clipboardData;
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

  // Remove-chip click delegation.
  chipStrip.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (!t || !t.classList.contains('chip-remove')) return;
    const chip = /** @type {HTMLElement | null} */ (t.closest('.chip'));
    const id = chip?.dataset.id;
    if (!id) return;
    pendingAttachments = pendingAttachments.filter((a) => a.id !== id);
    renderChipStrip();
  });

  /**
   * Build a user bubble that may include inline image thumbnails. We use this
   * when sending; the replay path still uses appendMsg('user', ...) for plain
   * historical text bubbles.
   */
  function appendUserMsg(convId, text, attachments, id) {
    const container = ensureContainer(convId);
    const el = document.createElement('div');
    el.className = 'msg user';
    if (id) el.dataset.id = id;

    const hasAtt = attachments && attachments.length > 0;
    if (!hasAtt) {
      el.textContent = text;
    } else {
      if (text) {
        const tx = document.createElement('div');
        tx.className = 'msg-text';
        tx.textContent = text;
        el.appendChild(tx);
      }
      const grid = document.createElement('div');
      grid.className = 'msg-thumbs';
      for (const a of attachments) {
        const img = document.createElement('img');
        img.src = a.dataUrl;
        img.alt = a.name;
        img.title = a.name;
        grid.appendChild(img);
      }
      el.appendChild(grid);
    }
    container.appendChild(el);
    scrollToBottom(container);
    return el;
  }

  function ensureContainer(convId) {
    let c = messageContainers.get(convId);
    if (c) return c;
    c = document.createElement('div');
    c.className = 'messages';
    c.dataset.convId = convId;
    c.hidden = true;
    messagesHost.appendChild(c);
    messageContainers.set(convId, c);
    assistantBubbles.set(convId, new Map());
    assistantBuffers.set(convId, new Map());
    return c;
  }

  function activeContainer() {
    return activeId ? messageContainers.get(activeId) : undefined;
  }

  function scrollToBottom(container) {
    container = container || activeContainer();
    if (container) container.scrollTop = container.scrollHeight;
  }

  /**
   * @param {string} convId
   * @param {'user'|'assistant'|'system'|'error'|'tool'} kind
   */
  function appendMsg(convId, kind, text = '', id) {
    const container = ensureContainer(convId);
    const el = document.createElement('div');
    el.className = 'msg ' + kind;
    if (id) el.dataset.id = id;
    if (kind === 'user') el.textContent = text;
    else if (kind === 'system' || kind === 'error') el.textContent = text;
    else el.innerHTML = renderMarkdown(text);
    container.appendChild(el);
    scrollToBottom(container);
    return el;
  }

  function appendTool(convId, name, toolInput) {
    // Structured tools get bespoke rendering instead of raw JSON dumps.
    if (name === 'TodoWrite' && toolInput && Array.isArray(toolInput.todos)) {
      appendTodos(convId, toolInput.todos);
      return;
    }

    const container = ensureContainer(convId);
    const el = document.createElement('div');
    el.className = 'msg tool';
    const head = document.createElement('div');
    head.className = 'tool-head';
    head.textContent = '🔧 ' + name;
    const body = document.createElement('pre');
    body.className = 'tool-body';
    let preview;
    try { preview = JSON.stringify(toolInput, null, 2); } catch { preview = String(toolInput); }
    if (preview && preview.length > 600) preview = preview.slice(0, 600) + '…';
    body.textContent = preview ?? '';
    el.appendChild(head);
    el.appendChild(body);
    container.appendChild(el);
    scrollToBottom(container);
  }

  /**
   * Render a TodoWrite tool_use call as a styled checklist.
   * Each todo: { content, status: 'pending'|'in_progress'|'completed', activeForm? }
   */
  function appendTodos(convId, todos) {
    const container = ensureContainer(convId);

    const el = document.createElement('div');
    el.className = 'msg todos';

    const head = document.createElement('div');
    head.className = 'todos-head';
    const counts = { completed: 0, in_progress: 0, pending: 0 };
    for (const t of todos) {
      const s = (t && t.status) || 'pending';
      counts[s] = (counts[s] || 0) + 1;
    }
    const total = todos.length;
    const parts = [`${counts.completed}/${total} done`];
    if (counts.in_progress) parts.push(`${counts.in_progress} in progress`);
    if (counts.pending) parts.push(`${counts.pending} pending`);
    head.textContent = '📋 Todos · ' + parts.join(' · ');
    el.appendChild(head);

    const list = document.createElement('ul');
    list.className = 'todos-list';
    for (const t of todos) {
      if (!t || typeof t !== 'object') continue;
      const status = String(t.status || 'pending');
      const li = document.createElement('li');
      li.className = 'todo-item todo-' + status;

      const icon = document.createElement('span');
      icon.className = 'todo-icon';
      // Square-ish glyphs render most consistently across OSes.
      icon.textContent =
        status === 'completed' ? '✓'
          : status === 'in_progress' ? '◉'
          : '○';
      icon.setAttribute('aria-hidden', 'true');
      li.appendChild(icon);

      const body = document.createElement('span');
      body.className = 'todo-body';

      const content = document.createElement('span');
      content.className = 'todo-content';
      content.textContent = String(t.content || '');
      body.appendChild(content);

      // Show "activeForm" (gerund-style label) only for the in-progress item;
      // otherwise it's redundant with `content`.
      if (status === 'in_progress' && t.activeForm) {
        const af = document.createElement('span');
        af.className = 'todo-active-form';
        af.textContent = '↳ ' + String(t.activeForm);
        body.appendChild(af);
      }

      li.appendChild(body);
      list.appendChild(li);
    }
    el.appendChild(list);

    container.appendChild(el);
    scrollToBottom(container);
  }

  function appendToolResult(convId, content, isError) {
    const txt = (content ?? '').toString();
    // Detect Claude's permission-denied tool_result and render with a clear UI
    // instead of dumping the raw error.
    if (isError && isPermissionDenial(txt)) {
      appendPermissionDenied(convId, txt);
      return;
    }

    const container = ensureContainer(convId);
    const el = document.createElement('div');
    el.className = 'msg tool';
    if (isError) el.classList.add('tool-error');
    const head = document.createElement('div');
    head.className = 'tool-head';
    head.textContent = isError ? '↳ result (error)' : '↳ result';
    const body = document.createElement('pre');
    body.className = 'tool-body';
    const truncated = txt.length > 800 ? txt.slice(0, 800) + '…' : txt;
    body.textContent = truncated;
    el.appendChild(head);
    el.appendChild(body);
    container.appendChild(el);
    scrollToBottom(container);
  }

  // ---------- Permission denial card ----------------------------------------
  // Sample message:
  //   "Claude requested permissions to write to /path/to/file, but you
  //    haven't granted it yet."
  function isPermissionDenial(s) {
    if (!s) return false;
    return /Claude requested permissions? to/i.test(s)
      && /haven['’]t\s+granted/i.test(s);
  }

  /**
   * Try to split a permission denial message into:
   *   { action: "write to", target: "/abs/path" }
   * Falls back to {action: "", target: <full message>} if the pattern doesn't match.
   */
  function parsePermissionDenial(s) {
    const m = /Claude requested permissions? to\s+([^,]+?)(?:,|$)/i.exec(s);
    if (!m) return { action: '', target: s };
    const tail = m[1].trim();
    // Split into verb + target. e.g. "write to /a/b" → action: "write to", target: "/a/b"
    const sm = /^([\w\s-]+?\s+to|use|run|execute|read|edit|write|fetch)\s+(.+)$/i.exec(tail);
    if (sm) return { action: sm[1].trim(), target: sm[2].trim() };
    return { action: '', target: tail };
  }

  /**
   * Build a context-aware hint text, never suggesting the mode you're already
   * on. Different actions need different solutions (Edit/Write → acceptEdits,
   * Bash → bypassPermissions).
   */
  function buildPermissionHint(currentMode, action) {
    const isEditish = !!action && /\b(write|edit|read|multi)/i.test(action);
    if (currentMode === 'plan') {
      return 'Plan mode is active — Claude can only propose, never execute. Switch to "Ask before edits" or "Edit automatically" to allow tool execution.';
    }
    if (currentMode === 'bypassPermissions') {
      // Shouldn't normally see denials in this mode, but be safe.
      return 'You are already in "Bypass all" mode — this denial is unexpected.';
    }
    if (currentMode === 'acceptEdits') {
      return 'Edit/Write are auto-approved, but other tools (Bash, MCP, etc.) still ask. Switch to "Bypass all" to auto-approve those too (use with care).';
    }
    // default
    if (isEditish) {
      return 'Switch to "Edit automatically" to auto-approve Edit/Write, or use Accept below to allow this one turn.';
    }
    return 'Switch to "Bypass all" to auto-approve every tool, or use Accept below to allow this one turn.';
  }

  function appendPermissionDenied(convId, content) {
    const container = ensureContainer(convId);
    const { action, target } = parsePermissionDenial(content);

    const el = document.createElement('div');
    el.className = 'msg permission';

    const head = document.createElement('div');
    head.className = 'permission-head';
    head.textContent = '🔒 Permission required';
    el.appendChild(head);

    const lead = document.createElement('div');
    lead.className = 'permission-lead';
    lead.textContent = action
      ? `Claude wants to ${action}:`
      : 'Claude needs permission to perform this action.';
    el.appendChild(lead);

    if (target) {
      const tgt = document.createElement('div');
      tgt.className = 'permission-target';
      tgt.textContent = target;
      el.appendChild(tgt);
    }

    const hint = document.createElement('div');
    hint.className = 'permission-hint';
    hint.textContent = buildPermissionHint(currentPermissionMode || 'default', action);
    el.appendChild(hint);

    const actions = document.createElement('div');
    actions.className = 'permission-actions';

    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'permission-btn permission-btn-accept';
    acceptBtn.dataset.action = 'accept';
    acceptBtn.textContent = 'Accept';
    actions.appendChild(acceptBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'permission-btn permission-btn-cancel';
    cancelBtn.dataset.action = 'cancel';
    cancelBtn.textContent = 'Cancel';
    actions.appendChild(cancelBtn);

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'permission-btn permission-btn-settings';
    settingsBtn.dataset.action = 'open-settings';
    settingsBtn.textContent = 'Settings…';
    actions.appendChild(settingsBtn);

    el.appendChild(actions);

    container.appendChild(el);
    scrollToBottom(container);
  }

  /**
   * Lock the most recent (unresolved) permission card, replace its actions
   * with a small status footer, and visually grey it out.
   */
  function lockPermissionCard(convId, status) {
    const container = ensureContainer(convId);
    const cards = container.querySelectorAll('.msg.permission:not(.locked)');
    const card = cards[cards.length - 1];
    if (!card) return;
    card.classList.add('locked');
    const actions = card.querySelector('.permission-actions');
    if (actions) actions.remove();
    const echo = document.createElement('div');
    echo.className = 'permission-echo';
    echo.textContent = status === 'accepted' ? '→ Accepted (retrying with bypass)' : '→ Cancelled';
    card.appendChild(echo);
  }

  // ---------- AskUserQuestion card ------------------------------------------

  function appendQuestion(convId, payload) {
    const container = ensureContainer(convId);
    const card = document.createElement('div');
    card.className = 'msg question';
    card.dataset.toolUseId = payload.toolUseId;

    // Simple = single question that's single-select. Allows instant submit on click.
    const isSimple = payload.questions.length === 1 && !payload.questions[0].multiSelect;
    card.dataset.simple = isSimple ? '1' : '0';

    payload.questions.forEach((q, qIdx) => {
      const block = document.createElement('div');
      block.className = 'question-block';
      block.dataset.multiSelect = q.multiSelect ? '1' : '0';
      block.dataset.questionText = q.question;
      block.dataset.qIdx = String(qIdx);

      if (q.header) {
        const h = document.createElement('div');
        h.className = 'question-header';
        h.textContent = q.header;
        block.appendChild(h);
      }
      const qt = document.createElement('div');
      qt.className = 'question-text';
      qt.textContent = q.question;
      if (q.multiSelect) {
        const badge = document.createElement('span');
        badge.className = 'q-badge';
        badge.textContent = 'multi-select';
        qt.appendChild(badge);
      }
      block.appendChild(qt);

      const opts = document.createElement('div');
      opts.className = 'question-options';
      q.options.forEach((o) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'opt-btn';
        btn.dataset.qIdx = String(qIdx);
        btn.dataset.label = o.label;
        const labelEl = document.createElement('div');
        labelEl.className = 'opt-label';
        labelEl.textContent = o.label;
        btn.appendChild(labelEl);
        if (o.description) {
          const d = document.createElement('div');
          d.className = 'opt-desc';
          d.textContent = o.description;
          btn.appendChild(d);
        }
        opts.appendChild(btn);
      });
      block.appendChild(opts);

      card.appendChild(block);
    });

    // Card-level submit (shown for any case that isn't simple).
    if (!isSimple) {
      const submit = document.createElement('button');
      submit.type = 'button';
      submit.className = 'opt-submit';
      submit.textContent = 'Submit answers';
      submit.disabled = true;
      card.appendChild(submit);
    }

    container.appendChild(card);
    scrollToBottom(container);
  }

  /**
   * Returns true if every block has at least one selected option.
   */
  function allBlocksAnswered(card) {
    const blocks = card.querySelectorAll('.question-block');
    for (const b of blocks) {
      if (b.querySelectorAll('.opt-btn.selected').length === 0) return false;
    }
    return true;
  }

  function refreshSubmitState(card) {
    const submit = card.querySelector(':scope > .opt-submit');
    if (!submit) return;
    submit.disabled = !allBlocksAnswered(card);
  }

  /**
   * Gather per-question answers from the card.
   * @returns {Array<{question:string, selections:string[]}>}
   */
  function gatherAnswers(card) {
    const blocks = card.querySelectorAll('.question-block');
    /** @type {Array<{question:string, selections:string[]}>} */
    const answers = [];
    blocks.forEach((block) => {
      const question = /** @type {HTMLElement} */(block).dataset.questionText || '';
      const selections = Array.from(block.querySelectorAll('.opt-btn.selected'))
        .map((b) => /** @type {HTMLElement} */(b).dataset.label || '')
        .filter(Boolean);
      answers.push({ question, selections });
    });
    return answers;
  }

  function lockQuestionCard(convId, finalChoices) {
    const container = ensureContainer(convId);
    const card = container.querySelector('.msg.question:not(.locked)');
    if (!card) return;
    card.classList.add('locked');
    const btns = card.querySelectorAll('.opt-btn, .opt-submit');
    btns.forEach((b) => /** @type {HTMLButtonElement} */(b).setAttribute('disabled', 'true'));
    if (finalChoices && finalChoices.length) {
      const echo = document.createElement('div');
      echo.className = 'question-answer';
      echo.textContent = '→ ' + finalChoices.join(', ');
      card.appendChild(echo);
    }
  }

  // ---------- tabs -----------------------------------------------------------

  function renderTabs(list, newActiveId) {
    tabStrip.innerHTML = '';
    tabStatuses.clear();
    tabTitles.clear();
    list.forEach((c) => {
      tabStatuses.set(c.id, c.status);
      tabTitles.set(c.id, c.title);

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

    // Switch which container is visible.
    activeId = newActiveId;
    messageContainers.forEach((el, id) => {
      el.hidden = id !== newActiveId;
    });

    // Make sure the active conversation's container exists.
    if (newActiveId) ensureContainer(newActiveId).hidden = false;

    // Reflect status in the global status bar too.
    const s = newActiveId ? tabStatuses.get(newActiveId) : undefined;
    if (s) reflectStatusBar(s);
    else reflectStatusBar('idle');

    // Compose UX based on active status.
    const isThinking = s === 'thinking';
    setBusy(isThinking);
    input.disabled = false;
  }

  function statusLabel(s) {
    switch (s) {
      case 'thinking': return 'thinking…';
      case 'waiting':  return 'waiting for your input';
      case 'done':     return 'done';
      case 'error':    return 'error';
      default:         return 'idle';
    }
  }

  function reflectStatusBar(s) {
    setStatus(
      s === 'thinking' ? 'busy'
        : s === 'error' ? 'error'
        : s === 'waiting' ? 'waiting'
        : 'ok',
      statusLabel(s),
    );
  }

  // ---------- send / answer / cancel -----------------------------------------

  function sendOrCancel() {
    if (!activeId) return;
    const status = tabStatuses.get(activeId);
    if (status === 'thinking') {
      vscode.postMessage({ type: 'cancel', convId: activeId });
      return;
    }
    const text = input.value.trim();
    // Allow sending if either text OR images are present.
    if (!text && pendingAttachments.length === 0) return;

    const id = newId();
    // User bubble: render text + inline thumbnails for the pasted images.
    appendUserMsg(activeId, text, pendingAttachments, id + '-u');
    const bubble = appendMsg(activeId, 'assistant', '', id);
    assistantBubbles.get(activeId)?.set(id, bubble);
    assistantBuffers.get(activeId)?.set(id, '');

    // Wire-format the attachments (drop dataUrl, keep base64 + meta).
    const wireAttachments = pendingAttachments.map((a) => ({
      name: a.name,
      mimeType: a.mime,
      base64: a.base64,
    }));

    vscode.postMessage({
      type: 'send',
      convId: activeId,
      msgId: id,
      text,
      attachments: wireAttachments.length > 0 ? wireAttachments : undefined,
    });
    input.value = '';
    pendingAttachments = [];
    renderChipStrip();
    autoResize();
  }

  sendBtn.addEventListener('click', sendOrCancel);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendOrCancel();
    }
  });
  input.addEventListener('input', autoResize);

  newTabBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'new_conversation' });
  });

  // ---------- Sessions panel ------------------------------------------------

  /** @type {Array<{id:string,title:string,cwd:string,cwdLabel:string,lastActivity:number}>} */
  let cachedSessions = [];

  function openSessionsPanel() {
    sessionsPanel.hidden = false;
    cachedSessions = [];
    sessionsList.innerHTML = '';
    sessionsEmpty.hidden = true;
    const loading = document.createElement('div');
    loading.className = 'sessions-loading';
    loading.textContent = 'Loading sessions…';
    sessionsList.appendChild(loading);
    sessionsSearch.value = '';
    setTimeout(() => sessionsSearch.focus(), 0);
    vscode.postMessage({ type: 'list_sessions' });
  }

  function closeSessionsPanel() {
    sessionsPanel.hidden = true;
  }

  historyBtn.addEventListener('click', openSessionsPanel);
  sessionsClose.addEventListener('click', closeSessionsPanel);
  document.addEventListener('keydown', (e) => {
    if (!sessionsPanel.hidden && e.key === 'Escape') {
      e.preventDefault();
      closeSessionsPanel();
    }
  });

  sessionsSearch.addEventListener('input', () => renderSessions(cachedSessions));

  sessionsList.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const row = /** @type {HTMLElement | null} */ (t.closest('.session-row'));
    if (!row) return;
    const sessionId = row.dataset.sessionId;
    const title = row.dataset.title || '';
    const cwd = row.dataset.cwd || '';
    if (!sessionId) return;
    vscode.postMessage({ type: 'open_session', sessionId, title, cwd });
    closeSessionsPanel();
  });

  function renderSessions(list) {
    cachedSessions = list;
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
      const sep = document.createTextNode(' · ');
      meta.appendChild(sep);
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

  function humanAgo(ms) {
    const diff = Date.now() - ms;
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return min + ' min ago';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' hour' + (hr === 1 ? '' : 's') + ' ago';
    const day = Math.floor(hr / 24);
    if (day < 30) return day + ' day' + (day === 1 ? '' : 's') + ' ago';
    const mo = Math.floor(day / 30);
    if (mo < 12) return mo + ' month' + (mo === 1 ? '' : 's') + ' ago';
    const yr = Math.floor(mo / 12);
    return yr + ' year' + (yr === 1 ? '' : 's') + ' ago';
  }

  tabStrip.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const tabEl = /** @type {HTMLElement | null} */ (t.closest('.tab'));
    if (!tabEl) return;
    const convId = tabEl.dataset.convId;
    if (!convId) return;
    if (t.classList.contains('tab-close')) {
      e.stopPropagation();
      vscode.postMessage({ type: 'close_conversation', convId });
      return;
    }
    if (t.classList.contains('tab-rename')) {
      e.stopPropagation();
      startRename(tabEl, convId);
      return;
    }
    if (convId !== activeId) {
      vscode.postMessage({ type: 'switch_conversation', convId });
    }
  });

  // Double-click on title also starts rename.
  tabStrip.addEventListener('dblclick', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (!t.classList.contains('tab-title')) return;
    const tabEl = /** @type {HTMLElement | null} */ (t.closest('.tab'));
    const convId = tabEl?.dataset.convId;
    if (tabEl && convId) startRename(tabEl, convId);
  });

  /**
   * Inline-edit a tab's title. Replaces the .tab-title with an <input>,
   * commits on Enter / blur, cancels on Escape.
   */
  function startRename(tabEl, convId) {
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
    const commit = (newTitle) => {
      if (done) return;
      done = true;
      const replacement = document.createElement('span');
      replacement.className = 'tab-title';
      replacement.textContent = newTitle || orig;
      replacement.title = (newTitle || orig) + ' — double-click to rename';
      inputEl.replaceWith(replacement);
      if (newTitle && newTitle !== orig) {
        vscode.postMessage({ type: 'rename_conversation', convId, title: newTitle });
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

  // Delegate clicks for code copy buttons + question option buttons.
  messagesHost.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (!target) return;

    // Permission card buttons (Accept / Cancel / Settings)
    if (target.classList.contains('permission-btn')) {
      const action = target.dataset.action;
      if (!activeId) return;
      if (action === 'open-settings') {
        vscode.postMessage({ type: 'open_settings', section: 'ccplus.permissionMode' });
      } else if (action === 'accept') {
        // Mint an assistant bubble for the retry turn so streamed deltas have
        // a render target — same pattern as submitAnswers().
        const msgId = newId();
        const bubble = appendMsg(activeId, 'assistant', '', msgId);
        assistantBubbles.get(activeId)?.set(msgId, bubble);
        assistantBuffers.get(activeId)?.set(msgId, '');
        lockPermissionCard(activeId, 'accepted');
        vscode.postMessage({ type: 'accept_permission', convId: activeId, msgId });
      } else if (action === 'cancel') {
        lockPermissionCard(activeId, 'cancelled');
        vscode.postMessage({ type: 'cancel_permission', convId: activeId });
      }
      return;
    }

    // Copy button
    if (target.classList.contains('copy-btn')) {
      const wrap = target.closest('.code-block');
      if (!wrap) return;
      const codeEl = wrap.querySelector('pre code');
      const text = codeEl ? codeEl.textContent || '' : '';
      navigator.clipboard.writeText(text).then(
        () => {
          const orig = target.textContent;
          target.textContent = 'Copied!';
          target.classList.add('copied');
          setTimeout(() => {
            target.textContent = orig || 'Copy';
            target.classList.remove('copied');
          }, 1200);
        },
        () => { target.textContent = 'Failed'; setTimeout(() => (target.textContent = 'Copy'), 1200); },
      );
      return;
    }

    // Option button: track selection per-block (radio for single-select,
    // checkbox for multi-select). Card-level submit is always required, except
    // for the "simple" single-question single-select shortcut.
    const optBtn = target.closest('.opt-btn');
    if (optBtn) {
      const card = optBtn.closest('.msg.question');
      const block = optBtn.closest('.question-block');
      if (!card || !block || card.classList.contains('locked')) return;
      const multi = block.getAttribute('data-multi-select') === '1';
      const isSimple = /** @type {HTMLElement} */(card).dataset.simple === '1';

      if (multi) {
        optBtn.classList.toggle('selected');
      } else {
        // Radio: clear siblings within this block, then toggle.
        const wasSelected = optBtn.classList.contains('selected');
        block.querySelectorAll('.opt-btn.selected').forEach((b) => b.classList.remove('selected'));
        if (!wasSelected) optBtn.classList.add('selected');
      }

      if (isSimple && optBtn.classList.contains('selected')) {
        // Permission-prompt-style: instant submit.
        const toolUseId = /** @type {HTMLElement} */(card).dataset.toolUseId || '';
        submitAnswers(card, toolUseId, gatherAnswers(card));
        return;
      }
      refreshSubmitState(card);
      return;
    }

    // Card-level submit: collect all answers and ship.
    if (target.classList.contains('opt-submit')) {
      const card = target.closest('.msg.question');
      if (!card || card.classList.contains('locked')) return;
      if (!allBlocksAnswered(card)) return;
      const toolUseId = /** @type {HTMLElement} */(card).dataset.toolUseId || '';
      submitAnswers(card, toolUseId, gatherAnswers(card));
    }
  });

  /**
   * Lock the card, pre-create an assistant bubble for the follow-up turn, and
   * post the structured answers back to the extension. The extension uses the
   * msgId we generate here for streaming the response.
   */
  function submitAnswers(card, toolUseId, answers) {
    if (!activeId) return;
    const flat = answers.flatMap((a) => a.selections);
    lockQuestionCard(activeId, flat);

    // Pre-create the assistant bubble for the follow-up turn so streamed
    // deltas have a target to render into.
    const msgId = newId();
    const bubble = appendMsg(activeId, 'assistant', '', msgId);
    assistantBubbles.get(activeId)?.set(msgId, bubble);
    assistantBuffers.get(activeId)?.set(msgId, '');

    vscode.postMessage({
      type: 'answer',
      convId: activeId,
      toolUseId,
      msgId,
      answers,
    });
  }

  // When the user focuses (clicks into) the message area, mark conv seen so the
  // "done" indicator fades.
  messagesHost.addEventListener('mousedown', () => {
    if (activeId) vscode.postMessage({ type: 'mark_seen', convId: activeId });
  });

  // ---------- inbound --------------------------------------------------------

  window.addEventListener('message', (e) => {
    const msg = e.data;
    switch (msg.type) {
      case 'init':
        currentPermissionMode = msg.permissionMode || 'default';
        setStatus(
          'ok',
          `connected • ${msg.binary ?? 'claude'} • perms: ${currentPermissionMode}`,
        );
        syncModeButton();
        break;

      case 'permission_mode':
        currentPermissionMode = msg.mode;
        syncModeButton();
        break;

      case 'conversations':
        renderTabs(msg.list, msg.activeId);
        break;

      case 'append': {
        const buffers = assistantBuffers.get(msg.convId);
        const bubbles = assistantBubbles.get(msg.convId);
        const bubble = bubbles?.get(msg.msgId);
        if (bubble && buffers) {
          const buf = (buffers.get(msg.msgId) ?? '') + (msg.text ?? '');
          buffers.set(msg.msgId, buf);
          bubble.innerHTML = renderMarkdown(buf);
          if (msg.convId === activeId) scrollToBottom();
        }
        break;
      }

      case 'tool_use':
        appendTool(msg.convId, msg.payload.name, msg.payload.input);
        break;

      case 'tool_result':
        appendToolResult(msg.convId, msg.payload.content, msg.payload.isError);
        break;

      case 'question':
        appendQuestion(msg.convId, msg.payload);
        break;

      case 'system':
        if (msg.convId) appendMsg(msg.convId, 'system', msg.text ?? '');
        break;

      case 'error':
        appendMsg(msg.convId, 'error', msg.text ?? 'Unknown error');
        break;

      case 'done': {
        const p = msg.payload ?? {};
        const bubbles = assistantBubbles.get(msg.convId);
        const bubble = msg.msgId ? bubbles?.get(msg.msgId) : undefined;
        if (bubble && (p.durationMs != null || p.cost != null)) {
          const meta = document.createElement('div');
          meta.className = 'meta';
          const parts = [];
          if (p.durationMs != null) parts.push(Math.round(p.durationMs) + 'ms');
          if (p.cost != null) parts.push('$' + Number(p.cost).toFixed(4));
          meta.textContent = parts.join(' • ');
          bubble.appendChild(meta);
        }
        if (msg.msgId) {
          bubbles?.delete(msg.msgId);
          assistantBuffers.get(msg.convId)?.delete(msg.msgId);
        }
        break;
      }

      case 'cleared': {
        const c = messageContainers.get(msg.convId);
        if (c) c.innerHTML = '';
        assistantBubbles.get(msg.convId)?.clear();
        assistantBuffers.get(msg.convId)?.clear();
        appendMsg(msg.convId, 'system', 'Chat cleared.');
        break;
      }

      case 'sessions':
        renderSessions(msg.list || []);
        break;

      case 'replay':
        renderReplay(msg.convId, msg.entries || [], msg.totalCount || 0, !!msg.truncated);
        break;
    }
  });

  /**
   * Render a batch of historical messages into a freshly opened tab.
   * Replaces whatever is already in the container (typically empty), then
   * appends start/end separators so it's clear what's history vs. live.
   */
  function renderReplay(convId, entries, totalCount, truncated) {
    const container = ensureContainer(convId);
    container.innerHTML = '';
    assistantBubbles.get(convId)?.clear();
    assistantBuffers.get(convId)?.clear();

    // Top banner.
    const banner = document.createElement('div');
    banner.className = 'msg system replay-sep replay-sep-start';
    if (entries.length === 0) {
      banner.textContent = '── No prior messages found in this session ──';
    } else if (truncated) {
      banner.textContent =
        `── Showing last ${entries.length} of ${totalCount} messages — earlier history continues server-side ──`;
    } else {
      banner.textContent = `── ${entries.length} historical message${entries.length === 1 ? '' : 's'} ──`;
    }
    container.appendChild(banner);

    for (const e of entries) {
      if (e.role === 'user') {
        if (e.text) appendMsg(convId, 'user', e.text);
        if (e.toolResult) appendToolResult(convId, e.toolResult.content, e.toolResult.isError);
      } else if (e.role === 'assistant') {
        if (e.text) appendMsg(convId, 'assistant', e.text);
        if (e.toolUse) appendTool(convId, e.toolUse.name, e.toolUse.input);
        if (e.question) {
          appendQuestion(convId, e.question);
          // Lock the question card — it was already answered in the past.
          const cards = container.querySelectorAll('.msg.question:not(.locked)');
          const last = cards[cards.length - 1];
          if (last) {
            last.classList.add('locked');
            last.querySelectorAll('.opt-btn, .opt-submit').forEach((b) => {
              b.setAttribute('disabled', 'true');
            });
          }
        }
      }
    }

    // Bottom separator + helpful hint.
    if (entries.length > 0) {
      const tail = document.createElement('div');
      tail.className = 'msg system replay-sep replay-sep-end';
      tail.textContent = '── End of history. Continue the conversation below. ──';
      container.appendChild(tail);
    }

    scrollToBottom(container);
  }

  // ---------- bootstrap ------------------------------------------------------

  setStatus('busy', 'connecting…');
  vscode.postMessage({ type: 'ready' });
  autoResize();
})();
