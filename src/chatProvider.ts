import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ClaudeClient, ClaudeEvent } from './claudeClient';
import { listSessions, readSessionForReplay, sessionFilePath } from './sessionStore';
import { TitleStore } from './titleStore';
import { loadWorkspaceFiles } from './workspaceFiles';
import { loadAccountUsage, type AccountUsage } from './usageStats';
import { loadAccountInfo, CREDENTIALS_PATH, MANAGE_USAGE_URL } from './accountInfo';
import { normalizeAskUserQuestion } from './messageHelpers';
import {
  AnswerForQuestion,
  AskUserQuestionInput,
  ConvStatus,
  ConversationInfo,
  ImageAttachment,
  InboundMessage,
  OutboundMessage,
  SessionListItem,
} from './types';

interface Conversation {
  id: string;
  sessionId?: string;
  /** Auto-derived title from first user message. */
  title: string;
  /** User-supplied title; if set, takes precedence over `title`. */
  customTitle?: string;
  status: ConvStatus;
  cwd?: string;
  createdAt: number;
  abort?: AbortController;
  /** Question awaiting an answer (drives the 'waiting' status). */
  pendingQuestion?: AskUserQuestionInput;
  /** msgId of the assistant bubble currently being streamed (for done meta). */
  currentMsgId?: string;
  /**
   * One-shot permission override applied on the next send only — used by the
   * Accept-permission button to retry a denied turn with `bypassPermissions`,
   * then reverted to the configured mode.
   */
  nextTurnPermissionOverride?: string;
  /** The most recent user prompt; used as the retry target when Accept fires. */
  lastUserPrompt?: string;
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'ccplus.chatView';

  private view?: vscode.WebviewView;
  private readonly client = new ClaudeClient();
  private readonly titles: TitleStore;
  /**
   * Last-broadcast slash-command list, joined into a single string. Used to
   * avoid re-posting the identical list on every turn's `system/init` event.
   */
  private lastSlashCommandsKey = '';

  /** Cached account-wide usage rollup. ~1-2 s to compute on a heavy user; we
   *  serve cached results for `USAGE_CACHE_TTL_MS` and recompute in the
   *  background when stale. */
  private accountUsage?: AccountUsage;
  private accountUsageInflight?: Promise<AccountUsage>;
  private static readonly USAGE_CACHE_TTL_MS = 60_000;

  /** CLI version captured from the first `system/init` event we see. Surfaced
   *  in the Account section of the settings popup. */
  private claudeCodeVersion?: string;

