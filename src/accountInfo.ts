import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Read the bits of account state Claude Code persists locally. We deliberately
 * do NOT call any Claude.ai API (Cloudflare blocks naïve auth-bearer requests
 * anyway, and the binary doesn't expose a usable usage endpoint) — for the
 * live 5-hour / weekly-rate-limit progress, we surface a "Manage on claude.ai"
 * link instead, opening the same page the official extension links to.
 */

export interface AccountInfo {
  /** "Claude AI (OAuth)" | "API key" | "unknown" — derived from `apiKeySource` /
   *  presence of OAuth credentials. */
  authMethod: string;
  /** "max" | "pro" | "free" | "team" | "enterprise" | undefined */
  subscriptionType?: string;
  /** Friendly plan label, e.g. "Claude Max". */
  planLabel?: string;
  /** e.g. "default_claude_max_5x". */
  rateLimitTier?: string;
  /** Friendly tier label, e.g. "5×". */
  rateLimitLabel?: string;
  /** UUID — only thing exposed locally; the real org name lives server-side. */
  organizationUuid?: string;
  /** OAuth access expires at ms epoch — useful for "session expires in N min" UX. */
  expiresAt?: number;
  /** `mtime` of the credentials file in ms epoch. The CLI bumps this on token
   *  refresh — useful for spotting whether OAuth has been touched recently. */
  credentialsMtime?: number;
  /** CLI version string from system/init (passed in separately, not read here). */
}

export const CREDENTIALS_PATH = path.join(os.homedir(), '.claude', '.credentials.json');

export async function loadAccountInfo(): Promise<AccountInfo> {
  let creds: any = {};
  let credentialsMtime: number | undefined;
  try {
    const [data, stat] = await Promise.all([
      fs.promises.readFile(CREDENTIALS_PATH, 'utf8'),
      fs.promises.stat(CREDENTIALS_PATH),
    ]);
    creds = JSON.parse(data);
    credentialsMtime = stat.mtimeMs;
  } catch {
    // No credentials file → either logged out or using API key via env.
    return { authMethod: 'unknown' };
  }

  const oa = creds.claudeAiOauth ?? {};
  const subType: string | undefined = oa.subscriptionType;
  const tier: string | undefined = oa.rateLimitTier;

  return {
    authMethod: oa.accessToken ? 'Claude AI (OAuth)' : 'unknown',
    subscriptionType: subType,
    planLabel: planLabelFor(subType),
    rateLimitTier: tier,
    rateLimitLabel: rateLimitLabelFor(tier),
    organizationUuid: typeof creds.organizationUuid === 'string' ? creds.organizationUuid : undefined,
    expiresAt: typeof oa.expiresAt === 'number' ? oa.expiresAt : undefined,
    credentialsMtime,
  };
}

function planLabelFor(subType: string | undefined): string | undefined {
  if (!subType) return undefined;
  const map: Record<string, string> = {
    free: 'Free',
    pro: 'Claude Pro',
    max: 'Claude Max',
    team: 'Claude Team',
    enterprise: 'Claude Enterprise',
  };
  return map[subType] ?? subType;
}

function rateLimitLabelFor(tier: string | undefined): string | undefined {
  if (!tier) return undefined;
  // Tier strings observed: "default_claude_max_5x", "default_claude_max_20x", "default_claude_pro", …
  const m = /(\d+)x$/.exec(tier);
  if (m) return `${m[1]}×`;
  return tier;
}

/** The page the official extension links to for live rate-limit progress. */
export const MANAGE_USAGE_URL = 'https://claude.ai/settings/usage';
