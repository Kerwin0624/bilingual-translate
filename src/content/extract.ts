import { LIMITS } from '../shared/constants.ts';
import { hasLetter, looksChinese } from '../shared/lang.ts';

export type UnitKind = 'heading' | 'paragraph' | 'list-item' | 'quote' | 'cell' | 'caption' | 'other';

export interface Unit {
  id: string;
  el: HTMLElement;
  kind: UnitKind;
  segments: string[];
  fontSize: number;
}

const AUX_CONTAINERS = 'nav, aside, header, footer, [role="navigation"], [role="complementary"], [role="banner"], [role="contentinfo"]';
const PRIMARY_KINDS = new Set<UnitKind>(['heading', 'paragraph', 'list-item', 'quote', 'caption']);

/** 辅助区域（导航 / 侧栏 / 表头 / 按钮等）：译文从简，不加框、不给深读入口。 */
export function isAuxUnit(unit: Unit): boolean {
  if (!PRIMARY_KINDS.has(unit.kind)) return true;
  return Boolean(unit.el.closest(AUX_CONTAINERS));
}

export interface ExtractResult {
  units: Unit[];
  truncated: boolean;
}

export interface ExtractOptions {
  maxUnits?: number;
  maxSegmentChars?: number;
  idStart?: number;
  ignoreMarks?: boolean;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const SHOW_ELEMENT = 1;
const SHOW_TEXT = 4;

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR',
  'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'AUDIO', 'VIDEO',
]);
const BLOCK_DISPLAYS = new Set(['block', 'list-item', 'table-cell', 'table-caption', 'flow-root', 'flex', 'grid']);
const BLOCK_TAGS = new Set([
  'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'FIGCAPTION',
  'CAPTION', 'DT', 'DD', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'UL', 'OL',
  'TABLE', 'TR', 'ADDRESS', 'DETAILS', 'SUMMARY', 'FIELDSET', 'FORM', 'HR',
]);
const OWN_CLASSES = ['bt-trans', 'btx-wrap', 'bt-orig', 'bt-orig-host', 'bt-deep-wrap', 'bt-deep-card'];

interface Ctx {
  rootEl: Element;
  doc: Document;
  win: Window;
  display: WeakMap<Element, string>;
  hidden: WeakMap<Element, boolean>;
  hasBlock: WeakMap<Element, boolean>;
  maxSeg: number;
  ownClasses: string[];
}

function displayOf(el: Element, ctx: Ctx): string {
  const hit = ctx.display.get(el);
  if (hit !== undefined) return hit;
  const computed = ctx.win.getComputedStyle(el).display;
  const value = computed ? computed : BLOCK_TAGS.has(el.tagName) ? 'block' : 'inline';
  ctx.display.set(el, value);
  return value;
}

function isBlockLike(el: Element, ctx: Ctx): boolean {
  return BLOCK_DISPLAYS.has(displayOf(el, ctx));
}

function isHidden(el: Element, ctx: Ctx): boolean {
  const hit = ctx.hidden.get(el);
  if (hit !== undefined) return hit;
  let cur: Element | null = el;
  let hidden = false;
  while (cur && cur !== ctx.rootEl.parentElement) {
    const cs = ctx.win.getComputedStyle(cur);
    if (cs.display === 'none' || cs.visibility === 'hidden' || (cur as HTMLElement).hidden) {
      hidden = true;
      break;
    }
    cur = cur.parentElement;
  }
  ctx.hidden.set(el, hidden);
  return hidden;
}

function hasBlockDescendant(el: Element, ctx: Ctx): boolean {
  const hit = ctx.hasBlock.get(el);
  if (hit !== undefined) return hit;
  let found = false;
  for (const child of Array.from(el.querySelectorAll('*'))) {
    if (SKIP_TAGS.has(child.tagName)) continue;
    // 插件自己插进去的译文块不算块级后代，否则重新抽取时会把宿主拆成多段
    if (ctx.ownClasses.some((c) => child.classList.contains(c))) continue;
    if (isBlockLike(child, ctx)) {
      found = true;
      break;
    }
  }
  ctx.hasBlock.set(el, found);
  return found;
}

function shouldSkipText(node: Text, ctx: Ctx, host: Element | null = null): boolean {
  let el: Element | null = node.parentElement;
  if (!el) return true;
  while (el && el !== ctx.rootEl.parentElement) {
    const cur: Element = el;
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.hasAttribute('contenteditable') && cur.getAttribute('contenteditable') !== 'false') return true;
    if (cur.getAttribute('translate') === 'no') return true;
    if (cur.getAttribute('aria-hidden') === 'true') return true;
    if (cur !== host && ctx.ownClasses.some((c) => cur.classList.contains(c))) return true;
    el = cur.parentElement;
  }
  if (!node.data.trim()) return true;
  const parent = node.parentElement;
  return parent ? isHidden(parent, ctx) : true;
}

