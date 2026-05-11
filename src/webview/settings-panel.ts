/**
 * Settings popup anchored to the ⚙ button in the tab bar.
 *
 * Currently surfaces:
 *   - Model picker (round-trips through `set_model` to the extension, which
 *     persists the choice in `ccplus.model` global setting).
 *   - Per-conversation usage stats (read from `state.convUsage`, accumulated
 *     by index.ts on every `done` event).
 *   - Effort and Thinking are present as informational rows so the structure
 *     matches users' expectations from the official Claude UI, but they're
 *     read-only — `claude --print` doesn't expose dedicated flags for them
 *     (extended thinking is implicit in model choice today). When the CLI
 *     surface area grows we can wire them properly.
 */
import { post } from './bridge';
import { composer, settingsBtn } from './dom';
import { accountInfoState, accountUsageState, state, convUsage } from './state';
import { humanAgo, subscriptionLooksInconsistent } from './utils';

interface ModelOption {
  /** The string we ship to the CLI as `--model`. Empty = CLI default. */
  value: string;
  label: string;
  /** One-line characterization. */
  hint?: string;
  /** Implicit "extended thinking" availability — surfaced read-only. */
  thinking?: boolean;
}

// Hardcoded for now. When new models drop, we add them here.
const MODELS: ModelOption[] = [
  { value: '',                  label: 'Default (CLI default)',        hint: 'Whatever the CLI picks for the workspace' },
  { value: 'claude-opus-4-7',   label: 'Claude Opus 4.7',              hint: 'Highest capability, slowest, most expensive', thinking: true },
  { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6',            hint: 'Balanced — recommended for most coding tasks', thinking: true },
  { value: 'claude-haiku-4-5',  label: 'Claude Haiku 4.5',             hint: 'Fastest, cheapest, no extended thinking', thinking: false },
];

interface EffortOption {
  value: string;
  label: string;
  hint?: string;
}

// Mirrors the CLI's `--effort` flag.
const EFFORTS: EffortOption[] = [
  { value: '',       label: 'Default',       hint: 'Use the CLI default for the model' },
  { value: 'low',    label: 'Low',           hint: 'Fastest, cheapest' },
  { value: 'medium', label: 'Medium',        hint: 'Balanced' },
  { value: 'high',   label: 'High',          hint: 'More reasoning per turn' },
  { value: 'xhigh',  label: 'Extra high',    hint: 'Deeper analysis' },
  { value: 'max',    label: 'Maximum',       hint: 'Highest reasoning, slowest, most expensive' },
];

let popup: HTMLElement | undefined;
let visible = false;

settingsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (visible) hide();
  else open();
});
document.addEventListener('mousedown', (e) => {
  if (!visible || !popup) return;
  const t = e.target as Node;
  if (popup.contains(t) || settingsBtn.contains(t)) return;
  hide();
});
document.addEventListener('keydown', (e) => {
  if (visible && e.key === 'Escape') {
    e.preventDefault();
    hide();
  }
});

function open(): void {
  if (!popup) {
    popup = document.createElement('div');
    popup.id = 'settings-popup';
    popup.setAttribute('role', 'dialog');
    // Append as a child of #composer (which is `position: relative`) so the
    // popup's CSS `position: absolute` anchors above the toolbar, matching
    // the mode-picker popup's pattern. This replaces the previous
    // `position: fixed` + JS math approach, which could clip outside the
    // webview iframe in narrow side bars.
    composer.appendChild(popup);
    popup.addEventListener('click', onPopupClick);
  }
  popup.innerHTML = renderHtml();
  popup.hidden = false;
  visible = true;
  // Ask the extension for the account-wide rollup. The extension will reply
  // immediately with cached data (stale=true if older than 60s) and again
  // with fresh data when the recompute finishes.
  if (!accountUsageState.current) accountUsageState.loading = true;
  post({ type: 'request_account_usage' });
}

function hide(): void {
  if (popup) popup.hidden = true;
  visible = false;
}

/** Re-render in place if the popup is open (e.g. after a model change). */
function refresh(): void {
  if (visible && popup) popup.innerHTML = renderHtml();
}

/** Hook for index.ts to call when an incoming `done` event arrives, in case
 *  the popup is open and the usage section needs to update live. */
export function onUsageChanged(): void {
  refresh();
}

/** Hook for index.ts to call after `set_model` round-trips. */
export function onModelChanged(): void {
  refresh();
}

/** Hook for index.ts to call when an `account_usage` message arrives. */
export function onAccountUsageChanged(): void {
  refresh();
}

/** Hook for index.ts to call when an `account_info` message arrives. */
export function onAccountInfoChanged(): void {
  refresh();
}

