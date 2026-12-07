import { renderMarkdown } from '../shared/markdown.ts';
import type { DeepCard, SearchSource } from '../shared/types.ts';

function el(doc: Document, tag: string, cls?: string, text?: string): HTMLElement {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 把一段 Markdown 渲染进一个带 md 类名的块级容器。 */
function md(doc: Document, text: string): HTMLElement {
  const node = el(doc, 'div', 'md');
  node.appendChild(renderMarkdown(doc, text));
  return node;
}

export function renderDeepLoading(doc: Document): HTMLDivElement {
  const card = el(doc, 'div', 'bt-deep-card') as HTMLDivElement;
  card.dataset.btState = 'loading';
  card.appendChild(el(doc, 'div', 'bt-deep-head', '深读 · 生成中…'));
  return card;
}

export function renderDeepCard(
  doc: Document,
  deep: DeepCard,
  sources: SearchSource[],
  webUsed: boolean,
  onAsk: (question?: string) => void,
  onClose: () => void,
  cached = false,
  modelLabel = '',
): HTMLDivElement {
  const card = el(doc, 'div', 'bt-deep-card') as HTMLDivElement;
  card.dataset.btState = 'done';
  const head = el(doc, 'div', 'bt-deep-head');
  const state = cached
    ? `已缓存 · 直接显示 · ${sources.length} 个来源`
    : webUsed
      ? `已联网核对 · ${sources.length} 个来源`
      : '未联网核对';
  const meta = [modelLabel, state].filter(Boolean).join(' · ');
  const close = el(doc, 'button', 'bt-deep-close', '收起') as HTMLButtonElement;
  close.type = 'button';
  close.addEventListener('click', onClose);
  head.append(el(doc, 'span', 'bt-deep-tag', '深读'), el(doc, 'span', 'bt-deep-meta', meta), close);
  card.appendChild(head);

  card.appendChild(el(doc, 'h4', undefined, '一句话结论'));
  card.appendChild(md(doc, deep.one));
  if (deep.terms.length) {
    card.appendChild(el(doc, 'h4', undefined, '术语'));
    const ul = el(doc, 'ul');
    for (const t of deep.terms) {
      const li = el(doc, 'li', 'md');
      li.appendChild(renderMarkdown(doc, t));
      ul.appendChild(li);
    }
    card.appendChild(ul);
  }
  if (deep.background) {
    card.appendChild(el(doc, 'h4', undefined, '行业背景'));
    card.appendChild(md(doc, deep.background));
  }
  if (deep.procurement) {
    card.appendChild(el(doc, 'h4', undefined, '对采购的启示'));
    card.appendChild(md(doc, deep.procurement));
  }
  if (sources.length) {
    card.appendChild(el(doc, 'h4', undefined, '来源'));
    const ol = el(doc, 'ol', 'bt-deep-sources');
    for (const s of sources) {
      const li = el(doc, 'li');
      const a = doc.createElement('a');
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noreferrer';
      a.textContent = s.title;
      li.appendChild(a);
      ol.appendChild(li);
    }
    card.appendChild(ol);
  }
  const actions = el(doc, 'div', 'bt-deep-actions');
  for (const q of deep.questions) {
    const b = el(doc, 'button', 'bt-deep-q', q) as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', () => onAsk(q));
    actions.appendChild(b);
  }
  const more = el(doc, 'button', 'bt-deep-more', '继续追问') as HTMLButtonElement;
  more.type = 'button';
  more.addEventListener('click', () => onAsk());
  actions.appendChild(more);
  card.appendChild(actions);
  card.appendChild(el(doc, 'div', 'bt-deep-note', '以上为模型解读，非原文；涉及事实与数字请以原文和来源为准。'));
  return card;
}

export function renderDeepError(doc: Document, message: string, onRetry: () => void, onClose: () => void): HTMLDivElement {
  const card = el(doc, 'div', 'bt-deep-card') as HTMLDivElement;
  card.dataset.btState = 'error';
  const head = el(doc, 'div', 'bt-deep-head');
  const close = el(doc, 'button', 'bt-deep-close', '收起') as HTMLButtonElement;
  close.type = 'button';
  close.addEventListener('click', onClose);
  head.append(el(doc, 'span', 'bt-deep-tag', '深读'), el(doc, 'span', 'bt-deep-meta', '生成失败'), close);
  const p = el(doc, 'p', 'bt-deep-err', message);
  const retry = el(doc, 'button', 'bt-deep-more', '重试') as HTMLButtonElement;
  retry.type = 'button';
  retry.addEventListener('click', onRetry);
  card.append(head, p, retry);
  return card;
}
