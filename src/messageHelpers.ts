import {
  AskUserQuestionInput,
  NormalizedOption,
  NormalizedQuestion,
} from './types';

/**
 * Strip the system-injected envelopes that wrap the first user message of an
 * IDE-driven session — these are noise in chat replay.
 */
export function stripWrappers(text: string): string {
  return text
    .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<ide_selection>[\s\S]*?<\/ide_selection>/gi, '');
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Coerce a `tool_result.content` block into a plain string. Claude variously
 * sends a string, a list of `{type:'text', text}` blocks, or arbitrary JSON.
 */
export function toolResultToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content == null) return String(content); // 'null' or 'undefined'
  if (Array.isArray(content)) {
    return content
      .map((c: unknown) => {
        if (c && typeof c === 'object') {
          const co = c as Record<string, unknown>;
          return (co.text as string) ?? (co.content as string) ?? '';
        }
        return String(c ?? '');
      })
      .join('');
  }
  try {
    // JSON.stringify(undefined) returns undefined, but the early return above
    // already handled that. For cyclic/unstringifiable values, fall through to
    // String() in the catch.
    const s = JSON.stringify(content);
    return typeof s === 'string' ? s : String(content);
  } catch {
    return String(content);
  }
}

/**
 * Normalize the various shapes Claude might send for AskUserQuestion.
 *
 * Possible shapes:
 *   { questions: [{ question, options: ["a","b"] }] }
 *   { questions: [{ header, question, multiSelect, options: [{label, description}, ...] }] }
 */
export function normalizeAskUserQuestion(
  toolUseId: string,
  raw: unknown,
): AskUserQuestionInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawQs = obj.questions ?? obj.question;
  const qs: unknown[] = Array.isArray(rawQs) ? rawQs : rawQs ? [rawQs] : [];
  if (qs.length === 0) return undefined;

  const out: NormalizedQuestion[] = [];
  for (const q of qs) {
    if (!q || typeof q !== 'object') continue;
    const qo = q as Record<string, unknown>;
    const questionText = (qo.question as string) ?? (qo.prompt as string) ?? '';
    const header = qo.header as string | undefined;
    const multi = !!qo.multiSelect;
    const rawOpts = qo.options;
    const opts: NormalizedOption[] = [];
    if (Array.isArray(rawOpts)) {
      for (const o of rawOpts) {
        if (typeof o === 'string') opts.push({ label: o });
        else if (o && typeof o === 'object') {
          const oo = o as Record<string, unknown>;
          const label = (oo.label as string) ?? (oo.value as string) ?? (oo.text as string);
          if (label) opts.push({ label, description: oo.description as string | undefined });
        }
      }
    }
    if (opts.length > 0 && questionText) {
      out.push({ header, question: questionText, multiSelect: multi, options: opts });
    }
  }
  if (out.length === 0) return undefined;
  return { toolUseId, questions: out };
}