function onPopupClick(e: Event): void {
  const t = e.target as HTMLElement;
  // IMPORTANT: check effort first — effort rows carry BOTH `.settings-effort-row`
  // and `.settings-model-row` (the latter only for shared styling), so the
  // model branch would otherwise swallow effort clicks and post an empty model.
  const effortRow = t.closest('.settings-effort-row') as HTMLElement | null;
  if (effortRow) {
    const value = effortRow.dataset.effort ?? '';
    if (value === state.currentEffort) return;
    post({ type: 'set_effort', effort: value });
    return;
  }
  const modelRow = t.closest('.settings-model-row') as HTMLElement | null;
  if (modelRow) {
    const value = modelRow.dataset.model ?? '';
    if (value === state.currentModel) return;
    post({ type: 'set_model', model: value });
    return;
  }
  const reauth = t.closest('[data-action="reauthenticate"]') as HTMLElement | null;
  if (reauth) {
    e.preventDefault();
    post({ type: 'reauthenticate' });
    hide();
    return;
  }
  const link = t.closest('.settings-link') as HTMLAnchorElement | null;
  if (link) {
    e.preventDefault();
    const url = link.dataset.url;
    if (url) post({ type: 'open_url', url });
    return;
  }
}

function renderHtml(): string {
  const usage = state.activeId ? convUsage.get(state.activeId) : undefined;
  const cost = (usage?.totalCostUsd ?? 0).toFixed(4);
  const turns = usage?.turnCount ?? 0;
  const durSec = Math.round((usage?.totalDurationMs ?? 0) / 100) / 10;

  const current = state.currentModel || '';
  const currentLabel =
    MODELS.find((m) => m.value === current)?.label ?? `Custom: ${current}`;
  const thinkingForCurrent = MODELS.find((m) => m.value === current)?.thinking;
  const thinkingLabel = thinkingForCurrent === undefined
    ? 'Model-dependent'
    : thinkingForCurrent ? 'On (model default)' : 'Off (model has no extended thinking)';

  const modelRows = MODELS.map((m) => {
    const checked = m.value === current ? 'checked' : '';
    const desc = m.hint ? `<span class="settings-model-hint">${escape(m.hint)}</span>` : '';
    return (
      `<button class="settings-model-row${m.value === current ? ' active' : ''}" type="button" data-model="${escape(m.value)}">` +
        `<span class="settings-radio${checked ? ' on' : ''}" aria-hidden="true"></span>` +
        `<span class="settings-model-body">` +
          `<span class="settings-model-name">${escape(m.label)}</span>` +
          desc +
        `</span>` +
      `</button>`
    );
  }).join('');

  const currentEffort = state.currentEffort || '';
  const effortRows = EFFORTS.map((e) => {
    const checked = e.value === currentEffort ? 'checked' : '';
    const desc = e.hint ? `<span class="settings-model-hint">${escape(e.hint)}</span>` : '';
    return (
      `<button class="settings-effort-row settings-model-row${e.value === currentEffort ? ' active' : ''}" type="button" data-effort="${escape(e.value)}">` +
        `<span class="settings-radio${checked ? ' on' : ''}" aria-hidden="true"></span>` +
        `<span class="settings-model-body">` +
          `<span class="settings-model-name">${escape(e.label)}</span>` +
          desc +
        `</span>` +
      `</button>`
    );
  }).join('');

  return `
    ${renderAccountSection()}

    <div class="settings-section">
      <div class="settings-section-head">Model</div>
      <div class="settings-current">${escape(currentLabel)}</div>
      ${modelRows}
    </div>

    <div class="settings-section">
      <div class="settings-section-head">Effort</div>
      ${effortRows}
    </div>

    <div class="settings-section">
      <div class="settings-section-head">Thinking</div>
      <div class="settings-row settings-row-disabled" title="Extended thinking is enabled per-model and isn't toggleable from the CLI today.">
        <span class="settings-row-label">${escape(thinkingLabel)}</span>
      </div>
    </div>

    <div class="settings-section">
      <div class="settings-section-head">Usage (this conversation)</div>
      <div class="settings-stat"><span>Cost</span><span class="settings-stat-value">$${cost}</span></div>
      <div class="settings-stat"><span>Turns</span><span class="settings-stat-value">${turns}</span></div>
      <div class="settings-stat"><span>Total duration</span><span class="settings-stat-value">${durSec}s</span></div>
    </div>

    <div class="settings-section">
      <div class="settings-section-head" title="Aggregated from local session JSONLs. For live 5-hour / weekly rate-limit progress, click 'Manage usage on claude.ai' in the Account section.">Usage (account, all sessions on disk)</div>
      ${renderAccountUsage()}
    </div>
  `;
}

/**
 * Top section — auth method, plan, rate-limit tier, org UUID, CLI version,
 * and the "Manage on claude.ai" escape hatch for the live usage page (which
 * the CLI doesn't expose to us locally).
 */
