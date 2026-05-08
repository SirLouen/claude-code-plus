import * as vscode from 'vscode';
import { ChatViewProvider } from './chatProvider';

export function activate(context: vscode.ExtensionContext) {
  const provider = new ChatViewProvider(context);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('ccplus.clearChat', () => provider.clearChat()),
    vscode.commands.registerCommand('ccplus.newSession', () => provider.newSession()),
  );
}

export function deactivate() {
  // nothing to clean up — child processes are scoped per request
}
