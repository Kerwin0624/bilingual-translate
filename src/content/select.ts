export interface SelectCallbacks {
  onAsk(text: string, block: Element | null, inTranslation: boolean): void;
  onDeep(block: Element | null, inTranslation: boolean): void;
}

const CSS = `
:host { all: initial; }
.bar { position: fixed; z-index: 2147483646; display: none; gap: 0; background: #1b1f26; border-radius: 10px; padding: 4px; box-shadow: 0 8px 24px rgba(0,0,0,.22); font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; pointer-events: auto; }
.bar button { border: 0; background: transparent; color: #fff; font-size: 13px; line-height: 1; padding: 7px 12px; border-radius: 7px; cursor: pointer; }
.bar button:hover { background: rgba(255,255,255,.14); }
.bar .sep { width: 1px; background: rgba(255,255,255,.18); margin: 4px 2px; }
`;

function blockOf(node: Node | null): Element | null {
  const el = node && node.nodeType === 1 ? (node as Element) : node?.parentElement ?? null;
  return el && el.closest ? el.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt, figcaption') : null;
}

export class SelectionPopover {
  readonly host: HTMLDivElement;

  private doc: Document;
  private cb: SelectCallbacks;

  constructor(doc: Document, cb: SelectCallbacks) {
    this.doc = doc;
    this.cb = cb;
    this.host = doc.createElement('div');
    this.host.id = 'bt-select-host';
    this.host.style.pointerEvents = 'none';
    const root = this.host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    const bar = doc.createElement('div');
    bar.className = 'bar';
    const ask = doc.createElement('button');
    ask.type = 'button';
    ask.textContent = '追问';
    const sep = doc.createElement('span');
    sep.className = 'sep';
    const deep = doc.createElement('button');
    deep.type = 'button';
    deep.textContent = '深读';
    bar.append(ask, sep, deep);
    root.append(style, bar);
    doc.documentElement.appendChild(this.host);

    let text = '';
    let block: Element | null = null;
    let inTranslation = false;
    const hide = () => {
      bar.style.display = 'none';
    };
    ask.addEventListener('click', () => {
      hide();
      this.cb.onAsk(text, block, inTranslation);
    });
    deep.addEventListener('click', () => {
      hide();
      this.cb.onDeep(block, inTranslation);
    });
    doc.addEventListener('mouseup', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.some((n) => n instanceof Element && (n.id === 'bt-select-host' || n.id === 'bt-widget-host' || n.id === 'bt-drawer-host'))) return;
      const sel = doc.defaultView?.getSelection();
      const picked = sel ? sel.toString().trim() : '';
      if (picked.length < 2 || !sel || sel.rangeCount === 0) {
        hide();
        return;
      }
      text = picked;
      const anchorEl = sel.anchorNode?.nodeType === 1 ? (sel.anchorNode as Element) : sel.anchorNode?.parentElement ?? null;
      inTranslation = Boolean(anchorEl?.closest('.bt-trans'));
      block = inTranslation ? anchorEl!.closest('.bt-trans') : blockOf(sel.anchorNode);
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      bar.style.display = 'flex';
      const win = doc.defaultView!;
      const top = rect.bottom + 8;
      const flip = top + 40 > win.innerHeight;
      bar.style.left = Math.max(8, Math.min(win.innerWidth - 150, rect.left)) + 'px';
      bar.style.top = (flip ? Math.max(8, rect.top - 40) : top) + 'px';
    });
    doc.defaultView?.addEventListener('scroll', hide, true);
    doc.defaultView?.addEventListener('resize', hide);
  }

  destroy(): void {
    this.host.remove();
  }
}
