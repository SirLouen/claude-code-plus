/**
 * Markdown renderer — wraps `marked` + `highlight.js` (both loaded as separate
 * <script> tags before this bundle, exposing `window.marked` and `window.hljs`).
 */
import { escapeAttr, escapeHtml } from './utils';

declare global {
  interface Window {
    marked?: any;
    hljs?: any;
  }
}

const marked = window.marked;
const hljs = window.hljs;

export function setupMarked(): void {
  if (!marked || typeof marked.use !== 'function') return;
  marked.use({
    breaks: true,
    gfm: true,
    renderer: {
      code(token: any) {
        const raw = typeof token === 'object' ? token.text : (arguments as any)[0];
        const lang = typeof token === 'object' ? (token.lang || '') : ((arguments as any)[1] || '');
        const langTrimmed = String(lang).trim().split(/\s+/)[0];
        const code = String(raw ?? '');
        let highlighted: string;
        let resolvedLang = 'plaintext';
        try {
          if (langTrimmed && hljs?.getLanguage(langTrimmed)) {
            resolvedLang = langTrimmed;
            highlighted = hljs.highlight(code, { language: langTrimmed, ignoreIllegals: true }).value;
          } else if (hljs) {
            const auto = hljs.highlightAuto(code);
            resolvedLang = auto.language || 'plaintext';
            highlighted = auto.value;
          } else {
            highlighted = escapeHtml(code);
          }
        } catch {
          highlighted = escapeHtml(code);
        }
        return (
          `<div class="code-block" data-lang="${escapeAttr(resolvedLang)}">` +
            `<div class="code-toolbar">` +
              `<span class="code-lang">${escapeHtml(resolvedLang)}</span>` +
              `<button class="copy-btn" type="button" title="Copy">Copy</button>` +
            `</div>` +
            `<pre class="hljs"><code class="hljs language-${escapeAttr(resolvedLang)}">${highlighted}</code></pre>` +
          `</div>`
        );
      },
    },
  });
}

export function renderMarkdown(text: string): string {
  if (!marked) return escapeHtml(text);
  try {
    return marked.parse(text);
  } catch {
    return escapeHtml(text);
  }
}

/**
 * Inline-only variant — no surrounding `<p>` wrapping. Use for short bits of
 * Claude-authored prose embedded in custom UI (question text, option
 * descriptions) where a block `<p>` would add unwanted margin.
 */
export function renderMarkdownInline(text: string): string {
  if (!marked) return escapeHtml(text);
  try {
    return marked.parseInline(text);
  } catch {
    return escapeHtml(text);
  }
}
