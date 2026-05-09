/**
 * AskUserQuestion card — single-select / multi-select / multi-question UI.
 */
import type { AskUserQuestionInput } from '../types';
import { post } from './bridge';
import { appendMsg, ensureContainer, scrollToBottom } from './containers';
import { renderMarkdownInline } from './markdown';
import { state, assistantBubbles, assistantBuffers } from './state';
import { newId } from './utils';

export function appendQuestion(convId: string, payload: AskUserQuestionInput): void {
  const container = ensureContainer(convId);
  const card = document.createElement('div');
  card.className = 'msg question';
  card.dataset.toolUseId = payload.toolUseId;

  // Simple = single question that's single-select. Allows instant submit on click.
  const isSimple = payload.questions.length === 1 && !payload.questions[0].multiSelect;
  card.dataset.simple = isSimple ? '1' : '0';

  payload.questions.forEach((q, qIdx) => {
    const block = document.createElement('div');
    block.className = 'question-block';
    block.dataset.multiSelect = q.multiSelect ? '1' : '0';
    block.dataset.questionText = q.question;
    block.dataset.qIdx = String(qIdx);

    if (q.header) {
      const h = document.createElement('div');
      h.className = 'question-header';
      h.textContent = q.header;
      block.appendChild(h);
    }
    const qt = document.createElement('div');
    qt.className = 'question-text';
    // Render the question prose as inline markdown — Claude often uses
    // `code` and **bold** in question wording.
    qt.innerHTML = renderMarkdownInline(q.question);
    if (q.multiSelect) {
      const badge = document.createElement('span');
      badge.className = 'q-badge';
      badge.textContent = 'multi-select';
      qt.appendChild(badge);
    }
    block.appendChild(qt);

    const opts = document.createElement('div');
    opts.className = 'question-options';
    q.options.forEach((o) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn';
      btn.dataset.qIdx = String(qIdx);
      // Important: keep `data-label` as the *raw* option text — that's what
      // gets shipped back to Claude as the answer. Only the visible label /
      // description get rich-rendered.
      btn.dataset.label = o.label;
      const labelEl = document.createElement('div');
      labelEl.className = 'opt-label';
      labelEl.innerHTML = renderMarkdownInline(o.label);
      btn.appendChild(labelEl);
      if (o.description) {
        const d = document.createElement('div');
        d.className = 'opt-desc';
        d.innerHTML = renderMarkdownInline(o.description);
        btn.appendChild(d);
      }
      opts.appendChild(btn);
    });
    block.appendChild(opts);

    card.appendChild(block);
  });

  if (!isSimple) {
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'opt-submit';
    submit.textContent = 'Submit answers';
    submit.disabled = true;
    card.appendChild(submit);
  }

  container.appendChild(card);
  scrollToBottom(container);
}

function allBlocksAnswered(card: Element): boolean {
  const blocks = card.querySelectorAll('.question-block');
  for (const b of blocks) {
    if (b.querySelectorAll('.opt-btn.selected').length === 0) return false;
  }
  return true;
}

function refreshSubmitState(card: Element): void {
  const submit = card.querySelector(':scope > .opt-submit') as HTMLButtonElement | null;
  if (!submit) return;
  submit.disabled = !allBlocksAnswered(card);
}

function gatherAnswers(card: Element): Array<{ question: string; selections: string[] }> {
  const blocks = card.querySelectorAll('.question-block');
  const answers: Array<{ question: string; selections: string[] }> = [];
  blocks.forEach((block) => {
    const question = (block as HTMLElement).dataset.questionText || '';
    const selections = Array.from(block.querySelectorAll('.opt-btn.selected'))
      .map((b) => (b as HTMLElement).dataset.label || '')
      .filter(Boolean);
    answers.push({ question, selections });
  });
  return answers;
}

export function lockQuestionCard(convId: string, finalChoices: string[]): void {
  const container = ensureContainer(convId);
  const card = container.querySelector('.msg.question:not(.locked)');
  if (!card) return;
  card.classList.add('locked');
  card.querySelectorAll('.opt-btn, .opt-submit').forEach((b) => {
    (b as HTMLButtonElement).setAttribute('disabled', 'true');
  });
  if (finalChoices && finalChoices.length) {
    const echo = document.createElement('div');
    echo.className = 'question-answer';
    echo.textContent = '→ ' + finalChoices.join(', ');
    card.appendChild(echo);
  }
}

function submitAnswers(
  card: Element,
  toolUseId: string,
  answers: Array<{ question: string; selections: string[] }>,
): void {
  if (!state.activeId) return;
  const flat = answers.flatMap((a) => a.selections);
  lockQuestionCard(state.activeId, flat);

  const msgId = newId();
  const bubble = appendMsg(state.activeId, 'assistant', '', msgId);
  assistantBubbles.get(state.activeId)?.set(msgId, bubble);
  assistantBuffers.get(state.activeId)?.set(msgId, '');

  post({
    type: 'answer',
    convId: state.activeId,
    toolUseId,
    msgId,
    answers,
  });
}

/**
 * Click handling for option buttons + the card-level submit. Returns true if
 * the click was handled (so the caller can short-circuit further checks).
 */
export function handleQuestionClick(target: HTMLElement): boolean {
  const optBtn = target.closest('.opt-btn');
  if (optBtn) {
    const card = optBtn.closest('.msg.question');
    const block = optBtn.closest('.question-block');
    if (!card || !block || card.classList.contains('locked')) return true;
    const multi = block.getAttribute('data-multi-select') === '1';
    const isSimple = (card as HTMLElement).dataset.simple === '1';

    if (multi) {
      optBtn.classList.toggle('selected');
    } else {
      const wasSelected = optBtn.classList.contains('selected');
      block.querySelectorAll('.opt-btn.selected').forEach((b) => b.classList.remove('selected'));
      if (!wasSelected) optBtn.classList.add('selected');
    }

    if (isSimple && optBtn.classList.contains('selected')) {
      const toolUseId = (card as HTMLElement).dataset.toolUseId || '';
      submitAnswers(card, toolUseId, gatherAnswers(card));
      return true;
    }
    refreshSubmitState(card);
    return true;
  }

  if (target.classList.contains('opt-submit')) {
    const card = target.closest('.msg.question');
    if (!card || card.classList.contains('locked')) return true;
    if (!allBlocksAnswered(card)) return true;
    const toolUseId = (card as HTMLElement).dataset.toolUseId || '';
    submitAnswers(card, toolUseId, gatherAnswers(card));
    return true;
  }
  return false;
}
