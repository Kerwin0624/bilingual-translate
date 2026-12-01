import type { DisplayMode } from '../shared/types.ts';
import { isAuxUnit, type Unit } from './extract.ts';

interface BlockRecord {
  block: HTMLDivElement;
  unit: Unit;
  content: HTMLSpanElement;
}

const INSIDE_TAGS = new Set(['LI', 'TD', 'TH', 'CAPTION', 'DT', 'DD', 'SUMMARY']);

function isFlexLike(display: string): boolean {
  return display === 'flex' || display === 'grid' || display === 'inline-flex' || display === 'inline-grid';
}

const SIZE_FACTOR: Record<Unit['kind'], number> = {
  heading: 0.9,
  paragraph: 0.95,
  'list-item': 0.95,
  quote: 0.92,
  cell: 0.95,
  caption: 0.9,
  other: 0.95,
};

export class Injector {
  private records = new Map<string, BlockRecord>();
  private marked = new Set<HTMLElement>();
  private canvas: CanvasRenderingContext2D | null | undefined;
  private doc: Document;

  constructor(doc: Document) {
    this.doc = doc;
  }

  addPlaceholder(unit: Unit): void {
    if (this.records.has(unit.id)) return;
    const block = this.doc.createElement('div');
    block.className = 'bt-trans';
    block.lang = 'zh-CN';
    block.dataset.btFor = unit.id;
    block.dataset.btKind = unit.kind;
    block.dataset.btLevel = unit.el.tagName;
    block.dataset.btTheme = this.themeFor(unit.el);
    block.style.setProperty('--bt-size', `${unit.fontSize * SIZE_FACTOR[unit.kind]}px`);
    const aux = isAuxUnit(unit);
    if (aux) {
      block.classList.add('bt-aux');
      block.dataset.btStyle = 'aux';
    }
    const content = this.doc.createElement('span');
    content.className = 'bt-content';
    if (!aux) {
      const chip = this.doc.createElement('button');
      chip.type = 'button';
      chip.className = 'bt-deep-chip';
      chip.textContent = '深读';
      chip.dataset.btDeep = unit.id;
      block.appendChild(chip);
    }
    block.appendChild(content);
    this.fillSkeleton(block, content);

    const host = unit.el;
    this.marked.add(host);
    if (this.insertMode(host) !== 'sibling') {
      // 译文作为宿主的最后一个子节点：不在 ul/ol/table/flex/grid 里新增兄弟节点，
      // 也不把原子节点包一层（包一层会打断 li > a 这类直接子选择器）
      host.classList.add('bt-orig-host');
      host.appendChild(block);
    } else {
      host.classList.add('bt-orig');
      host.insertAdjacentElement('afterend', block);
    }
    this.records.set(unit.id, { block, unit, content });
  }

  setTranslation(unitId: string, text: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    rec.block.dataset.btState = 'done';
    rec.content.textContent = text;
  }

  setError(unitId: string, message: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    rec.block.dataset.btState = 'error';
    rec.content.textContent = message;
  }

  setPending(unitId: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    this.fillSkeleton(rec.block, rec.content);
  }

  applyDisplayMode(mode: DisplayMode): void {
    this.doc.documentElement.classList.toggle('bt-translation-only', mode === 'translation-only');
  }

  removeAll(): void {
    for (const { block } of this.records.values()) block.remove();
    this.records.clear();
    const root = this.doc.body;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('.btx-wrap'))) {
      const parent = el.parentNode;
      if (!parent) continue;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      el.remove();
    }
    for (const el of this.marked) {
      el.classList.remove('bt-orig', 'bt-orig-host');
      // 只有我们加的类被摘掉后属性为空时才删属性，页面在翻译期间自己加的类要保留
      if (el.getAttribute('class') === '') el.removeAttribute('class');
    }
    this.marked.clear();
    this.doc.documentElement.classList.remove('bt-translation-only');
  }

  private fillSkeleton(block: HTMLDivElement, content: HTMLSpanElement): void {
    block.dataset.btState = 'pending';
    content.textContent = '';
    const skel = this.doc.createElement('span');
    skel.className = 'bt-skel';
    skel.appendChild(this.doc.createElement('i'));
    skel.appendChild(this.doc.createElement('i'));
    content.appendChild(skel);
  }

  private themeFor(host: HTMLElement): 'light' | 'dark' {
    const win = this.doc.defaultView;
    if (!win) return 'light';
    let el: HTMLElement | null = host;
    while (el) {
      const rgba = this.parseColor(win.getComputedStyle(el).backgroundColor);
      if (rgba && rgba[3] > 0.5) {
        const luminance = (0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]) / 255;
        return luminance < 0.4 ? 'dark' : 'light';
      }
      el = el.parentElement;
    }
    return 'light';
  }

  private parseColor(value: string): [number, number, number, number] | null {
    if (!value || value === 'transparent') return [0, 0, 0, 0];
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (match) {
      const parts = match[1]!.split(',').map((s) => parseFloat(s));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts.length > 3 ? (parts[3] ?? 1) : 1];
    }
    // oklch() / color(srgb ...) 等新语法：用 1x1 画布读回像素
    const ctx = this.colorCtx();
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000000';
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 0) / 255];
  }

  private colorCtx(): CanvasRenderingContext2D | null {
    if (this.canvas === undefined) {
      const canvas = this.doc.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      this.canvas = canvas.getContext('2d', { willReadFrequently: true });
    }
    return this.canvas;
  }

  private insertMode(host: HTMLElement): 'sibling' | 'inside' {
    const win = this.doc.defaultView;
    // 这些标签的父容器只接受特定子节点，插兄弟节点会多出非法子节点
    if (INSIDE_TAGS.has(host.tagName)) return 'inside';
    const position = win?.getComputedStyle(host).position ?? '';
    // 绝对 / 固定定位的宿主：译文必须跟着它走，不能落到正常流里
    if (position === 'absolute' || position === 'fixed') return 'inside';
    const parent = host.parentElement;
    const parentDisplay = parent && win ? win.getComputedStyle(parent).display : '';
    // 父级是 flex / grid：作为兄弟节点插入会多出一个 flex / grid 项，把原布局挤坏
    return isFlexLike(parentDisplay) ? 'inside' : 'sibling';
  }
}
