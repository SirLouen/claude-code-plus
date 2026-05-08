import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeAskUserQuestion, stripWrappers, toolResultToText } from './messageHelpers';
import { AskUserQuestionInput } from './types';

export interface SessionRecord {
  id: string;
  title: string;
  cwd: string;
  cwdLabel: string;
  filePath: string;
  lastActivity: number; // ms epoch
  /** Approximate count of user+assistant message records (not parts). */
  messageCount?: number;
}

export interface ListSessionsOptions {
  /** When set, only sessions whose project dir matches this cwd are returned. */
  cwd?: string;
  limit?: number;
}

export interface ReplayEntry {
  role: 'user' | 'assistant';
  /** Plain text for user; markdown for assistant. */
  text?: string;
  toolUse?: { name: string; input: unknown };
  question?: AskUserQuestionInput;
  toolResult?: { content: string; isError: boolean };
  timestamp?: string;
}

export interface ReplayResult {
  entries: ReplayEntry[];
  totalCount: number;
  truncated: boolean;
}

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

/**
 * Mirror of Claude Code's directory encoding: every `/` in the cwd becomes `-`.
 * Lossy on decode (folders containing `-` collide), but accurate on encode —
 * which is all we need for *finding* a project dir from the current cwd.
 */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/\//g, '-');
}

export function sessionFilePath(cwd: string, sessionId: string): string {
  return path.join(PROJECTS_DIR, encodeProjectDir(cwd), `${sessionId}.jsonl`);
}

/**
 * Scan the on-disk Claude Code project tree and return one record per session
 * file (`*.jsonl`). Sorted by last activity, newest first.
 *
 * If `cwd` is set, only the matching project directory is scanned (much
 * cheaper than walking every project).
 */
export async function listSessions(opts: ListSessionsOptions = {}): Promise<SessionRecord[]> {
  const limit = opts.limit ?? 200;
  const records: SessionRecord[] = [];

  let projectDirs: string[];
  if (opts.cwd) {
    const encoded = encodeProjectDir(opts.cwd);
    const dir = path.join(PROJECTS_DIR, encoded);
    try {
      const stat = await fs.promises.stat(dir);
      if (!stat.isDirectory()) return records;
      projectDirs = [encoded];
    } catch {
      return records;
    }
  } else {
    try {
      projectDirs = await fs.promises.readdir(PROJECTS_DIR);
    } catch {
      return records;
    }
  }

  await Promise.all(
    projectDirs.map(async (projDir) => {
      const dir = path.join(PROJECTS_DIR, projDir);
      let files: string[];
      try {
        const stat = await fs.promises.stat(dir);
        if (!stat.isDirectory()) return;
        files = await fs.promises.readdir(dir);
      } catch {
        return;
      }
      const jsonlFiles = files.filter((f) => f.endsWith('.jsonl'));

      await Promise.all(
        jsonlFiles.map(async (f) => {
          const filePath = path.join(dir, f);
          try {
            const fstat = await fs.promises.stat(filePath);
            const id = f.replace(/\.jsonl$/, '');
            const meta = await readSessionMetaCheap(filePath);
            const cwd = meta.cwd ?? decodeProjectDir(projDir);
            // Title priority:
            //   1. customTitle  (user set via /title or `claude --name`)
            //   2. aiTitle      (Claude auto-generated)
            //   3. firstUserText (fallback — first non-wrapper text we saw)
            //   4. "Untitled"   (matches Claude's official picker for stub sessions)
            const resolved =
              meta.customTitle || meta.title || meta.firstUserText || 'Untitled';
            records.push({
              id,
              title: resolved,
              cwd,
              cwdLabel: pathLabel(cwd),
              filePath,
              lastActivity: fstat.mtimeMs,
            });
          } catch {
            /* skip */
          }
        }),
      );
    }),
  );

  records.sort((a, b) => b.lastActivity - a.lastActivity);
  return records.slice(0, limit);
}

/**
 * Scan a JSONL file looking for the metadata that drives the sessions panel:
 *   - {"type":"custom-title","customTitle":"..."}  → user-set name (highest priority)
 *   - {"type":"ai-title","aiTitle":"..."}          → Claude-generated title
 *   - {"type":"user", message:{ content:[{text}]}, cwd } → fallback title + cwd
 *
 * Important nuances learned from real Claude Code sessions:
 * 1. Both `ai-title` and `custom-title` lines may appear *multiple* times in a
 *    single file — Claude rewrites the title as the conversation evolves. We
 *    take the LAST occurrence of each.
 * 2. `custom-title` is always appended near the very end of the file (100%
 *    offset in every real session we've checked) — even files ≥13 MB. So we
 *    must do a tail read; head-only scanning misses every renamed session.
 * 3. `ai-title` can sit deep into a long file (observed up to ~3.8 MB), so we
 *    cap the head read at 4 MiB.
 * 4. The first user message of an IDE-driven session is sometimes just an
 *    `<ide_opened_file>` envelope with no real text — walk to the next user
 *    message that actually has content.
 *
 * Combined cost: at most 4 MiB head + 256 KiB tail per file, with early reuse
 * when files are smaller than 4 MiB. ≤1 s cold across 100+ sessions.
 */