  private readonly conversations = new Map<string, Conversation>();
  private order: string[] = [];
  private activeId?: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.titles = new TitleStore(context.globalState);
  }

  // ------------------------------------------------------------------ resolve

  resolveWebviewView(webviewView: vscode.WebviewView): void | Thenable<void> {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };
    webviewView.webview.html = this.renderHtml(webviewView.webview);

    // Watch the workspace for added/removed/renamed files so the @-mention
    // palette stays current. Debounce: many file ops fire dozens of events
    // in a burst (e.g. `npm install`); we only need to re-broadcast once.
    let refreshTimer: NodeJS.Timeout | undefined;
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        this.broadcastWorkspaceFiles();
      }, 500);
    };
    this.context.subscriptions.push(
      vscode.workspace.onDidCreateFiles(scheduleRefresh),
      vscode.workspace.onDidDeleteFiles(scheduleRefresh),
      vscode.workspace.onDidRenameFiles(scheduleRefresh),
      vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    );

    // Watch ~/.claude/.credentials.json so account info (auth method, plan,
    // tier, refreshed-at) live-updates after `claude auth login` finishes —
    // no reload needed. We use fs.watchFile (polling) instead of fs.watch so
    // the watcher survives the file being re-created during logout/login.
    const credentialsListener = (): void => { this.broadcastAccountInfo(); };
    fs.watchFile(CREDENTIALS_PATH, { interval: 2000 }, credentialsListener);
    this.context.subscriptions.push({
      dispose: () => fs.unwatchFile(CREDENTIALS_PATH, credentialsListener),
    });

    // Active-editor / selection tracker — drives the file-context chip in the
    // composer toolbar. Selection change fires on every cursor move, so we
    // debounce slightly to avoid spamming the webview while the user drags.
    let editorTimer: NodeJS.Timeout | undefined;
    const scheduleEditorBroadcast = () => {
      if (editorTimer) clearTimeout(editorTimer);
      editorTimer = setTimeout(() => {
        editorTimer = undefined;
        this.broadcastEditorContext();
      }, 80);
    };
    this.context.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(scheduleEditorBroadcast),
      vscode.window.onDidChangeTextEditorSelection(scheduleEditorBroadcast),
    );

    webviewView.webview.onDidReceiveMessage((msg: InboundMessage) => {
      switch (msg.type) {
        case 'ready':
          this.handleReady();
          break;
        case 'send':
          this.handleSend(msg.convId, msg.msgId, msg.text, msg.attachments);
          break;
        case 'cancel':
          this.handleCancel(msg.convId);
          break;
        case 'new_conversation':
          this.createConversation(true);
          break;
        case 'switch_conversation':
          this.setActive(msg.convId);
          break;
        case 'close_conversation':
          this.closeConversation(msg.convId);
          break;
        case 'mark_seen':
          this.markSeen(msg.convId);
          break;
        case 'answer':
          this.handleAnswer(msg.convId, msg.toolUseId, msg.msgId, msg.answers);
          break;
        case 'list_sessions':
          this.handleListSessions();
          break;
        case 'open_session':
          this.openSession(msg.sessionId, msg.title, msg.cwd);
          break;
        case 'rename_conversation':
          this.handleRename(msg.convId, msg.title);
          break;
        case 'open_settings':
          vscode.commands.executeCommand(
            'workbench.action.openSettings',
            msg.section ?? '@ext:sirlouen.claude-code-plus',
          );
          break;
        case 'set_permission_mode':
          this.handleSetPermissionMode(msg.mode);
          break;
        case 'set_model':
          this.handleSetModel(msg.model);
          break;
        case 'set_effort':
          this.handleSetEffort(msg.effort);
          break;
        case 'request_account_usage':
          this.handleRequestAccountUsage();
          break;
        case 'open_url':
          // Restrict to https — we never want to be tricked into launching
          // a `file://` or `vscode:` URL from webview-supplied input.
          if (typeof msg.url === 'string' && msg.url.startsWith('https://')) {
            vscode.env.openExternal(vscode.Uri.parse(msg.url));
          }
          break;
        case 'reauthenticate': {
          // Open a terminal and run the CLI's logout/login flow. We can't
          // do this headlessly — `claude auth login` opens a browser for
          // OAuth, which requires the user's interaction. The file watcher
          // on ~/.claude/.credentials.json (registered in resolveWebviewView)
          // will pick up the post-login changes automatically and re-broadcast
          // the account info, so the popup updates without a reload.
          const term = vscode.window.createTerminal('CC Plus: Re-authenticate');
          term.show();
          term.sendText('claude auth logout && claude auth login');
          break;
        }
        case 'accept_permission':
          this.handleAcceptPermission(msg.convId, msg.msgId);
          break;
        case 'cancel_permission':
          /* visual-only — no extension action needed */
          break;
      }
    });
  }

  // ---------------------------------------------------------- title commands

  public clearChat() {
    if (!this.activeId) return;
    this.post({ type: 'cleared', convId: this.activeId });
  }

  public newSession() {
    this.createConversation(true);
  }

  // ----------------------------------------------------------- handle:* impls

  private handleReady() {
    if (this.conversations.size === 0) {
      this.createConversation(true);
    }
    const cfg = vscode.workspace.getConfiguration('ccplus');
    this.post({
      type: 'init',
      cwd: this.workspaceRoot(),
      binary: cfg.get<string>('claudeBinaryPath') || 'claude (auto)',
      permissionMode: cfg.get<string>('permissionMode') ?? 'acceptEdits',
      model: cfg.get<string>('model') ?? '',
      effort: cfg.get<string>('effort') ?? '',
    });
    this.broadcastConversations();
    // Kick off the workspace-files load asynchronously — the @-mention palette
    // becomes useful as soon as this resolves (~tens of ms for typical repos).
    this.broadcastWorkspaceFiles();
    // Account info from local credentials — fast file read, no API call.
    this.broadcastAccountInfo();
    // Seed the editor-context chip with whatever's already focused.
    this.broadcastEditorContext();
  }

  /**
   * Snapshot the active text editor (file path + selection range, if any) and
   * ship it as the `editor_context` chip. We deliberately ignore non-file
   * URIs (Output panel, Settings, our own webview, virtual schemes from
   * extensions) — those aren't useful as @-mention targets.
   */
  private broadcastEditorContext(): void {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') {
      this.post({ type: 'editor_context', payload: undefined });
      return;
    }
    const uri = editor.document.uri;
    const rel = vscode.workspace.asRelativePath(uri, false);
    // POSIX slashes for the @-mention regardless of host OS.
    const relPath = rel.split(path.sep).join('/');
    const fileLabel = path.basename(uri.fsPath);

    let selection: { startLine: number; endLine: number } | undefined;
    const sel = editor.selection;
    if (sel && !sel.isEmpty) {
      // VS Code lines are 0-indexed; convert to 1-indexed for display.
      // If the selection ends at column 0 of a line, the visual selection
      // doesn't actually include that line — round it down.
      const startLine = sel.start.line + 1;
      const endLineRaw = sel.end.character === 0 ? sel.end.line : sel.end.line + 1;
      const endLine = Math.max(startLine, endLineRaw);
      selection = { startLine, endLine };
    }
    this.post({ type: 'editor_context', payload: { relPath, fileLabel, selection } });
  }

  /**
   * Enumerate the workspace once and ship the path list to the @-mention
   * palette. Errors are swallowed (palette just stays empty). Re-runs are
   * triggered by FS-event watchers registered in `resolveWebviewView`.
   */
  private async broadcastWorkspaceFiles(): Promise<void> {
    try {
      const files = await loadWorkspaceFiles();
      this.post({ type: 'workspace_files', files });
    } catch {
      /* swallow */
    }
  }

  private async handleSend(
    convId: string,
    msgId: string,
    text: string,
    attachments?: ImageAttachment[],
  ) {
    const conv = this.conversations.get(convId);
    if (!conv) return;

    // Auto-title from the first user message.
    if (conv.title === 'New chat' && text.trim()) {
      conv.title = truncateTitle(text);
    }
    conv.abort?.abort();
    conv.abort = new AbortController();
    conv.currentMsgId = msgId;
    conv.pendingQuestion = undefined;
    // Remember the user's text so a later "Accept permission" can retry it.
    if (text.trim()) conv.lastUserPrompt = text;
    // Consume the one-shot override (if any) so it only affects this send.
    const permissionModeOverride = conv.nextTurnPermissionOverride;
    conv.nextTurnPermissionOverride = undefined;
    this.setStatus(conv, 'thinking');

    // Materialize any clipboard images to disk and prepend @path references
    // so Claude's `@filepath` syntax pulls them into the turn as image inputs.
    let prompt = text;
    if (attachments && attachments.length > 0) {
      try {
        const refs = await this.materializeAttachments(conv.id, msgId, attachments);
        if (refs.length > 0) {
          prompt = `${refs.map((p) => `@${p}`).join('\n')}\n\n${text}`;
        }
      } catch (err) {
        this.post({
          type: 'error',
          convId: conv.id,
          msgId,
          text: `Could not save pasted image(s): ${(err as Error).message}`,
        });
      }
    }

    const onEvent = (evt: ClaudeEvent) => this.routeEvent(conv, msgId, evt);

    try {
      await this.client.send({
        prompt,
        cwd: conv.cwd ?? this.workspaceRoot(),
        sessionId: conv.sessionId,
        signal: conv.abort.signal,
        onEvent,
        permissionModeOverride,
      });
    } catch (err) {
      this.post({ type: 'error', convId: conv.id, msgId, text: (err as Error).message });
      this.setStatus(conv, 'error');
    }
  }

  /**
   * Decode each base64 image into `os.tmpdir()/ccplus/<convId>/<msgId>-<n>.<ext>`
   * and return absolute paths. We don't clean these up — the OS reaps tmpdir.
   */
  private async materializeAttachments(
    convId: string,
    msgId: string,
    attachments: ImageAttachment[],
  ): Promise<string[]> {
    const dir = path.join(os.tmpdir(), 'ccplus', convId);
    await fs.promises.mkdir(dir, { recursive: true });

    const written: string[] = [];
    let i = 0;
    for (const att of attachments) {
      const ext = mimeToExt(att.mimeType) || extFromName(att.name) || 'png';
      const filePath = path.join(dir, `${msgId}-${i}.${ext}`);
      await fs.promises.writeFile(filePath, Buffer.from(att.base64, 'base64'));
      written.push(filePath);
      i++;
    }
    return written;
  }

  private handleCancel(convId: string) {
    const conv = this.conversations.get(convId);
    if (!conv) return;
    conv.abort?.abort();
    conv.pendingQuestion = undefined;
    this.setStatus(conv, 'idle');
  }

  private handleAnswer(
    convId: string,
    _toolUseId: string,
    msgId: string,
    answers: AnswerForQuestion[],
  ) {
    const conv = this.conversations.get(convId);
    if (!conv || !conv.pendingQuestion) return;

    // Format the user's choices as a quote-style follow-up message so that the
    // assistant (when resumed) clearly sees which question got which answer.
    const lines: string[] = ['[My answers to the questions you asked]'];
    for (const a of answers) {
      lines.push('');
      lines.push(`> ${a.question}`);
      if (a.selections.length === 1) {
        lines.push(a.selections[0]);
      } else if (a.selections.length > 1) {
        lines.push(a.selections.map((s) => `- ${s}`).join('\n'));
      } else {
        lines.push('(no selection)');
      }
    }
    const text = lines.join('\n');

    conv.pendingQuestion = undefined;
    this.handleSend(conv.id, msgId, text);
  }

  // -------------------------------------------------- sessions / rename

  private async handleListSessions() {
    try {
      // Scope to the current workspace's project dir. If there's no workspace
      // open, fall through to "all projects" (better than showing nothing).
      const records = await listSessions({
        cwd: this.workspaceRoot(),
        limit: 300,
      });
      const list: SessionListItem[] = records.map((r) => ({
        id: r.id,
        title: this.titles.get(r.id) ?? r.title,
        cwd: r.cwd,
        cwdLabel: r.cwdLabel,
        lastActivity: r.lastActivity,
      }));
      this.post({ type: 'sessions', list });
    } catch (err) {
      this.post({ type: 'sessions', list: [] });
      vscode.window.showWarningMessage(
        `CC Plus: failed to load session history — ${(err as Error).message}`,
      );
    }
  }

  /**
   * Open an existing Claude session as a new tab and replay its history into
   * the UI. The next `send` on this conversation will spawn
   * `claude --resume <sessionId>` so the assistant picks up the prior
   * conversation server-side.
   */
  private async openSession(sessionId: string, title: string, cwd?: string) {
    // If we already have a tab pointing at this session, just focus it.
    for (const c of this.conversations.values()) {
      if (c.sessionId === sessionId) {
        this.setActive(c.id);
        return;
      }
    }
    const conv = this.createConversation(true);
    conv.sessionId = sessionId;
    conv.title = this.titles.get(sessionId) ?? title;
    conv.cwd = cwd ?? this.workspaceRoot();
    this.broadcastConversations();

    // Resolve the JSONL path. Prefer the cwd we got from the session record
    // (accurate); fall back to workspace cwd.
    const filePath = sessionFilePath(conv.cwd ?? '', sessionId);

    try {
      const replay = await readSessionForReplay(filePath, 200);
      this.post({
        type: 'replay',
        convId: conv.id,
        entries: replay.entries,
        totalCount: replay.totalCount,
        truncated: replay.truncated,
      });
    } catch (err) {
      this.post({
        type: 'system',
        convId: conv.id,
        text: `(Could not replay history: ${(err as Error).message})`,
      });
    }
  }

  private async handleRename(convId: string, rawTitle: string) {
    const conv = this.conversations.get(convId);
    if (!conv) return;
    const trimmed = rawTitle.trim();
    if (!trimmed) {
      conv.customTitle = undefined;
      if (conv.sessionId) await this.titles.clear(conv.sessionId);
    } else {
      conv.customTitle = trimmed;
      if (conv.sessionId) await this.titles.set(conv.sessionId, trimmed);
    }
    this.broadcastConversations();
  }

  // ---------------------------------------- permission mode + retry-on-accept

  /**
   * Persist the new permission mode globally and tell the webview to update
   * its picker + status bar. Writing at Global scope (not Workspace) so the
   * choice follows the user across projects, mirroring how Claude's own UI
   * treats this setting.
   */
  private async handleSetPermissionMode(mode: string) {
    const valid = new Set(['default', 'acceptEdits', 'bypassPermissions', 'plan']);
    if (!valid.has(mode)) return;
    await vscode.workspace
      .getConfiguration('ccplus')
      .update('permissionMode', mode, vscode.ConfigurationTarget.Global);
    this.post({ type: 'permission_mode', mode });
  }

  /**
   * Persist the model choice globally and notify the webview. Empty string
   * means "let the CLI use its default" — we store it as `''` rather than
   * `undefined` because VSCode's settings layer treats empty string as a real
   * value while `undefined` would re-inherit any defaults defined elsewhere.
   */
  private async handleSetModel(model: string) {
    const trimmed = (model ?? '').trim();
    await vscode.workspace
      .getConfiguration('ccplus')
      .update('model', trimmed, vscode.ConfigurationTarget.Global);
    this.post({ type: 'model', model: trimmed });
  }

  /**
   * Persist the effort level globally and notify the webview. Empty string =
   * "let CLI use its default". Valid values mirror the CLI's `--effort` flag.
   */
  private async handleSetEffort(effort: string) {
    const valid = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max']);
    const trimmed = (effort ?? '').trim();
    if (!valid.has(trimmed)) return;
    await vscode.workspace
      .getConfiguration('ccplus')
      .update('effort', trimmed, vscode.ConfigurationTarget.Global);
    this.post({ type: 'effort', effort: trimmed });
  }

  /**
   * Serve cached usage immediately if fresh; otherwise post the stale snapshot
   * (so the popup has *something* to show right away) and recompute in the
   * background, posting again when done. The recompute is single-flight via
   * `accountUsageInflight`.
   */
  private handleRequestAccountUsage(): void {
    const now = Date.now();
    const cache = this.accountUsage;
    const fresh =
      cache && now - cache.computedAt < ChatViewProvider.USAGE_CACHE_TTL_MS;

    if (cache) {
      this.broadcastAccountUsage(cache, !fresh);
    }
    if (fresh) return;

    if (!this.accountUsageInflight) {
      this.accountUsageInflight = loadAccountUsage();
      this.accountUsageInflight
        .then((u) => {
          this.accountUsage = u;
          this.broadcastAccountUsage(u, false);
        })
        .catch(() => {
          /* swallow — keep last cache */
        })
        .finally(() => {
          this.accountUsageInflight = undefined;
        });
    }
  }

  /**
   * Read account info from `~/.claude/.credentials.json` and ship to the
   * webview for the Account section of the settings popup. Called once on
   * `ready` and again the first time we see a `claude_code_version` in a
   * `system/init` event (so the version line populates without waiting for
   * the user to send a turn).
   */
  private async broadcastAccountInfo(): Promise<void> {
    try {
      const info = await loadAccountInfo();
      this.post({
        type: 'account_info',
        authMethod: info.authMethod,
        subscriptionType: info.subscriptionType,
        planLabel: info.planLabel,
        rateLimitTier: info.rateLimitTier,
        rateLimitLabel: info.rateLimitLabel,
        organizationUuid: info.organizationUuid,
        manageUrl: MANAGE_USAGE_URL,
        claudeCodeVersion: this.claudeCodeVersion,
        credentialsMtime: info.credentialsMtime,
      });
    } catch {
      /* swallow — popup will just lack the Account section */
    }
  }

  private broadcastAccountUsage(u: AccountUsage, stale: boolean): void {
    // Filter `<synthetic>` and other zero-cost noise from the per-model list,
    // but keep them counted in totals so nothing silently disappears.
    const byModel = u.byModel
      .filter((m) => m.model !== '<synthetic>' && m.turnCount > 0)
      .map((m) => ({
        model: m.model,
        estimatedCostUsd: m.estimatedCostUsd,
        turnCount: m.turnCount,
        outputTokens: m.outputTokens,
      }));
    this.post({
      type: 'account_usage',
      totalCostUsd: u.totalCostUsd,
      totalTurns: u.totalTurns,
      totalSessions: u.totalSessions,
      byModel,
      computedAt: u.computedAt,
      stale,
    });
  }

  /**
   * "Accept" on a permission-denied card. Retries the last user prompt with
   * a one-shot `bypassPermissions` override so Claude can re-attempt the
   * blocked tool call. The override is consumed on the next send.
   */
  private handleAcceptPermission(convId: string, msgId: string) {
    const conv = this.conversations.get(convId);
    if (!conv) return;
    conv.nextTurnPermissionOverride = 'bypassPermissions';
    const retryPrompt =
      conv.lastUserPrompt
        ? conv.lastUserPrompt
        : 'Approved — please proceed with the action you tried.';
    this.handleSend(conv.id, msgId, retryPrompt);
  }

  // ---------------------------------------------------------- event routing

  private routeEvent(conv: Conversation, msgId: string, evt: ClaudeEvent) {
    switch (evt.kind) {
      case 'text':
        this.post({ type: 'append', convId: conv.id, msgId, text: evt.text });
        break;

      case 'tool_use': {
        // Detect AskUserQuestion specially.
        if (evt.name === 'AskUserQuestion') {
          const q = normalizeAskUserQuestion(evt.toolUseId, evt.input);
          if (q) {
            conv.pendingQuestion = q;
            this.post({ type: 'question', convId: conv.id, payload: q });
            this.setStatus(conv, 'waiting');
            // Don't also render as a generic tool_use card.
            return;
          }
        }
        this.post({
          type: 'tool_use',
          convId: conv.id,
          payload: { name: evt.name, input: evt.input },
        });
        break;
      }

      case 'tool_result':
        this.post({
          type: 'tool_result',
          convId: conv.id,
          payload: { content: evt.content, isError: !!evt.isError },
        });
        break;

      case 'usage':
        // Pass through verbatim — webview maintains its own per-conv latest.
        this.post({
          type: 'usage',
          convId: conv.id,
          model: evt.model,
          inputTokens: evt.inputTokens,
          outputTokens: evt.outputTokens,
          cacheReadTokens: evt.cacheReadTokens,
          cacheCreationTokens: evt.cacheCreationTokens,
        });
        break;

      case 'system':
        if (evt.subtype === 'init') {
          const data = evt.data as {
            session_id?: string;
            model?: string;
            slash_commands?: string[];
            claude_code_version?: string;
          };
          if (data.session_id) {
            conv.sessionId = data.session_id;
            // Pick up any persisted custom title for this session.
            const stored = this.titles.get(data.session_id);
            if (stored) conv.customTitle = stored;
          }
          // Forward the live slash-command list so the composer's palette
          // can offer skill-contributed commands too (not just the built-ins).
          if (Array.isArray(data.slash_commands) && data.slash_commands.length > 0) {
            this.broadcastSlashCommands(data.slash_commands);
          }
          // First time we see the CLI version, surface it in account info.
          if (data.claude_code_version && !this.claudeCodeVersion) {
            this.claudeCodeVersion = data.claude_code_version;
            this.broadcastAccountInfo();
          }
          this.post({
            type: 'system',
            convId: conv.id,
            text: `Session: ${data.session_id ?? '(unknown)'} • model: ${data.model ?? '?'}`,
          });
          this.broadcastConversations();
        }
        break;

      case 'error':
        this.post({ type: 'error', convId: conv.id, msgId, text: evt.message });
        this.setStatus(conv, 'error');
        break;

      case 'done':
        if (evt.sessionId) conv.sessionId = evt.sessionId;
        this.post({
          type: 'done',
          convId: conv.id,
          msgId,
          payload: {
            durationMs: evt.durationMs,
            cost: evt.cost,
            sessionId: evt.sessionId,
          },
        });
        // If the assistant left an unanswered AskUserQuestion, stay 'waiting'.
        if (conv.pendingQuestion) {
          this.setStatus(conv, 'waiting');
        } else {
          this.setStatus(conv, 'done');
        }
        break;
    }
  }

  // ----------------------------------------------------------- conv lifecycle

  private createConversation(makeActive: boolean): Conversation {
    const id = 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const conv: Conversation = {
      id,
      title: 'New chat',
      status: 'idle',
      cwd: this.workspaceRoot(),
      createdAt: Date.now(),
    };
    this.conversations.set(id, conv);
    this.order.push(id);
    if (makeActive) this.activeId = id;
    this.broadcastConversations();
    return conv;
  }

  private closeConversation(id: string) {
    const conv = this.conversations.get(id);
    if (!conv) return;
    conv.abort?.abort();
    this.conversations.delete(id);
    this.order = this.order.filter((cid) => cid !== id);
    if (this.activeId === id) {
      this.activeId = this.order[this.order.length - 1];
    }
    if (this.conversations.size === 0) {
      this.createConversation(true);
    } else {
      this.broadcastConversations();
    }
  }

  private setActive(id: string) {
    if (!this.conversations.has(id)) return;
    this.activeId = id;
    this.markSeen(id);
  }

  private markSeen(id: string) {
    const conv = this.conversations.get(id);
    if (!conv) return;
    // 'done' is the "look at me — I have new content" indicator.
    // Once the user visits the tab, fade it back to idle.
    if (conv.status === 'done') {
      this.setStatus(conv, 'idle');
    } else {
      this.broadcastConversations();
    }
  }

  private setStatus(conv: Conversation, status: ConvStatus) {
    conv.status = status;
    this.broadcastConversations();
  }

  private broadcastConversations() {
    const list: ConversationInfo[] = this.order
      .map((id) => this.conversations.get(id))
      .filter((c): c is Conversation => !!c)
      .map((c) => ({
        id: c.id,
        sessionId: c.sessionId,
        title: c.customTitle ?? c.title,
        status: c.status,
      }));
    this.post({ type: 'conversations', list, activeId: this.activeId });
  }

  /**
   * Forward the live slash-command list (built-ins + skill-contributed) to
   * the webview's slash-palette. Deduplicates against the last-broadcast list
   * so we don't churn the popup on every turn's init event.
   */
  private broadcastSlashCommands(commands: string[]) {
    const sorted = [...commands].sort();
    const key = sorted.join('|');
    if (key === this.lastSlashCommandsKey) return;
    this.lastSlashCommandsKey = key;
    this.post({ type: 'slash_commands', commands: sorted });
  }

  // ---------------------------------------------------------------- helpers

  private workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  private post(msg: OutboundMessage) {
    this.view?.webview.postMessage(msg);
  }

  // -------------------------------------------------------------- HTML shell

  private renderHtml(webview: vscode.Webview): string {
    const nonce = randomNonce();
    const mediaUri = (file: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', file));

    const cssUri = mediaUri('main.css');
    const jsUri = mediaUri('main.js');
    const markedUri = mediaUri('lib/marked.umd.js');
    const hljsUri = mediaUri('lib/highlight.min.js');
    const hljsThemeUri = mediaUri('lib/hljs-dark.min.css');

    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
    ].join('; ');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <link rel="stylesheet" href="${hljsThemeUri}" />
  <link rel="stylesheet" href="${cssUri}" />
  <title>Claude Code Plus</title>
</head>
<body>
  <div id="app">
    <header id="status-bar">
      <span class="dot" id="status-dot"></span>
      <span id="status-text">connecting…</span>
    </header>

    <nav id="tabs" aria-label="Conversations">
      <div id="tab-strip" role="tablist"></div>
      <button id="settings-btn" type="button" title="Model and usage" aria-label="Model and usage">⚙</button>
      <button id="history-btn" type="button" title="Browse past sessions" aria-label="Browse past sessions">⌚</button>
      <button id="new-tab" type="button" title="New conversation" aria-label="New conversation">+</button>
    </nav>

    <main id="messages-host" aria-live="polite">
      <div id="sessions-panel" hidden role="dialog" aria-label="Past sessions">
        <div id="sessions-head">
          <input id="sessions-search" type="search" placeholder="Filter past sessions…" autocomplete="off" />
          <button id="sessions-close" type="button" title="Close" aria-label="Close">×</button>
        </div>
        <div id="sessions-list" role="listbox"></div>
        <div id="sessions-empty" hidden>No sessions found.</div>
      </div>
    </main>

    <footer id="composer">
      <textarea
        id="input"
        rows="1"
        placeholder="Ask Claude anything… (Enter to send, Shift+Enter for newline)"
        autofocus></textarea>
      <button id="send" title="Send (Enter)">▶</button>
    </footer>
  </div>
  <script nonce="${nonce}" src="${markedUri}"></script>
  <script nonce="${nonce}" src="${hljsUri}"></script>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }
}

// =================================================================== helpers

function randomNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

function truncateTitle(text: string, max = 36): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.length > max ? trimmed.slice(0, max - 1) + '…' : trimmed;
}

/** Map a MIME type to a sensible file extension for clipboard image saving. */
function mimeToExt(mime: string | undefined): string | undefined {
  if (!mime) return undefined;
  switch (mime.toLowerCase()) {
    case 'image/png':  return 'png';
    case 'image/jpeg':
    case 'image/jpg':  return 'jpg';
    case 'image/gif':  return 'gif';
    case 'image/webp': return 'webp';
    case 'image/bmp':  return 'bmp';
    case 'image/svg+xml': return 'svg';
    default: return undefined;
  }
}

/** Extract the file extension from a name, lowercase, no dot. */
function extFromName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const i = name.lastIndexOf('.');
  if (i < 0 || i === name.length - 1) return undefined;
  return name.slice(i + 1).toLowerCase();
}