function renderAccountSection(): string {
  const a = accountInfoState.current;
  const rows: string[] = [];

  if (!a) {
    rows.push(`<div class="settings-stat settings-stat-loading"><span>Reading credentials…</span></div>`);
  } else {
    rows.push(
      `<div class="settings-stat"><span>Auth method</span><span class="settings-stat-value">${escape(a.authMethod)}</span></div>`,
    );
    if (a.planLabel) {
      rows.push(`<div class="settings-stat"><span>Plan</span><span class="settings-stat-value">${escape(a.planLabel)}</span></div>`);
    }
    if (a.rateLimitLabel) {
      rows.push(`<div class="settings-stat"><span>Rate limits</span><span class="settings-stat-value">${escape(a.rateLimitLabel)}</span></div>`);
    }
    if (a.credentialsMtime) {
      rows.push(
        `<div class="settings-stat" title="mtime of ~/.claude/.credentials.json — bumped by the CLI on every OAuth token refresh.">` +
          `<span>Refreshed</span><span class="settings-stat-value">${escape(humanAgo(a.credentialsMtime))}</span>` +
        `</div>`,
      );
    }
    // Plan vs rate-limit mismatch usually means the user upgraded but the
    // CLI hasn't re-signed in yet. Surface a fix-it hint inline.
    if (subscriptionLooksInconsistent(a.subscriptionType, a.rateLimitTier)) {
      rows.push(
        `<div class="settings-warning" title="Plan and rate-limit tier disagree — the OAuth credentials file stamps the tier at sign-in and doesn't refresh on plan changes.">` +
          `<span class="settings-warning-icon" aria-hidden="true">⚠</span>` +
          `<span class="settings-warning-text">Plan and rate-limit tier disagree — re-authenticate to refresh.</span>` +
        `</div>`,
      );
    }
    if (a.organizationUuid) {
      // UUIDs are long; use ellipsis-friendly mono.
      const short = a.organizationUuid.slice(0, 8) + '…';
      rows.push(
        `<div class="settings-stat" title="${escape(a.organizationUuid)}">` +
          `<span>Organization</span><span class="settings-stat-value">${escape(short)}</span>` +
        `</div>`,
      );
    }
    if (a.claudeCodeVersion) {
      rows.push(`<div class="settings-stat"><span>Claude Code</span><span class="settings-stat-value">v${escape(a.claudeCodeVersion)}</span></div>`);
    }
  }

  // The manage-on-claude.ai link — same destination as the official extension.
  const url = a?.manageUrl ?? 'https://claude.ai/settings/usage';
  rows.push(
    `<a class="settings-link" href="#" data-url="${escape(url)}" title="${escape(url)}">` +
      `Manage usage on claude.ai →` +
    `</a>`,
  );
  rows.push(
    `<button class="settings-link settings-link-button" type="button" data-action="reauthenticate" ` +
      `title="Runs 'claude auth logout && claude auth login' in a new terminal — refreshes the cached plan + rate-limit tier.">` +
      `Re-authenticate (opens terminal) →` +
    `</button>`,
  );

  return `
    <div class="settings-section">
      <div class="settings-section-head">Account</div>
      ${rows.join('')}
    </div>
  `;
}

/**
 * Account-wide usage rollup — turn counts only (cost dropped: subscription
 * users don't pay per turn, and the live 5h/weekly progress lives on
 * claude.ai/settings/usage).
 */
function renderAccountUsage(): string {
  const u = accountUsageState.current;
  if (!u) {
    return `<div class="settings-stat settings-stat-loading"><span>Computing…</span></div>`;
  }

  const parts: string[] = [];
  parts.push(
    `<div class="settings-stat"><span>Total turns</span><span class="settings-stat-value">${u.totalTurns.toLocaleString()}</span></div>`,
    `<div class="settings-stat"><span>Sessions on disk</span><span class="settings-stat-value">${u.totalSessions.toLocaleString()}</span></div>`,
  );

  if (u.byModel.length > 0) {
    parts.push(`<div class="settings-stat-sep">Per model (turns)</div>`);
    for (const m of u.byModel.slice(0, 6)) {
      const turns = `${m.turnCount.toLocaleString()}`;
      const tokensM = m.outputTokens > 0
        ? `${(m.outputTokens / 1_000_000).toFixed(1)}M out`
        : '';
      parts.push(
        `<div class="settings-model-stat">` +
          `<span class="settings-model-stat-name">${escape(m.model)}</span>` +
          `<span class="settings-model-stat-meta">${tokensM}</span>` +
          `<span class="settings-stat-value">${turns}</span>` +
        `</div>`,
      );
    }
  }

  if (u.stale) {
    parts.push(`<div class="settings-stat-foot">Updating…</div>`);
  } else {
    const ageSec = Math.max(0, Math.round((Date.now() - u.computedAt) / 1000));
    parts.push(`<div class="settings-stat-foot">Computed ${ageSec}s ago</div>`);
  }
  return parts.join('');
}

function escape(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