async function readSessionMetaCheap(
  filePath: string,
): Promise<{
  title?: string;        // aiTitle
  customTitle?: string;  // user-set name (via /title or claude --name)
  firstUserText?: string;
  cwd?: string;
}> {
  const fd = await fs.promises.open(filePath, 'r');
  try {
    const stat = await fd.stat();
    const fileSize = stat.size;
    const HEAD_MAX = Math.min(fileSize, 4 * 1024 * 1024);
    const TAIL_SIZE = Math.min(fileSize, 256 * 1024);
    const CHUNK = 256 * 1024;

    let title: string | undefined;
    let customTitle: string | undefined;
    let firstUserText: string | undefined;
    let cwd: string | undefined;

    const tryExtractFirstUserText = (j: any): void => {
      if (firstUserText) return;
      const content = j.message?.content;
      if (!Array.isArray(content)) return;
      for (const c of content) {
        if (c?.type === 'text' && typeof c.text === 'string') {
          const cleaned = stripWrappers(c.text).trim();
          if (cleaned) {
            firstUserText = cleaned.replace(/\s+/g, ' ').slice(0, 90);
            return;
          }
        }
      }
    };

    const processLine = (line: string): void => {
      if (!line.trim()) return;
      let j: any;
      try {
        j = JSON.parse(line);
      } catch {
        return;
      }
      if (j.type === 'custom-title' && typeof j.customTitle === 'string') {
        customTitle = j.customTitle.trim();
      } else if (j.type === 'ai-title' && typeof j.aiTitle === 'string') {
        title = j.aiTitle.trim();
      } else if (j.type === 'user') {
        if (typeof j.cwd === 'string' && !cwd) cwd = j.cwd;
        tryExtractFirstUserText(j);
      }
    };

    // ---- Head pass: gets cwd + early aiTitle / customTitle ----
    {
      let buffered = '';
      let read = 0;
      const buf = Buffer.alloc(CHUNK);

      while (read < HEAD_MAX) {
        const want = Math.min(CHUNK, HEAD_MAX - read);
        const { bytesRead } = await fd.read(buf, 0, want, read);
        if (!bytesRead) break;
        read += bytesRead;
        buffered += buf.subarray(0, bytesRead).toString('utf8');

        let nl: number;
        while ((nl = buffered.indexOf('\n')) !== -1) {
          const line = buffered.slice(0, nl);
          buffered = buffered.slice(nl + 1);
          processLine(line);
        }
      }
    }

    // ---- Tail pass: catches custom-title appended near EOF (the common case) ----
    // Skip when the head already covered the whole file.
    if (fileSize > HEAD_MAX) {
      const tailStart = fileSize - TAIL_SIZE;
      const buf = Buffer.alloc(TAIL_SIZE);
      await fd.read(buf, 0, TAIL_SIZE, tailStart);
      const tailStr = buf.toString('utf8');
      // Drop the partial first line (we likely started mid-line).
      const firstNl = tailStr.indexOf('\n');
      const lines = (firstNl >= 0 ? tailStr.slice(firstNl + 1) : tailStr).split('\n');
      for (const line of lines) {
        processLine(line);
      }
    }

    return { title, customTitle, firstUserText, cwd };
  } finally {
    await fd.close();
  }
}

/**
 * Replay a Claude session — parse the JSONL and return user/assistant turns
 * suitable for re-rendering in the chat UI. Up to `max` most-recent entries.
 */
export async function readSessionForReplay(
  filePath: string,
  max = 200,
): Promise<ReplayResult> {
  let data: string;
  try {
    data = await fs.promises.readFile(filePath, 'utf8');
  } catch {
    return { entries: [], totalCount: 0, truncated: false };
  }

  const entries: ReplayEntry[] = [];

  for (const line of data.split('\n')) {
    if (!line.trim()) continue;
    let j: any;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }

    const ts = typeof j.timestamp === 'string' ? j.timestamp : undefined;

    if (j.type === 'user') {
      const content = j.message?.content;
      if (!Array.isArray(content)) continue;

      let pending = '';
      const flushPending = () => {
        if (pending.trim()) entries.push({ role: 'user', text: pending.trim(), timestamp: ts });
        pending = '';
      };

      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          const cleaned = stripWrappers(block.text);
          if (cleaned.trim()) pending += (pending ? '\n\n' : '') + cleaned;
        } else if (block.type === 'tool_result') {
          flushPending();
          entries.push({
            role: 'user',
            toolResult: {
              content: toolResultToText(block.content),
              isError: !!block.is_error,
            },
            timestamp: ts,
          });
        }
      }
      flushPending();
    } else if (j.type === 'assistant') {
      const content = j.message?.content;
      if (!Array.isArray(content)) continue;

      let pending = '';
      const flushPending = () => {
        if (pending.trim()) entries.push({ role: 'assistant', text: pending, timestamp: ts });
        pending = '';
      };

      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          pending += block.text;
        } else if (block.type === 'tool_use') {
          flushPending();
          if (block.name === 'AskUserQuestion') {
            const q = normalizeAskUserQuestion(block.id ?? '', block.input);
            if (q) {
              entries.push({ role: 'assistant', question: q, timestamp: ts });
              continue;
            }
          }
          entries.push({
            role: 'assistant',
            toolUse: { name: block.name, input: block.input },
            timestamp: ts,
          });
        }
        // 'thinking' blocks are intentionally skipped.
      }
      flushPending();
    }
  }

  const totalCount = entries.length;
  const sliced = entries.slice(-max);
  return {
    entries: sliced,
    totalCount,
    truncated: totalCount > sliced.length,
  };
}

/**
 * Best-effort decode for an encoded project directory like
 * `-home-mcamargo-src-vscode-claude-code-plus`. The encoding is lossy
 * (folder names containing `-` collide with path separators), so prefer
 * the `cwd` we extract from the JSONL when available.
 */
function decodeProjectDir(name: string): string {
  return name.replace(/^-/, '/').replace(/-/g, '/');
}

function pathLabel(p: string): string {
  return path.basename(p) || p;
}
