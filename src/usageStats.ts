import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Per-model token + cost rollup, summed across every assistant message in
 * every session JSONL on disk.
 *
 * Important: `result` events (with `total_cost_usd`) are `--print`-only and
 * are NOT persisted in interactive session JSONLs. So we can't read cost
 * directly — we sum tokens from each assistant message's `usage` block and
 * multiply by a public-pricing table to estimate cost.
 *
 * For Claude Code subscription users this is "what the API would cost",
 * not what they actually pay. The settings panel labels it accordingly.
 */

export interface ModelUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  estimatedCostUsd: number;
  turnCount: number;
}

export interface AccountUsage {
  byModel: ModelUsage[]; // sorted by cost desc
  totalCostUsd: number;
  totalTurns: number;
  totalSessions: number;
  /** Files we couldn't price (unknown model names). */
  uncostedModels: string[];
  computedAt: number;
}

interface ModelPricing {
  input: number;       // USD per million input tokens
  output: number;      // USD per million output tokens
  cacheRead: number;   // USD per million cache-read tokens
  cacheWrite: number;  // USD per million cache-creation tokens
}

/**
 * Best-effort public pricing as of 2026. Subscription users don't actually
 * pay these — these are for "what would this have cost on the raw API".
 * Keep names matching the model strings the assistant messages report.
 */
const PRICING: Record<string, ModelPricing> = {
  // Opus 4.x family — premium
  'claude-opus-4-7':       { input: 15,  output: 75,  cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-opus-4-6':       { input: 15,  output: 75,  cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-opus-4-5':       { input: 15,  output: 75,  cacheRead: 1.5, cacheWrite: 18.75 },
  // 1M context window variants charge ~2× when over 200K tokens used
  'claude-opus-4-7[1m]':   { input: 30,  output: 150, cacheRead: 3.0, cacheWrite: 37.5 },
  // Sonnet 4.x family
  'claude-sonnet-4-6':     { input: 3,   output: 15,  cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4-5':     { input: 3,   output: 15,  cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4-6[1m]': { input: 6,   output: 22.5, cacheRead: 0.6, cacheWrite: 7.5 },
  // Haiku 4.x family — cheapest
  'claude-haiku-4-5':      { input: 1,   output: 5,   cacheRead: 0.1, cacheWrite: 1.25 },
};

/**
 * Look up pricing, tolerating dated suffixes (e.g. `claude-haiku-4-5-20251001`)
 * by stripping them before retrying.
 */
function priceFor(model: string): ModelPricing | undefined {
  if (PRICING[model]) return PRICING[model];
  const stripped = model.replace(/-\d{8}$/, '');
  if (PRICING[stripped]) return PRICING[stripped];
  return undefined;
}

function costOf(u: ModelUsage, p: ModelPricing): number {
  const M = 1_000_000;
  return (
    (u.inputTokens          * p.input)      / M +
    (u.outputTokens         * p.output)     / M +
    (u.cacheReadTokens      * p.cacheRead)  / M +
    (u.cacheCreationTokens  * p.cacheWrite) / M
  );
}

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

export async function loadAccountUsage(): Promise<AccountUsage> {
  const byModelMap = new Map<string, ModelUsage>();
  let totalTurns = 0;
  let totalSessions = 0;

  let projectDirs: string[];
  try {
    projectDirs = await fs.promises.readdir(PROJECTS_DIR);
  } catch {
    return emptyResult();
  }

  for (const projDir of projectDirs) {
    const dir = path.join(PROJECTS_DIR, projDir);
    let files: string[];
    try {
      const stat = await fs.promises.stat(dir);
      if (!stat.isDirectory()) continue;
      files = await fs.promises.readdir(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const filePath = path.join(dir, f);
      totalSessions++;
      try {
        const data = await fs.promises.readFile(filePath, 'utf8');
        for (const line of data.split('\n')) {
          // Quick rejection without paying the JSON parse cost: only
          // assistant lines have what we need.
          if (line.length < 32) continue;
          if (!line.includes('"type":"assistant"')) continue;
          let j: any;
          try {
            j = JSON.parse(line);
          } catch {
            continue;
          }
          if (j?.type !== 'assistant') continue;
          const model: string | undefined = j.message?.model;
          const u = j.message?.usage;
          if (!model || !u) continue;
          const slot = byModelMap.get(model) ?? {
            model,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            estimatedCostUsd: 0,
            turnCount: 0,
          };
          slot.inputTokens         += Number(u.input_tokens) || 0;
          slot.outputTokens        += Number(u.output_tokens) || 0;
          slot.cacheReadTokens     += Number(u.cache_read_input_tokens) || 0;
          slot.cacheCreationTokens += Number(u.cache_creation_input_tokens) || 0;
          slot.turnCount += 1;
          byModelMap.set(model, slot);
          totalTurns++;
        }
      } catch {
        /* skip unreadable files */
      }
    }
  }

  let totalCostUsd = 0;
  const uncostedModels: string[] = [];
  for (const [model, slot] of byModelMap) {
    const p = priceFor(model);
    if (p) {
      slot.estimatedCostUsd = costOf(slot, p);
      totalCostUsd += slot.estimatedCostUsd;
    } else {
      uncostedModels.push(model);
    }
  }

  const byModel = [...byModelMap.values()].sort(
    (a, b) => b.estimatedCostUsd - a.estimatedCostUsd || b.turnCount - a.turnCount,
  );

  return {
    byModel,
    totalCostUsd,
    totalTurns,
    totalSessions,
    uncostedModels,
    computedAt: Date.now(),
  };
}

function emptyResult(): AccountUsage {
  return {
    byModel: [],
    totalCostUsd: 0,
    totalTurns: 0,
    totalSessions: 0,
    uncostedModels: [],
    computedAt: Date.now(),
  };
}
