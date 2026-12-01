import type { DisplayMode, WidgetPosition, WidgetPos } from '../shared/types.ts';
import { detectTheme } from './theme.ts';

export type WidgetStatus = 'idle' | 'translating' | 'done' | 'error';

export interface WidgetState {
  status: WidgetStatus;
  done: number;
  total: number;
  mode: DisplayMode;
  alwaysTranslate: boolean;
  position: WidgetPosition;
  message: string;
  hidden: boolean;
  custom: WidgetPos | null;
}

export interface WidgetCallbacks {
  onToggle(): void;
  onModeChange(mode: DisplayMode): void;
  onAlwaysTranslateChange(on: boolean): void;
  onOpenSettings(): void;
  onPositionChange?(pos: WidgetPos): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_R = 17;
const RING_C = 2 * Math.PI * RING_R;
const SIZE = 40;

const CSS = `
:host { all: initial; }
.w {
  position: fixed; z-index: 2147483647; right: 20px; bottom: calc(24px + env(safe-area-inset-bottom, 0px));
  display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  color: #f2f4f7; pointer-events: none;
}
.w[data-pos="bottom-left"] { right: auto; left: 20px; align-items: flex-start; }
.w[data-pos="right-middle"] { bottom: auto; top: 50%; transform: translateY(-50%); flex-direction: row; align-items: center; }
.w[data-pos="custom"] { bottom: auto; flex-direction: row; align-items: center; }
/* 圆钮与卡片之间的空隙也要能悬停：否则鼠标一过缝隙卡片就收起，点不到里面的按钮 */
.w::before { content: ""; position: absolute; pointer-events: auto; left: 0; right: 0; bottom: 0; height: 50px; }
.w[data-pos="right-middle"]::before, .w[data-pos="custom"]::before { bottom: auto; top: 50%; height: 52px; margin-top: -26px; left: auto; right: 0; width: 50px; }
.w[data-pos="custom"][data-side="left"]::before { right: auto; left: 0; }
.ball {
  pointer-events: auto; position: relative; width: ${SIZE}px; height: ${SIZE}px; border-radius: 50%; padding: 0;
  border: 1px solid rgba(0, 0, 0, .08); background: rgba(255, 255, 255, .9);
  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  box-shadow: 0 6px 20px rgba(0, 0, 0, .16); cursor: pointer;
  opacity: .55; display: grid; place-items: center;
  transition: opacity .16s ease, transform .16s cubic-bezier(.2, .8, .2, 1);
}
.ball:hover, .ball:focus-visible { opacity: 1; transform: scale(1.08); outline: none; }
.logo { width: 26px; height: 26px; display: block; pointer-events: none; }
.w[data-status="translating"] .logo { opacity: .35; }
.count { position: absolute; font-size: 9px; font-weight: 700; color: #1f2329; letter-spacing: -.02em; display: none; }
.w[data-theme="dark"] .count { color: #e3e5e8; }
.ring { position: absolute; inset: 0; width: ${SIZE}px; height: ${SIZE}px; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 2.5; }
.ring .track { stroke: rgba(59, 111, 212, .14); }
.ring .prog { stroke: #3b6fd4; stroke-linecap: round; transition: stroke-dashoffset .3s ease; }
.dot { position: absolute; top: 2px; right: 2px; width: 8px; height: 8px; border-radius: 50%; background: #4cc38a; display: none; }
.w[data-status="done"] .dot { display: block; }
.w[data-status="error"] .dot { background: #ff6b6b; display: block; }
.w[data-status="translating"] .count { display: block; }
.card {
  pointer-events: none; opacity: 0; transform: translateY(6px);
  transition: opacity .18s ease, transform .18s ease;
  width: 196px; padding: 12px; border-radius: 14px;
  background: rgba(27, 31, 38, .92); border: 1px solid rgba(255, 255, 255, .1);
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
.w[data-hidden="true"] { display: none; }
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
    position: 'right-middle',
    message: '',
    hidden: false,
    custom: null,
  };
  private doc: Document;
  private cb: WidgetCallbacks;
  private wrap: HTMLDivElement;
  private ball: HTMLButtonElement;
  private count: HTMLSpanElement;
  private prog: SVGCircleElement;
  private primary: HTMLButtonElement;
  private segButtons: HTMLButtonElement[] = [];
  private always: HTMLInputElement;
  private msg: HTMLSpanElement;
  private liftBottom = '';

  constructor(doc: Document, cb: WidgetCallbacks) {
    this.doc = doc;
    this.cb = cb;
    this.host = doc.createElement('div');
    this.host.id = 'bt-widget-host';
    this.host.style.pointerEvents = 'none';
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
    let justDragged = false;
    this.ball.addEventListener('click', () => {
      if (justDragged) return;
      this.cb.onToggle();
    });
    this.attachDrag((pos) => {
      justDragged = true;
      setTimeout(() => {
        justDragged = false;
      }, 60);
      this.update({ custom: pos });
      this.cb.onPositionChange?.(pos);
    });

    const ring = doc.createElementNS(SVG_NS, 'svg');
    ring.setAttribute('class', 'ring');
    ring.setAttribute('viewBox', `0 0 ${SIZE} ${SIZE}`);
    const track = doc.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'track');
    track.setAttribute('cx', String(SIZE / 2));
    track.setAttribute('cy', String(SIZE / 2));
    track.setAttribute('r', String(RING_R));
    this.prog = doc.createElementNS(SVG_NS, 'circle');
    this.prog.setAttribute('class', 'prog');
    this.prog.setAttribute('cx', String(SIZE / 2));
    this.prog.setAttribute('cy', String(SIZE / 2));
    this.prog.setAttribute('r', String(RING_R));
    ring.append(track, this.prog);

    const logo = doc.createElement('img');
    logo.className = 'logo';
    logo.alt = '';
    try {
      logo.src = chrome.runtime.getURL('icons/icon-48.png');
    } catch {
      // 扩展上下文失效时保持空图
    }
    this.count = doc.createElement('span');
    this.count.className = 'count';
    const dot = doc.createElement('span');
    dot.className = 'dot';
    this.ball.append(ring, logo, this.count, dot);

    this.wrap.append(card, this.ball);
    root.appendChild(this.wrap);
    doc.documentElement.appendChild(this.host);
    this.wrap.dataset.theme = detectTheme(doc.body);
    this.liftBottom = this.measureLift();
    this.render();
  }

  update(patch: Partial<WidgetState>): void {
    this.state = { ...this.state, ...patch };
    this.render();
  }

  destroy(): void {
    this.host.remove();
  }

  /** 按住圆钮拖动；松手后贴到最近的左 / 右边缘并记住纵向位置。 */
  private attachDrag(onDrop: (pos: WidgetPos) => void): void {
    const win = this.doc.defaultView;
    if (!win) return;
    let start: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
    this.ball.addEventListener('pointerdown', (e) => {
      // 先把容器钉在当前位置，再按指针位移整体平移：圆钮跟手，不会跳
      const rect = this.wrap.getBoundingClientRect();
      this.wrap.style.transform = 'none';
      this.wrap.style.bottom = 'auto';
      // right 必须一起清掉：left 和 right 同时存在时容器会被拉满宽，圆钮就贴不回左边
      this.wrap.style.right = 'auto';
      this.wrap.style.left = rect.left + 'px';
      this.wrap.style.top = rect.top + 'px';
      start = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, moved: false };
      try {
        this.ball.setPointerCapture(e.pointerId);
      } catch {
        // 某些环境不支持指针捕获
      }
    });
    this.ball.addEventListener('pointermove', (e) => {
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) start.moved = true;
      this.wrap.style.left = start.left + dx + 'px';
      this.wrap.style.top = start.top + dy + 'px';
    });
    const end = () => {
      if (!start) return;
      const moved = start.moved;
      start = null;
      const rect = this.ball.getBoundingClientRect();
      const side: 'left' | 'right' = rect.left + rect.width / 2 < win.innerWidth / 2 ? 'left' : 'right';
      // 悬停时圆钮会放大一点，按未放大的尺寸折算，松手后位置不会跳
      const top = Math.max(8, Math.min(win.innerHeight - SIZE - 8, Math.round(rect.top + (rect.height - SIZE) / 2)));
      this.update({ custom: { side, top } });
      if (moved) onDrop({ side, top });
    };
    this.ball.addEventListener('pointerup', end);
    this.ball.addEventListener('pointercancel', end);
  }

  /** 右下角如果压着站点的固定按钮（客服、回到顶部等），返回需要抬高的高度。 */
  private measureLift(): string {
    const win = this.doc.defaultView;
    if (!win || !this.doc.body || typeof this.doc.elementsFromPoint !== 'function') return '';
    const x = win.innerWidth - 20 - SIZE / 2;
    const y = win.innerHeight - 24 - SIZE / 2;
    for (const el of this.doc.elementsFromPoint(x, y)) {
      if (el === this.host || this.host.contains(el)) continue;
      if (win.getComputedStyle(el).position !== 'fixed') continue;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0 || rect.height > 400) continue;
      return `${Math.round(win.innerHeight - rect.top + 12)}px`;
    }
    return '';
  }

  private render(): void {
    const s = this.state;
    const translated = s.status === 'translating' || s.status === 'done';
    this.wrap.dataset.status = s.status;
    this.wrap.dataset.hidden = String(s.hidden);
    this.wrap.dataset.pos = s.custom ? 'custom' : s.position;
    this.wrap.dataset.side = s.custom ? s.custom.side : '';
    if (s.custom) {
      // 容器里卡片比圆钮高：把容器上移半个高差，圆钮顶端正好落在记下的位置上
      const lift = ((this.wrap.offsetHeight || SIZE) - SIZE) / 2;
      this.wrap.style.top = s.custom.top - lift + 'px';
      this.wrap.style.bottom = 'auto';
      this.wrap.style.transform = 'none';
      this.wrap.style.left = s.custom.side === 'left' ? '8px' : 'auto';
      this.wrap.style.right = s.custom.side === 'right' ? '8px' : 'auto';
      // 卡片在 DOM 里排在圆钮前面：靠右时正序（卡片在左），靠左时反序（卡片在右）
      this.wrap.style.flexDirection = s.custom.side === 'left' ? 'row-reverse' : 'row';
    } else {
      this.wrap.style.top = '';
      this.wrap.style.bottom = s.position === 'bottom-right' ? this.liftBottom : '';
      this.wrap.style.transform = '';
      this.wrap.style.left = '';
      this.wrap.style.right = '';
      this.wrap.style.flexDirection = '';
    }
    this.primary.textContent = translated ? '显示原文' : '翻译本页';
    this.ball.setAttribute('aria-label', translated ? '显示原文' : '翻译本页');
    this.count.textContent = `${s.done}/${s.total}`;
    const progress = s.total > 0 ? Math.min(1, s.done / s.total) : 0;
    this.prog.style.strokeDasharray = String(RING_C);
    this.prog.style.strokeDashoffset = String(RING_C * (1 - progress));
    for (const b of this.segButtons) b.classList.toggle('on', b.dataset.mode === s.mode);
    this.always.checked = s.alwaysTranslate;
    this.msg.textContent = s.message;
  }
}