function findHost(node: Text, ctx: Ctx): HTMLElement | null {
  let el = node.parentElement;
  while (el && el !== ctx.rootEl.parentElement) {
    if (el.classList.contains('btx-wrap')) return el as HTMLElement;
    if (isBlockLike(el, ctx)) {
      if (hasBlockDescendant(el, ctx)) {
        const wrap = ctx.doc.createElement('span');
        wrap.className = 'btx-wrap';
        node.parentNode?.insertBefore(wrap, node);
        wrap.appendChild(node);
        return wrap;
      }
      return el as HTMLElement;
    }
    el = el.parentElement;
  }
  return null;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function splitLongSegment(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const sentences = text.split(/(?<=[.!?。！？])\s+/);
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    const candidate = cur ? `${cur} ${s}` : s;
    if (cur && candidate.length > maxChars) {
      out.push(cur);
      cur = s;
    } else {
      cur = candidate;
    }
    while (cur.length > maxChars) {
      out.push(cur.slice(0, maxChars));
      cur = cur.slice(maxChars);
    }
  }
  if (cur) out.push(cur);
  return out;
}

function collectSegments(host: HTMLElement, ctx: Ctx): string[] {
  const walker = ctx.doc.createTreeWalker(host, SHOW_ELEMENT | SHOW_TEXT);
  const segs: string[] = [];
  let buf = '';
  const flush = () => {
    const t = normalize(buf);
    if (t && /[\p{L}\p{N}]/u.test(t)) segs.push(t);
    buf = '';
  };
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === ELEMENT_NODE && (node as Element).tagName === 'BR') flush();
    else if (node.nodeType === TEXT_NODE) {
      const data = (node as Text).data;
      if (!data.trim()) {
        // 纯空白文本节点是块之间的分隔，丢掉会把相邻内容粘在一起
        if (buf) buf += ' ';
      } else if (!shouldSkipText(node as Text, ctx, host)) buf += data;
    }
    node = walker.nextNode();
  }
  flush();
  return segs.flatMap((s) => splitLongSegment(s, ctx.maxSeg));
}

function kindOf(el: HTMLElement): UnitKind {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return 'heading';
  if (tag === 'LI') return 'list-item';
  if (tag === 'BLOCKQUOTE') return 'quote';
  if (tag === 'TD' || tag === 'TH') return 'cell';
  if (tag === 'FIGCAPTION' || tag === 'CAPTION') return 'caption';
  if (tag === 'P') return 'paragraph';
  if (el.classList.contains('bt-wrap')) {
    return el.parentElement?.tagName === 'LI' ? 'list-item' : 'paragraph';
  }
  return 'other';
}

export function nearestBlockAncestor(el: Element): Element {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  let cur: Element | null = el;
  while (cur && cur !== doc.body) {
    const computed = win ? win.getComputedStyle(cur).display : '';
    const display = computed ? computed : BLOCK_TAGS.has(cur.tagName) ? 'block' : 'inline';
    if (BLOCK_DISPLAYS.has(display)) return cur;
    cur = cur.parentElement;
  }
  return doc.body ?? el;
}

export function extractUnits(root: Element, opts: ExtractOptions = {}): ExtractResult {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) return { units: [], truncated: false };
  const ctx: Ctx = {
    rootEl: root,
    doc,
    win,
    display: new WeakMap(),
    hidden: new WeakMap(),
    hasBlock: new WeakMap(),
    maxSeg: opts.maxSegmentChars ?? LIMITS.maxSegmentChars,
    ownClasses: opts.ignoreMarks ? ['bt-trans'] : OWN_CLASSES,
  };
  const maxUnits = opts.maxUnits ?? LIMITS.maxUnitsPerPage;
  const idStart = opts.idStart ?? 1;

  const walker = doc.createTreeWalker(root, SHOW_TEXT);
  const texts: Text[] = [];
  let n = walker.nextNode();
  while (n) {
    const text = (n as Text).data;
    if (!shouldSkipText(n as Text, ctx) && hasLetter(text) && !looksChinese(text)) texts.push(n as Text);
    n = walker.nextNode();
  }

  const seen = new WeakSet<Element>();
  const units: Unit[] = [];
  let truncated = false;
  for (const node of texts) {
    if (!node.parentElement) continue;
    const host = findHost(node, ctx);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    const segments = collectSegments(host, ctx);
    if (!segments.length) continue;
    if (units.length >= maxUnits) {
      truncated = true;
      break;
    }
    const fontSize = parseFloat(win.getComputedStyle(host).fontSize) || 16;
    units.push({ id: `u${idStart + units.length}`, el: host, kind: kindOf(host), segments, fontSize });
  }
  return { units, truncated };
}
