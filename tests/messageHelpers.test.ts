import { describe, expect, it } from 'vitest';
import { normalizeAskUserQuestion, stripWrappers, toolResultToText } from '../src/messageHelpers';

describe('stripWrappers', () => {
  it('removes ide_opened_file wrappers', () => {
    const out = stripWrappers(
      '<ide_opened_file>The user opened /foo</ide_opened_file>\nReal prompt'
    );
    expect(out.trim()).toBe('Real prompt');
  });

  it('removes system-reminder wrappers (case-insensitive)', () => {
    const out = stripWrappers(
      '<system-reminder>Note: …</SYSTEM-REMINDER>actual question?'
    );
    expect(out.trim()).toBe('actual question?');
  });

  it('removes ide_selection wrappers', () => {
    const out = stripWrappers(
      'Look at this <ide_selection>line 42</ide_selection> please.'
    );
    expect(out.replace(/\s+/g, ' ').trim()).toBe('Look at this  please.'.replace(/\s+/g, ' ').trim());
  });

  it('passes through unwrapped text untouched', () => {
    expect(stripWrappers('hello world')).toBe('hello world');
  });
});

describe('toolResultToText', () => {
  it('returns string content as-is', () => {
    expect(toolResultToText('plain string')).toBe('plain string');
  });

  it('joins array of {text} blocks', () => {
    expect(toolResultToText([{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }]))
      .toBe('hello world');
  });

  it('falls back to JSON.stringify for arbitrary objects', () => {
    expect(toolResultToText({ a: 1, b: 'x' })).toBe('{"a":1,"b":"x"}');
  });

  it('coerces null/undefined safely', () => {
    expect(toolResultToText(null)).toBe('null');
    expect(toolResultToText(undefined)).toBe(String(undefined));
  });
});

describe('normalizeAskUserQuestion', () => {
  it('returns undefined for non-objects', () => {
    expect(normalizeAskUserQuestion('id', null)).toBeUndefined();
    expect(normalizeAskUserQuestion('id', 'string')).toBeUndefined();
  });

  it('handles the simple {questions:[{question, options:[strings]}]} shape', () => {
    const out = normalizeAskUserQuestion('tu1', {
      questions: [{ question: 'Pick one?', options: ['A', 'B', 'C'] }],
    });
    expect(out).toBeDefined();
    expect(out!.toolUseId).toBe('tu1');
    expect(out!.questions).toHaveLength(1);
    const q = out!.questions[0];
    expect(q.question).toBe('Pick one?');
    expect(q.multiSelect).toBe(false);
    expect(q.options.map((o) => o.label)).toEqual(['A', 'B', 'C']);
  });

  it('handles the rich {header, multiSelect, options:[{label,description}]} shape', () => {
    const out = normalizeAskUserQuestion('tu2', {
      questions: [{
        header: 'Language',
        question: 'Which?',
        multiSelect: true,
        options: [
          { label: 'TS', description: 'Typed JS' },
          { label: 'Py', description: 'Pythonic' },
        ],
      }],
    });
    const q = out!.questions[0];
    expect(q.header).toBe('Language');
    expect(q.multiSelect).toBe(true);
    expect(q.options).toHaveLength(2);
    expect(q.options[0]).toEqual({ label: 'TS', description: 'Typed JS' });
  });

  it('drops questions with empty options or missing text', () => {
    expect(normalizeAskUserQuestion('id', { questions: [{ question: 'Q?', options: [] }] }))
      .toBeUndefined();
    expect(normalizeAskUserQuestion('id', { questions: [{ options: ['A'] }] }))
      .toBeUndefined();
  });

  it('accepts a single object instead of an array (lenient)', () => {
    const out = normalizeAskUserQuestion('id', {
      question: { question: 'just one', options: ['yes', 'no'] },
    });
    expect(out!.questions).toHaveLength(1);
  });
});
