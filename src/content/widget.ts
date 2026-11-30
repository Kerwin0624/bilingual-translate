import type { DisplayMode, WidgetPosition } from '../shared/types.ts';

export type WidgetStatus = 'idle' | 'translating' | 'done' | 'error';

export interface WidgetState {
  status: WidgetStatus;
  done: number;
  total: number;
  mode: DisplayMode;
  alwaysTranslate: boolean;
  position: WidgetPosition;
  message: string;
}

export interface WidgetCallbacks {
  onToggle(): void;
  onModeChange(mode: DisplayMode): void;
  onAlwaysTranslateChange(on: boolean): void;
  onOpenSettings(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;

const CSS = `
:host { all: initial; }
.w {
  position: fixed; z-index: 2147483647; right: 20px; bottom: calc(24px + env(safe-area-inset-bottom, 0px));
  display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  color: #f2f4f7; pointer-events: none;
}
.w:hover { pointer-events: auto; }
.w[data-pos="bottom-left"] { right: auto; left: 20px; align-items: flex-start; }
.w[data-pos="right-middle"] { bottom: auto; top: 50%; transform: translateY(-50%); flex-direction: row-reverse; }
.ball {
  pointer-events: auto; position: relative; width: 48px; height: 48px; border-radius: 50%; padding: 0;
  border: 1px solid rgba(255, 255, 255, .14); background: rgba(20, 22, 26, .72);
  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  box-shadow: 0 6px 20px rgba(0, 0, 0, .18); color: #fff; cursor: pointer;
  opacity: .78; display: grid; place-items: center;
  transition: opacity .16s ease, transform .16s cubic-bezier(.2, .8, .2, 1);
}
.ball:hover, .ball:focus-visible { opacity: 1; transform: scale(1.06); outline: none; }
.glyph { font-size: 18px; font-weight: 600; line-height: 1; }
.count { position: absolute; font-size: 10px; font-weight: 600; letter-spacing: -.02em; display: none; }
.ring { position: absolute; inset: 0; width: 48px; height: 48px; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 2.5; }
.ring .track { stroke: rgba(255, 255, 255, .12); }
.ring .prog { stroke: #7aa2f7; stroke-linecap: round; transition: stroke-dashoffset .3s ease; }
.dot { position: absolute; top: 4px; right: 4px; width: 8px; height: 8px; border-radius: 50%; background: #4cc38a; display: none; }
.w[data-status="done"] .dot { display: block; }
.w[data-status="error"] .dot { background: #ff6b6b; display: block; }
.w[data-status="translating"] .glyph { display: none; }
.w[data-status="translating"] .count { display: block; }
.card {
  pointer-events: none; opacity: 0; transform: translateY(6px);
  transition: opacity .18s ease, transform .18s ease;
  width: 196px; padding: 12px; border-radius: 14px;
  background: rgba(20, 22, 26, .86); border: 1px solid rgba(255, 255, 255, .1);
  -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, .24);
  display: flex; flex-direction: column; gap: 10px;
}
.w:hover .card, .w:focus-within .card { opacity: 1; transform: none; pointer-events: auto; }
.btn { appearance: none; border: 0; border-radius: 10px; height: 36px; font-size: 14px; font-weight: 600; cursor: pointer; font-family: inherit; }
.btn.primary { background: #3b6fd4; color: #fff; }
.btn.primary:hover { background: #4a7fe0; }
.seg { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 3px; border-radius: 10px; background: rgba(255, 255, 255, .08); }
.seg button { appearance: none; border: 0; height: 30px; border-radius: 8px; background: transparent; color: #c9ced6; font-size: 13px; cursor: pointer; font-family: inherit; }
.seg button.on { background: rgba(255, 255, 255, .16); color: #fff; }
.check { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #c9ced6; cursor: pointer; }
.check input { accent-color: #3b6fd4; }
.link { appearance: none; border: 0; background: none; color: #9db7f0; font-size: 12px; text-align: left; padding: 0; cursor: pointer; font-family: inherit; }
.link:hover { text-decoration: underline; }
.msg { font-size: 12px; color: #ffb4ab; display: none; }
.w[data-status="error"] .msg { display: block; }
@media (prefers-reduced-motion: reduce) { .ball, .card { transition: none; } }
@media print { .w { display: none; } }
`;

export class Widget {
  readonly host: HTMLDivElement;
  private state: WidgetState = {
    status: 'idle',
    done: 0,
    total: 0,
    mode: 'bilingual',
    alwaysTranslate: false,
    position: 'bottom-right',
    message: '',
  };
  private wrap: HTMLDivElement;
  private ball: HTMLButtonElement;
  private glyph: HTMLSpanElement;
  private count: HTMLSpanElement;
  private prog: SVGCircleElement;
  private primary: HTMLButtonElement;
  private segButtons: HTMLButtonElement[] = [];
  private always: HTMLInputElement;
  private msg: HTMLSpanElement;

  private doc: Document;
  private cb: WidgetCallbacks;

  constructor(doc: Document, cb: WidgetCallbacks) {
    this.doc = doc;
    this.cb = cb;
    this.host = doc.createElement('div');
    this.host.id = 'bt-widget-host';
    const root = this.host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    this.wrap = doc.createElement('div');
    this.wrap.className = 'w';

    const card = doc.createElement('div');
    card.className = 'card';
    this.primary = doc.createElement('button');
    this.primary.className = 'btn primary';
    this.primary.type = 'button';
    this.primary.addEventListener('click', () => this.cb.onToggle());

    const seg = doc.createElement('div');
    seg.className = 'seg';
    for (const [mode, label] of [['bilingual', '双语'], ['translation-only', '仅译文']] as const) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.dataset.mode = mode;
      b.textContent = label;
      b.addEventListener('click', () => this.cb.onModeChange(mode));
      seg.appendChild(b);
      this.segButtons.push(b);
    }

    const check = doc.createElement('label');
    check.className = 'check';
    this.always = doc.createElement('input');
    this.always.type = 'checkbox';
    this.always.addEventListener('change', () => this.cb.onAlwaysTranslateChange(this.always.checked));
    const checkText = doc.createElement('span');
    checkText.textContent = '总是翻译此网站';
    check.append(this.always, checkText);

    const link = doc.createElement('button');
    link.className = 'link';
    link.type = 'button';
    link.textContent = '设置…';
    link.addEventListener('click', () => this.cb.onOpenSettings());

    this.msg = doc.createElement('span');
    this.msg.className = 'msg';

    card.append(this.primary, seg, check, link, this.msg);

    this.ball = doc.createElement('button');
    this.ball.className = 'ball';
    this.ball.type = 'button';
    this.ball.addEventListener('click', () => this.cb.onToggle());

    const ring = doc.createElementNS(SVG_NS, 'svg');
    ring.setAttribute('class', 'ring');
    ring.setAttribute('viewBox', '0 0 48 48');
    const track = doc.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'track');
    track.setAttribute('cx', '24');
    track.setAttribute('cy', '24');
    track.setAttribute('r', String(RING_R));
    this.prog = doc.createElementNS(SVG_NS, 'circle');
    this.prog.setAttribute('class', 'prog');
    this.prog.setAttribute('cx', '24');
    this.prog.setAttribute('cy', '24');
    this.prog.setAttribute('r', String(RING_R));
    ring.append(track, this.prog);

    this.glyph = doc.createElement('span');
    this.glyph.className = 'glyph';
    this.count = doc.createElement('span');
    this.count.className = 'count';
    const dot = doc.createElement('span');
    dot.className = 'dot';
    this.ball.append(ring, this.glyph, this.count, dot);

    this.wrap.append(card, this.ball);
    root.appendChild(this.wrap);
    doc.documentElement.appendChild(this.host);
    this.render();
  }

  update(patch: Partial<WidgetState>): void {
    this.state = { ...this.state, ...patch };
    this.render();
  }

  destroy(): void {
    this.host.remove();
  }

  private render(): void {
    const s = this.state;
    const translated = s.status === 'translating' || s.status === 'done';
    this.wrap.dataset.status = s.status;
    this.wrap.dataset.pos = s.position;
    this.primary.textContent = translated ? '显示原文' : '翻译本页';
    this.ball.setAttribute('aria-label', translated ? '显示原文' : '翻译本页');
    this.glyph.textContent = s.status === 'done' ? '✓' : '译';
    this.count.textContent = `${s.done}/${s.total}`;
    const progress = s.total > 0 ? Math.min(1, s.done / s.total) : 0;
    this.prog.style.strokeDasharray = String(RING_C);
    this.prog.style.strokeDashoffset = String(RING_C * (1 - progress));
    for (const b of this.segButtons) b.classList.toggle('on', b.dataset.mode === s.mode);
    this.always.checked = s.alwaysTranslate;
    this.msg.textContent = s.message;
  }
}
