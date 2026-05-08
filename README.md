# Claude Code Plus

A VSCode extension that puts a **Claude Code chat in the side bar**, backed by your existing Claude Code CLI subscription.

## What this first mock includes

1. **Sidebar tab — "CC Plus"** — registered as its own activity-bar container (drag it to the right side bar if you want it there alongside Claude Code / Chat).
2. **Bottom chat composer** — auto-growing textarea, `Enter` to send, `Shift+Enter` for newline, send button doubles as a stop button while a request is in flight.
3. **Subscription auth via the `claude` CLI** — the extension spawns `claude --print --output-format=stream-json` per request, so it inherits whatever subscription / OAuth login your CLI is already using. No API key needed.

Streaming text deltas, tool-use events and tool results are all rendered live, including run cost + duration once the turn completes.

## Requirements

- VS Code `>=1.85`
- The `claude` CLI on `PATH` (`claude --version` should work). Override with the `ccplus.claudeBinaryPath` setting if it isn't.
- Node 18+ to build.

## Run it (development)

```bash
cd /home/mcamargo/src/vscode/claude-code-plus
npm install
npm run compile
```

Then in VS Code:

1. Open this folder.
2. Press **F5** — a new "Extension Development Host" window launches with CC Plus loaded.
3. Click the **CC Plus** icon in the activity bar of the dev-host window.

## Settings

| Setting | Default | Notes |
|---|---|---|
| `ccplus.claudeBinaryPath` | _(empty → PATH)_ | Absolute path to a specific `claude` binary |
| `ccplus.model` | _(empty → CLI default)_ | e.g. `claude-sonnet-4-6`, `claude-opus-4-7` |

## Roadmap (what's next)

This is intentionally minimal. Likely follow-ups:

- Slash command palette (`/clear`, `/compact`, `/model`, …)
- File @-mention autocomplete from the workspace
- Inline diff rendering for `Edit`/`Write` tool calls
- Permission prompt UI (instead of relying on CLI's default-allow modes)
- Session list / resume picker
- Markdown rendering in assistant bubbles
