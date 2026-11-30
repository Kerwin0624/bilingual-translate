import type { DisplayMode } from '../shared/types.ts';
import type { Unit } from './extract.ts';

interface BlockRecord {
  block: HTMLDivElement;
  unit: Unit;
}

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
  private marked = new Map<HTMLElement, boolean>();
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
    this.showSkeleton(block);

    const host = unit.el;
    const mode = this.insertMode(host);
    if (mode === 'child') {
      const wrap = this.doc.createElement('span');
      wrap.className = 'bt-orig';
      wrap.setAttribute('data-bt-wrap', '1');
      while (host.firstChild) wrap.appendChild(host.firstChild);
      host.appendChild(wrap);
      host.appendChild(block);
    } else if (mode === 'append') {
      host.appendChild(block);
    } else {
      this.marked.set(host, host.hasAttribute('class'));
      host.classList.add('bt-orig');
      host.insertAdjacentElement('afterend', block);
    }
    this.records.set(unit.id, { block, unit });
  }

  setTranslation(unitId: string, text: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    rec.block.dataset.btState = 'done';
    rec.block.textContent = text;
  }

  setError(unitId: string, message: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    rec.block.dataset.btState = 'error';
    rec.block.textContent = message;
  }

  setPending(unitId: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    this.showSkeleton(rec.block);
  }

  applyDisplayMode(mode: DisplayMode): void {
    this.doc.documentElement.classList.toggle('bt-translation-only', mode === 'translation-only');
  }

  removeAll(): void {
    for (const { block } of this.records.values()) block.remove();
    this.records.clear();
    const root = this.doc.body;
    for (const sel of ['[data-bt-wrap]', '.bt-wrap']) {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>(sel))) {
        const parent = el.parentNode;
        if (!parent) continue;
        while (el.firstChild) parent.insertBefore(el.firstChild, el);
        el.remove();
      }
    }
    for (const [el, hadClass] of this.marked) {
      el.classList.remove('bt-orig');
      if (!hadClass) el.removeAttribute('class');
    }
    this.marked.clear();
    this.doc.documentElement.classList.remove('bt-translation-only');
  }

  private showSkeleton(block: HTMLDivElement): void {
    block.dataset.btState = 'pending';
    block.textContent = '';
    const skel = this.doc.createElement('span');
    skel.className = 'bt-skel';
    skel.appendChild(this.doc.createElement('i'));
    skel.appendChild(this.doc.createElement('i'));
    block.appendChild(skel);
  }

  private themeFor(host: HTMLElement): 'light' | 'dark' {
    const win = this.doc.defaultView;
    if (!win) return 'light';
    let el: HTMLElement | null = host;
    while (el) {
      const match = win.getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
      if (match) {
        const parts = match[1]!.split(',').map((s) => parseFloat(s));
        const alpha = parts.length > 3 ? parts[3]! : 1;
        if (alpha > 0.5) {
          const luminance = (0.2126 * parts[0]! + 0.7152 * parts[1]! + 0.0722 * parts[2]!) / 255;
          return luminance < 0.4 ? 'dark' : 'light';
        }
      }
      el = el.parentElement;
    }
    return 'light';
  }

  private insertMode(host: HTMLElement): 'child' | 'sibling' | 'append' {
    const win = this.doc.defaultView;
    const display = win?.getComputedStyle(host).display ?? '';
    const tag = host.tagName;
    if (tag === 'LI' || tag === 'TD' || tag === 'TH') {
      const flow = display === '' || display === 'list-item' || display === 'table-cell' || display === 'block' || display === 'flow-root';
      return flow ? 'child' : 'sibling';
    }
    const parent = host.parentElement;
    const parentDisplay = parent && win ? win.getComputedStyle(parent).display : '';
    if (!isFlexLike(parentDisplay)) return 'sibling';
    // 父级是 flex / grid：作为兄弟节点插入会多出一个 flex / grid 项，把原布局挤坏
    return isFlexLike(display) ? 'append' : 'child';
  }
}
