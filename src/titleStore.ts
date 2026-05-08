import * as vscode from 'vscode';

const PREFIX = 'ccplus.title:';

/**
 * Persist user-edited conversation titles, keyed by Claude session id.
 * Lives in extension globalState so titles survive workspace reloads.
 */
export class TitleStore {
  constructor(private readonly state: vscode.Memento) {}

  get(sessionId: string | undefined): string | undefined {
    if (!sessionId) return undefined;
    return this.state.get<string>(PREFIX + sessionId);
  }

  async set(sessionId: string, title: string): Promise<void> {
    const trimmed = title.trim();
    if (!trimmed) {
      await this.state.update(PREFIX + sessionId, undefined);
      return;
    }
    await this.state.update(PREFIX + sessionId, trimmed);
  }

  async clear(sessionId: string): Promise<void> {
    await this.state.update(PREFIX + sessionId, undefined);
  }
}
