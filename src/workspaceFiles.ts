import * as vscode from 'vscode';

/**
 * Standard exclusions — keeps the file list focused on user code rather than
 * package outputs / vendored deps. We don't read `files.exclude` from settings
 * because some teammates exclude things like `*.test.ts` that they actually
 * want to @-mention.
 */
const DEFAULT_EXCLUDE =
  '{**/node_modules/**,**/.git/**,**/out/**,**/dist/**,**/build/**,**/.next/**,**/.nuxt/**,**/coverage/**,**/.vscode-test/**,**/*.vsix,**/.DS_Store}';

/** Hard cap on the result set so very large monorepos don't ship 100k paths. */
const DEFAULT_LIMIT = 5000;

/**
 * Enumerate workspace files relative to the workspace root. Returns
 * alphabetically sorted relative paths. Empty array if no workspace is open
 * or if `findFiles` errors.
 */
export async function loadWorkspaceFiles(maxResults = DEFAULT_LIMIT): Promise<string[]> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return [];

  let uris: vscode.Uri[];
  try {
    uris = await vscode.workspace.findFiles('**/*', DEFAULT_EXCLUDE, maxResults);
  } catch {
    return [];
  }

  const paths = uris.map((u) => vscode.workspace.asRelativePath(u, false));
  paths.sort((a, b) => a.localeCompare(b));
  return paths;
}
