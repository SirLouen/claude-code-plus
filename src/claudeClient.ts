import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as vscode from 'vscode';

/**
 * Streaming events emitted by ClaudeClient.
 */
export type ClaudeEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool_use'; toolUseId: string; name: string; input: unknown }
  | { kind: 'tool_result'; content: string; isError?: boolean }
  | { kind: 'system'; subtype: string; data: unknown }
  | { kind: 'error'; message: string }
  | {
      /** Snapshot of an assistant message's usage block — surfaces context size
       *  per turn so the UI can show "X% of context used" in the toolbar. */
      kind: 'usage';
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheCreationTokens: number;
    }
  | { kind: 'done'; sessionId?: string; durationMs?: number; cost?: number };

export interface SendOptions {
  prompt: string;
  cwd?: string;
  /** Resume an existing Claude session (multi-turn) */
  sessionId?: string;
  signal?: AbortSignal;
  onEvent: (event: ClaudeEvent) => void;
  /**
   * Per-call override for `--permission-mode`. When set, takes precedence over
   * the `ccplus.permissionMode` setting. Used by the Accept-permission flow to
   * retry a denied turn with `bypassPermissions` for a single send.
   */
  permissionModeOverride?: string;
}

/**
 * Wraps the `claude` CLI to stream responses as JSON events.
 * Uses the user's existing Claude Code subscription auth — no API key needed.
 */
export class ClaudeClient {
  private resolveBinary(): string {
    const configured = vscode.workspace.getConfiguration('ccplus').get<string>('claudeBinaryPath');
    if (configured && configured.trim().length > 0) {
      return configured;
    }
    // Rely on PATH lookup — `claude` ships as a global npm bin.
    return 'claude';
  }

  async send(opts: SendOptions): Promise<void> {
    const binary = this.resolveBinary();
    const cfg = vscode.workspace.getConfiguration('ccplus');
    const model = cfg.get<string>('model') ?? '';
    const effort = cfg.get<string>('effort') ?? '';
    const permissionMode =
      opts.permissionModeOverride ?? cfg.get<string>('permissionMode') ?? 'default';

    // `claude --print` runs non-interactively and emits stream-json events.
    // --include-partial-messages gives us token-level streaming for nicer UX.
    const args: string[] = [
      '--print',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
    ];

    if (model.trim()) {
      args.push('--model', model.trim());
    }
    // Effort: low | medium | high | xhigh | max. Empty string = CLI default.
    if (effort.trim()) {
      args.push('--effort', effort.trim());
    }
    // 'default' is the CLI's own default; only pass the flag when we override.
    if (permissionMode && permissionMode !== 'default') {
      args.push('--permission-mode', permissionMode);
    }
    if (opts.sessionId) {
      args.push('--resume', opts.sessionId);
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(binary, args, {
        cwd: opts.cwd,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      opts.onEvent({
        kind: 'error',
        message: `Failed to spawn '${binary}'. Is the Claude Code CLI installed and on your PATH?\n${(err as Error).message}`,
      });
      return;
    }

    const abortHandler = () => {
      child.kill('SIGTERM');
    };
    opts.signal?.addEventListener('abort', abortHandler);

    // Pipe the prompt in via stdin then close it.
    child.stdin.write(opts.prompt);
    child.stdin.end();

    let stdoutBuf = '';
    let sessionId: string | undefined;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      let idx: number;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        try {
          const evt = JSON.parse(line);
          this.dispatch(evt, opts.onEvent, (id) => (sessionId = id));
        } catch {
          // Not JSON — treat as raw text fragment.
          opts.onEvent({ kind: 'text', text: line });
        }
      }
    });

    let stderrBuf = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk;
    });

    await new Promise<void>((resolve) => {
      child.on('close', (code) => {
        opts.signal?.removeEventListener('abort', abortHandler);
        if (code !== 0 && stderrBuf.trim()) {
          opts.onEvent({ kind: 'error', message: stderrBuf.trim() });
        }
        opts.onEvent({ kind: 'done', sessionId });
        resolve();
      });
      child.on('error', (err) => {
        opts.onEvent({ kind: 'error', message: err.message });
      });
    });
  }

  private dispatch(
    evt: any,
    onEvent: (e: ClaudeEvent) => void,
    setSessionId: (id: string) => void,
  ) {
    // Claude Code stream-json envelope shapes:
    //   { type: 'system',    subtype: 'init', session_id, ... }
    //   { type: 'assistant', message: { content: [{type:'text'|'tool_use', ...}] } }
    //   { type: 'user',      message: { content: [{type:'tool_result', ...}] } }
    //   { type: 'stream_event', event: {...partial deltas...} }
    //   { type: 'result',    subtype, session_id, duration_ms, total_cost_usd, ... }
    if (!evt || typeof evt !== 'object') return;

    if (evt.type === 'system') {
      if (evt.session_id) setSessionId(evt.session_id);
      onEvent({ kind: 'system', subtype: evt.subtype ?? 'system', data: evt });
      return;
    }

    if (evt.type === 'stream_event' && evt.event) {
      const inner = evt.event;
      // Token-level text deltas: { type: 'content_block_delta', delta: { type:'text_delta', text } }
      if (inner.type === 'content_block_delta' && inner.delta?.type === 'text_delta') {
        onEvent({ kind: 'text', text: inner.delta.text ?? '' });
      }
      return;
    }

    if (evt.type === 'assistant' && evt.message?.content) {
      // Final assembled assistant message — may include tool_use blocks.
      // We already streamed text via stream_event, so only surface tool_use here.
      for (const block of evt.message.content) {
        if (block.type === 'tool_use') {
          onEvent({
            kind: 'tool_use',
            toolUseId: block.id ?? '',
            name: block.name,
            input: block.input,
          });
        }
      }
      // Surface the usage block so the toolbar can show "context %" live.
      // Each assistant message in a turn may have its own usage (after each
      // tool round-trip the input grows); we just push every one and let the
      // webview overwrite its "latest" snapshot.
      const u = evt.message.usage;
      const model = evt.message.model;
      if (u && typeof model === 'string') {
        onEvent({
          kind: 'usage',
          model,
          inputTokens: Number(u.input_tokens) || 0,
          outputTokens: Number(u.output_tokens) || 0,
          cacheReadTokens: Number(u.cache_read_input_tokens) || 0,
          cacheCreationTokens: Number(u.cache_creation_input_tokens) || 0,
        });
      }
      return;
    }

    if (evt.type === 'user' && evt.message?.content) {
      for (const block of evt.message.content) {
        if (block.type === 'tool_result') {
          const content = typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map((c: any) => c.text ?? '').join('')
              : JSON.stringify(block.content);
          onEvent({ kind: 'tool_result', content, isError: block.is_error });
        }
      }
      return;
    }

    if (evt.type === 'result') {
      if (evt.session_id) setSessionId(evt.session_id);
      onEvent({
        kind: 'done',
        sessionId: evt.session_id,
        durationMs: evt.duration_ms,
        cost: evt.total_cost_usd,
      });
      return;
    }
  }
}
