import type { DisplayMode } from '../shared/types.ts';
import type { Unit } from './extract.ts';

interface BlockRecord {
  block: HTMLDivElement;
  unit: Unit;
}

const SIZE_FACTOR: Record<Unit['kind'], number> = {
  heading: 1,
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
    block.style.setProperty('--bt-size', `${unit.fontSize * SIZE_FACTOR[unit.kind]}px`);
    this.showSkeleton(block);

    const host = unit.el;
    if (this.useChildMode(host)) {
      const wrap = this.doc.createElement('span');
      wrap.className = 'bt-orig';
      wrap.setAttribute('data-bt-wrap', '1');
      while (host.firstChild) wrap.appendChild(host.firstChild);
      host.appendChild(wrap);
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

  private useChildMode(host: HTMLElement): boolean {
    const tag = host.tagName;
    if (tag !== 'LI' && tag !== 'TD' && tag !== 'TH') return false;
    const display = this.doc.defaultView?.getComputedStyle(host).display ?? '';
    return display === '' || display === 'list-item' || display === 'table-cell' || display === 'block' || display === 'flow-root';
  }
}
