import { renderMarkdown } from '../shared/markdown.ts';
import type { SearchSource } from '../shared/types.ts';

export interface DrawerCallbacks {
  onSend(question: string): void;
  /** 生成中点「停止」 */
  onStop?(): void;
  onWebChange(on: boolean): void;
  onOpenSettings(): void;
  onOpenChange?(open: boolean): void;
  /** 新会话需要模型根据选区生成预填建议 */
  onSuggest?(context: string): void;
}

export interface DrawerOpenOptions {
  /** 发给模型的完整上下文（原文 + 页面标题 / 网址） */
  context: string;
  /** 顶部引用区显示的文字 */
  quote: string;
  modelLabel: string;
  web: boolean;
  pageTitle: string;
  /** 深读卡片里点问题进来：直接填进输入框 */
  preset?: string;
}

interface Turn {
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  /** 思考块是否展开；undefined 视为展开 */
  thinkOpen?: boolean;
  /** 是否还由程序自动收起思考块；用户手动点过标题后置为 false */
  thinkAuto?: boolean;
  phase?: 'queries' | 'search' | 'thinking' | 'answer';
  streaming?: boolean;
  stopped?: boolean;
  sources?: SearchSource[];
  webUsed?: boolean;
}

interface Session {
  id: number;
  context: string;
  quote: string;
  title: string;
  turns: Turn[];
  suggestions: string[];
  index: number;
  suggesting: boolean;
  busy: boolean;
}

const SIDE_LIMIT = 5;
const FALLBACK_GHOST = '解释这段内容的含义，并说明它对我方采购选型意味着什么';
const PHASE_TEXT: Record<string, string> = {
  queries: '正在生成检索词…',
  search: '正在联网检索…',
  thinking: '思考中…',
};

const CSS = `
:host { all: initial; }
.panel { position: fixed; top: 0; right: 0; bottom: 0; width: 660px; max-width: 96vw; background: #fff; color: #1f2329; border-left: 1px solid #e3e6ea; box-shadow: -12px 0 32px rgba(0,0,0,.10); transform: translateX(102%); transition: transform .22s cubic-bezier(.2,.8,.2,1); z-index: 2147483645; display: flex; font: 14px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
.panel.open { transform: none; }

.side { width: 212px; flex: none; border-right: 1px solid #e3e6ea; background: #f7f8fa; display: flex; flex-direction: column; min-width: 0; }
.side .proj { display: flex; align-items: center; gap: 8px; padding: 14px 14px 8px; font-size: 14px; font-weight: 600; }
.side .proj svg { flex: none; }
.side .proj span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side .new { margin: 0 12px 8px; height: 32px; border-radius: 9px; border: 1px solid #e3e6ea; background: #fff; font: inherit; font-size: 13px; color: inherit; cursor: pointer; }
.side .new:hover { border-color: #3b6fd4; color: #3b6fd4; }
.side .list { flex: 1; overflow: auto; padding: 0 6px 6px; }
.side .item { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 9px; font-size: 13px; color: #3b4149; cursor: pointer; }
.side .item:hover { background: #eceef1; }
.side .item.on { background: #e8eefb; color: #1f2329; font-weight: 600; }
.side .item .txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side .item .dot { margin-left: auto; width: 8px; height: 8px; border-radius: 50%; background: #3b6fd4; flex: none; }
.side .more { padding: 4px 14px 10px; font-size: 12px; color: #6b7280; cursor: pointer; display: none; }
.side .note { padding: 8px 14px 12px; border-top: 1px solid #e3e6ea; font-size: 11px; color: #9aa3ad; line-height: 1.5; }

.main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
header { padding: 14px 16px 10px; border-bottom: 1px solid #e3e6ea; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.title { font-weight: 700; font-size: 15px; }
.tag { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: #eaf0fb; color: #3b6fd4; }
.switch { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #6b7280; cursor: pointer; user-select: none; }
.switch input { accent-color: #3b6fd4; }
.right { margin-left: auto; display: inline-flex; align-items: center; gap: 10px; }
.link { border: 0; background: none; color: #3b6fd4; font-size: 12px; cursor: pointer; padding: 0; }
.close { border: 0; background: none; color: #6b7280; font-size: 17px; line-height: 1; cursor: pointer; padding: 2px 4px; border-radius: 6px; }
.close:hover { background: #f1f3f5; color: #1f2329; }
.quote { margin-top: 10px; padding: 8px 10px; background: #f5f6f8; border-left: 3px solid #c9ced4; font-size: 13px; color: #3b4149; max-height: 88px; overflow: auto; white-space: pre-wrap; }
.thread { flex: 1; overflow: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.empty { color: #9aa3ad; font-size: 13px; margin: auto 0; text-align: center; }
.msg { max-width: 94%; font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.q { align-self: flex-end; background: #3b6fd4; color: #fff; padding: 8px 12px; border-radius: 12px 12px 2px 12px; }
.msg.a { align-self: flex-start; background: #f5f6f8; padding: 10px 12px; border-radius: 12px 12px 12px 2px; }
.msg.a .badge { display: block; font-size: 12px; color: #6b7280; margin-bottom: 6px; }
.msg.err { align-self: flex-start; color: #c0392b; background: #fdecea; padding: 8px 12px; border-radius: 10px; }
.sources { margin-top: 8px; padding-top: 8px; border-top: 1px dashed #e3e6ea; font-size: 13px; }
.sources ol { margin: 4px 0 0; padding-left: 18px; }
.sources a { color: #3b6fd4; text-decoration: none; }

.composer { border-top: 1px solid #e3e6ea; padding: 10px 12px calc(12px + env(safe-area-inset-bottom, 0px)); }
.input-wrap { position: relative; }
.ghost { position: absolute; left: 10px; top: 8px; right: 10px; color: #a3a9b3; font-size: 14px; line-height: 1.6; pointer-events: none; white-space: pre-wrap; display: none; }
.ghost.gen { color: #b6bcc5; }
.ghost .pill { display: inline-block; vertical-align: 1px; margin-right: 6px; font-size: 11px; padding: 1px 6px; border-radius: 999px; background: #eef3fd; color: #3b6fd4; }
textarea { width: 100%; min-height: 66px; resize: vertical; border: 1px solid #e3e6ea; border-radius: 10px; padding: 8px 10px; font: inherit; font-size: 14px; line-height: 1.6; background: transparent; position: relative; color: inherit; }
textarea:focus { outline: 2px solid #3b6fd4; outline-offset: 1px; }
.crow { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.hint { font-size: 11.5px; color: #6b7280; flex: 1; display: flex; gap: 9px; flex-wrap: nowrap; align-items: center; white-space: nowrap; overflow: hidden; }
.hint span { display: inline-flex; align-items: center; gap: 4px; }
.hint .swap { color: #3b6fd4; cursor: pointer; display: none; }
kbd { font: 10.5px/1 ui-monospace, SFMono-Regular, Menlo, monospace; background: #f1f3f5; border: 1px solid #dfe3e8; border-bottom-width: 2px; border-radius: 5px; padding: 3px 4px; color: #4b5563; }
.send { height: 34px; padding: 0 14px; border-radius: 8px; border: 0; background: #3b6fd4; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
.send:disabled { opacity: .5; cursor: default; }
.send.stop { background: #c0392b; }
.msg.a .md { white-space: normal; }
.msg.a .md > :first-child { margin-top: 0; }
.msg.a .md > :last-child { margin-bottom: 0; }
.msg.a .md p { margin: 6px 0; }
.msg.a .md ul, .msg.a .md ol { margin: 6px 0; padding-left: 20px; }
.msg.a .md li { margin: 2px 0; }
.msg.a .md code { font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: #eceef1; border-radius: 4px; padding: 1px 4px; }
.msg.a .md pre { margin: 6px 0; padding: 8px 10px; background: #eceef1; border-radius: 8px; overflow: auto; }
.msg.a .md pre code { background: transparent; padding: 0; }
.msg.a .md blockquote { margin: 6px 0; padding: 2px 10px; border-left: 3px solid #d5d9df; color: #4b5563; }
.msg.a .md a { color: #3b6fd4; }
.msg.a .md h1, .msg.a .md h2, .msg.a .md h3, .msg.a .md h4, .msg.a .md h5, .msg.a .md h6 { margin: 10px 0 4px; font-size: 14px; font-weight: 600; }
.msg.a .md hr { border: 0; border-top: 1px solid #e3e6ea; margin: 8px 0; }
.msg.a .md table { border-collapse: collapse; margin: 6px 0; font-size: 13px; }
.msg.a .md th, .msg.a .md td { border: 1px solid #e3e6ea; padding: 4px 8px; }
.msg.a .md th { background: #f0f2f5; }
.status { font-size: 12px; color: #6b7280; padding: 2px 0 6px; }
.think { margin: 2px 0 8px; border: 1px solid #e3e6ea; border-radius: 8px; background: #f7f8fa; }
.think-head { display: block; width: 100%; text-align: left; padding: 6px 10px; border: 0; background: transparent; font: inherit; font-size: 12px; color: #6b7280; cursor: pointer; }
.think-body { padding: 0 10px 8px; font-size: 12px; line-height: 1.6; color: #6b7280; white-space: pre-wrap; word-break: break-word; }
.stopped { margin-top: 6px; font-size: 12px; color: #9aa3ad; }
@media (prefers-color-scheme: dark) {
  .panel { background: #1e2125; color: #e3e5e8; border-left-color: #2f343a; }
  .side { background: #191c20; border-right-color: #2f343a; }
  .side .new { background: #1e2125; color: #e3e5e8; border-color: #2f343a; }
  .side .item { color: #cfd4da; }
  .side .item:hover { background: #262a2f; }
  .side .item.on { background: #24304a; color: #fff; }
  .side .note { border-top-color: #2f343a; }
  header, .composer { border-bottom-color: #2f343a; border-top-color: #2f343a; }
  .quote, .msg.a { background: #262a2f; color: #cfd4da; }
  textarea { border-color: #2f343a; }
  kbd { background: #262a2f; border-color: #3a4047; color: #cfd4da; }
  .ghost .pill { background: #24304a; }
  .think { background: #262a2f; border-color: #3a4047; }
  .think-head, .think-body { color: #9aa3ad; }
  .msg.a .md code, .msg.a .md pre { background: #2f343a; }
  .msg.a .md th { background: #2f343a; }
  .msg.a .md th, .msg.a .md td { border-color: #3a4047; }
  .msg.a .md blockquote { border-left-color: #3a4047; color: #9aa3ad; }
}
`;

export class Drawer {
  readonly host: HTMLDivElement;
  private doc: Document;
  private cb: DrawerCallbacks;
  private panel: HTMLDivElement;
  private projName: HTMLSpanElement;
  private sideList: HTMLDivElement;
  private sideMore: HTMLDivElement;
  private modelTag: HTMLSpanElement;
  private web: HTMLInputElement;
  private quote: HTMLDivElement;
  private thread: HTMLDivElement;
  private ghost: HTMLDivElement;
  private input: HTMLTextAreaElement;
  private swap: HTMLSpanElement;
  private sendBtn: HTMLButtonElement;
  private sessions: Session[] = [];
  private current: Session | null = null;
  private expanded = false;
  private seq = 1;
  private liveSessionId = -1;
  private liveEl: HTMLElement | null = null;

  constructor(doc: Document, cb: DrawerCallbacks) {
    this.doc = doc;
    this.cb = cb;
    this.host = doc.createElement('div');
    this.host.id = 'bt-drawer-host';
    const root = this.host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    this.panel = doc.createElement('div');
    this.panel.className = 'panel';

    // 左侧记录栏
    const side = doc.createElement('aside');
    side.className = 'side';
    const proj = doc.createElement('div');
    proj.className = 'proj';
    proj.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
    this.projName = doc.createElement('span');
    proj.appendChild(this.projName);
    const newBtn = doc.createElement('button');
    newBtn.className = 'new';
    newBtn.type = 'button';
    newBtn.textContent = '+ 新追问';
    newBtn.addEventListener('click', () => this.startNew());
    this.sideList = doc.createElement('div');
    this.sideList.className = 'list';
    this.sideMore = doc.createElement('div');
    this.sideMore.className = 'more';
    this.sideMore.textContent = '展开显示';
    this.sideMore.addEventListener('click', () => {
      this.expanded = true;
      this.renderSide();
    });
    const note = doc.createElement('div');
    note.className = 'note';
    note.textContent = '记录只保留在本次浏览中，关闭页面即消失。';
    side.append(proj, newBtn, this.sideList, this.sideMore, note);

    // 右侧对话区
    const main = doc.createElement('section');
    main.className = 'main';
    const header = doc.createElement('header');
    const row = doc.createElement('div');
    row.className = 'row';
    const title = doc.createElement('span');
    title.className = 'title';
    title.textContent = '追问';
    this.modelTag = doc.createElement('span');
    this.modelTag.className = 'tag';
    const sw = doc.createElement('label');
    sw.className = 'switch';
    this.web = doc.createElement('input');
    this.web.type = 'checkbox';
    this.web.addEventListener('change', () => this.cb.onWebChange(this.web.checked));
    const swText = doc.createElement('span');
    swText.textContent = '联网核对';
    sw.append(this.web, swText);
    const settings = doc.createElement('button');
    settings.className = 'link';
    settings.type = 'button';
    settings.textContent = '设置';
    settings.addEventListener('click', () => this.cb.onOpenSettings());
    const close = doc.createElement('button');
    close.className = 'close';
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭');
    close.addEventListener('click', () => this.close());
    const right = doc.createElement('span');
    right.className = 'right';
    right.append(settings, close);
    row.append(title, this.modelTag, sw, right);
    this.quote = doc.createElement('div');
    this.quote.className = 'quote';
    header.append(row, this.quote);

    this.thread = doc.createElement('div');
    this.thread.className = 'thread';

    const composer = doc.createElement('div');
    composer.className = 'composer';
    const wrap = doc.createElement('div');
    wrap.className = 'input-wrap';
    this.ghost = doc.createElement('div');
    this.ghost.className = 'ghost';
    this.input = doc.createElement('textarea');
    this.input.rows = 3;
    this.input.spellcheck = false;
    wrap.append(this.ghost, this.input);

    const crow = doc.createElement('div');
    crow.className = 'crow';
    const hint = doc.createElement('div');
    hint.className = 'hint';
    hint.append(
      this.keyHint('Enter', '发送'),
      this.keyHint('Shift + Enter', '换行'),
      this.keyHint('Tab', '接受预填'),
    );
    this.swap = doc.createElement('span');
    this.swap.className = 'swap';
    this.swap.textContent = '换一条';
    this.swap.addEventListener('click', () => this.nextSuggestion());
    hint.appendChild(this.swap);
    this.sendBtn = doc.createElement('button');
    this.sendBtn.className = 'send';
    this.sendBtn.type = 'button';
    this.sendBtn.textContent = '发送';
    this.sendBtn.addEventListener('click', () => {
      if (this.current?.busy) this.cb.onStop?.();
      else this.submit();
    });
    crow.append(hint, this.sendBtn);
    composer.append(wrap, crow);

    main.append(header, this.thread, composer);
    this.panel.append(side, main);
    root.append(style, this.panel);
    doc.documentElement.appendChild(this.host);

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey && !this.input.value && this.hasGhost()) {
        e.preventDefault();
        this.input.value = this.ghostText();
        this.input.setSelectionRange(this.input.value.length, this.input.value.length);
        this.renderGhost();
        return;
      }
      // Enter 发送、Shift+Enter 换行；输入法组字时的 Enter 不算发送
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    });
    this.input.addEventListener('input', () => this.renderGhost());
    doc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen()) this.close();
    });
    this.renderSide();
    this.renderMain();
  }

  private keyHint(keys: string, label: string): HTMLSpanElement {
    const span = this.doc.createElement('span');
    const kbd = this.doc.createElement('kbd');
    kbd.textContent = keys;
    span.append(kbd, this.doc.createTextNode(label));
    return span;
  }

  /** 打开追问：同一段内容接着当前记录，换了内容自动新开一条。 */
  open(opts: DrawerOpenOptions): void {
    let s = this.current && this.current.context === opts.context ? this.current : null;
    if (!s) {
      s = this.createSession(opts.context, opts.quote);
      this.cb.onSuggest?.(opts.context);
    }
    this.current = s;
    this.modelTag.textContent = opts.modelLabel;
    this.web.checked = opts.web;
    this.projName.textContent = opts.pageTitle;
    if (opts.preset !== undefined) this.input.value = opts.preset;
    this.renderSide();
    this.renderMain();
    this.panel.classList.add('open');
    this.cb.onOpenChange?.(true);
    this.doc.defaultView?.setTimeout(() => this.input.focus(), 240);
  }

  /** 设置变更或回答返回后，用真实使用的模型与档位刷新标签。 */
  setModelLabel(label: string): void {
    this.modelTag.textContent = label;
  }

  setWeb(on: boolean): void {
    this.web.checked = on;
  }

  close(): void {
    this.panel.classList.remove('open');
    this.cb.onOpenChange?.(false);
  }

  isOpen(): boolean {
    return this.panel.classList.contains('open');
  }

  currentContext(): string {
    return this.current?.context ?? '';
  }

  /** 模型生成的预填建议回来了；只作用于还在等待建议的当前记录。 */
  setSuggestions(questions: string[]): void {
    const s = this.current;
    if (!s || !s.suggesting) return;
    s.suggesting = false;
    s.suggestions = questions.map((q) => q.trim()).filter(Boolean).slice(0, 3);
    s.index = 0;
    this.renderGhost();
  }

  setBusy(sessionId: number, busy: boolean): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    s.busy = busy;
    if (s === this.current) this.renderSend();
  }

  /** 记下用户的问题，返回这条记录的 id，后续回答按 id 落回正确的记录。 */
  appendQuestion(text: string): number {
    const s = this.current;
    if (!s) return -1;
    s.turns.push({ role: 'user', text });
    if (!s.title) s.title = text.length > 16 ? text.slice(0, 16) + '…' : text;
    this.renderSide();
    this.renderMain();
    return s.id;
  }

  /** 问题发出后立刻插入一条空的回答轮次，后续增量都落在它上面。 */
  beginAnswer(sessionId: number): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    s.turns.push({ role: 'assistant', text: '', streaming: true });
    s.busy = true;
    s.suggesting = false;
    if (s !== this.current) return;
    this.renderMain();
    this.liveSessionId = sessionId;
    this.liveEl = this.thread.lastElementChild as HTMLElement | null;
  }

  setPhase(sessionId: number, phase: 'queries' | 'search' | 'thinking' | 'answer'): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    t.phase = phase;
    this.renderLive();
  }

  appendThinking(sessionId: number, delta: string): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    t.thinking = (t.thinking ?? '') + delta;
    this.renderLive();
  }

  appendText(sessionId: number, delta: string): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    const first = !t.text;
    t.text += delta;
    // 正文开始输出：思考块自动收起；用户手动操作过就不再自动处理
    if (first && t.thinking && t.thinkAuto !== false && t.thinkOpen !== false) t.thinkOpen = false;
    this.renderLive();
  }

  finishAnswer(sessionId: number, r: { answer: string; sources: SearchSource[]; webUsed: boolean; followups: string[] }): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    const t = this.lastTurn(sessionId);
    if (!s || !t) return;
    t.text = r.answer;
    t.sources = r.sources;
    t.webUsed = r.webUsed;
    t.streaming = false;
    t.phase = undefined;
    s.busy = false;
    s.suggesting = false;
    s.suggestions = r.followups.map((q) => q.trim()).filter(Boolean).slice(0, 3);
    s.index = 0;
    this.renderLive();
    this.renderGhost();
    this.renderSend();
  }

  stopAnswer(sessionId: number): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    const t = this.lastTurn(sessionId);
    if (!s || !t) return;
    t.streaming = false;
    t.stopped = true;
    t.phase = undefined;
    s.busy = false;
    s.suggesting = false;
    this.renderLive();
    this.renderGhost();
    this.renderSend();
  }

  private lastTurn(sessionId: number): Turn | undefined {
    const s = this.sessions.find((x) => x.id === sessionId);
    const t = s?.turns[s.turns.length - 1];
    return t && t.role === 'assistant' ? t : undefined;
  }

  /** 原地替换某一轮的 DOM；如果是正在流式的那一轮，同步更新流式引用。 */
  private refreshTurnEl(node: HTMLElement, t: Turn): void {
    const fresh = this.renderTurn(t);
    node.replaceWith(fresh);
    if (this.liveEl === node) this.liveEl = fresh;
  }

  /** 只重绘当前流式那一轮，不动历史轮次。 */
  private renderLive(): void {
    if (this.liveSessionId < 0 || !this.liveEl) return;
    const s = this.sessions.find((x) => x.id === this.liveSessionId);
    const t = s ? this.lastTurn(this.liveSessionId) : undefined;
    if (!s || !t || s !== this.current) return;
    const fresh = this.renderTurn(t);
    this.liveEl.replaceWith(fresh);
    this.liveEl = fresh;
    this.thread.scrollTop = this.thread.scrollHeight;
  }

  appendError(sessionId: number, message: string): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    s.busy = false;
    const last = s.turns[s.turns.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      // 流式失败：空白的回答轮次直接去掉，已有内容只收尾状态
      if (!last.text.trim() && !last.thinking) s.turns.pop();
      else {
        last.streaming = false;
        last.phase = undefined;
      }
    }
    if (s !== this.current) return;
    this.renderMain();
    const el = this.doc.createElement('div');
    el.className = 'msg err';
    el.textContent = message;
    this.thread.appendChild(el);
    this.thread.scrollTop = this.thread.scrollHeight;
    this.renderSend();
  }

  history(): Array<{ role: 'user' | 'assistant'; text: string }> {
    const s = this.current;
    if (!s) return [];
    return s.turns.slice(-6).map((t) => ({ role: t.role, text: t.text }));
  }

  private createSession(context: string, quote: string): Session {
    const s: Session = { id: this.seq++, context, quote, title: '', turns: [], suggestions: [], index: 0, suggesting: true, busy: false };
    this.sessions.unshift(s);
    return s;
  }

  private startNew(): void {
    const base = this.current;
    if (!base) return;
    const s = this.createSession(base.context, base.quote);
    this.current = s;
    this.input.value = '';
    this.cb.onSuggest?.(s.context);
    this.renderSide();
    this.renderMain();
    this.input.focus();
  }

  private submit(): void {
    const s = this.current;
    if (!s || s.busy) return;
    const q = this.input.value.trim() || this.ghostText();
    if (!q) return;
    this.input.value = '';
    this.cb.onSend(q);
  }

  private hasGhost(): boolean {
    return Boolean(this.current) && !this.current!.suggesting;
  }

  private ghostText(): string {
    const s = this.current;
    if (!s || s.suggesting) return '';
    return s.suggestions.length ? s.suggestions[s.index % s.suggestions.length]! : FALLBACK_GHOST;
  }

  private nextSuggestion(): void {
    const s = this.current;
    if (!s || s.suggestions.length < 2) return;
    s.index = (s.index + 1) % s.suggestions.length;
    this.renderGhost();
  }

  private renderSide(): void {
    this.sideList.textContent = '';
    const shown = this.expanded ? this.sessions : this.sessions.slice(0, SIDE_LIMIT);
    for (const s of shown) {
      const item = this.doc.createElement('div');
      item.className = 'item' + (s === this.current ? ' on' : '');
      const txt = this.doc.createElement('span');
      txt.className = 'txt';
      txt.textContent = s.title || '新追问…';
      item.appendChild(txt);
      if (s === this.current) {
        const dot = this.doc.createElement('span');
        dot.className = 'dot';
        item.appendChild(dot);
      }
      item.addEventListener('click', () => {
        this.current = s;
        this.input.value = '';
        this.renderSide();
        this.renderMain();
      });
      this.sideList.appendChild(item);
    }
    this.sideMore.style.display = this.sessions.length > SIDE_LIMIT && !this.expanded ? 'block' : 'none';
  }

  private renderMain(): void {
    const s = this.current;
    this.quote.textContent = s ? (s.quote.length > 260 ? s.quote.slice(0, 260) + '…' : s.quote) : '';
    this.thread.textContent = '';
    if (!s) {
      const empty = this.doc.createElement('div');
      empty.className = 'empty';
      empty.textContent = '在页面上划词，点「追问」开始。';
      this.thread.appendChild(empty);
    } else if (!s.turns.length) {
      const empty = this.doc.createElement('div');
      empty.className = 'empty';
      empty.textContent = '预填问题由模型根据选区生成，Tab 接受，也可以直接输入。';
      this.thread.appendChild(empty);
    } else {
      for (const t of s.turns) this.thread.appendChild(this.renderTurn(t));
      this.thread.scrollTop = this.thread.scrollHeight;
    }
    // 整段重绘后流式引用失效，等下一次 beginAnswer 重新建立
    this.liveSessionId = -1;
    this.liveEl = null;
    this.renderGhost();
    this.renderSend();
  }

  private renderSend(): void {
    const busy = Boolean(this.current?.busy);
    this.sendBtn.disabled = false;
    this.sendBtn.textContent = busy ? '停止' : '发送';
    this.sendBtn.classList.toggle('stop', busy);
  }

  private renderTurn(t: Turn): HTMLElement {
    const el = this.doc.createElement('div');
    el.className = 'msg ' + (t.role === 'user' ? 'q' : 'a');
    if (t.role === 'user') {
      el.textContent = t.text;
      return el;
    }
    if (t.streaming && t.phase && t.phase !== 'answer' && !t.text) {
      const st = this.doc.createElement('div');
      st.className = 'status';
      st.textContent = PHASE_TEXT[t.phase] ?? '';
      el.appendChild(st);
    }
    if (t.thinking) {
      const box = this.doc.createElement('div');
      box.className = 'think';
      const open = t.thinkOpen !== false;
      const head = this.doc.createElement('button');
      head.type = 'button';
      head.className = 'think-head';
      head.textContent = open ? '思考' : '思考（已收起）';
      const thinkBody = this.doc.createElement('div');
      thinkBody.className = 'think-body';
      thinkBody.textContent = t.thinking;
      thinkBody.hidden = !open;
      head.addEventListener('click', () => {
        t.thinkAuto = false;
        t.thinkOpen = !open;
        const turnEl = box.closest('.msg') as HTMLElement | null;
        if (turnEl) this.refreshTurnEl(turnEl, t);
      });
      box.append(head, thinkBody);
      el.appendChild(box);
    }
    const badge = this.doc.createElement('span');
    badge.className = 'badge';
    const sources = t.sources ?? [];
    badge.textContent = t.webUsed ? '已联网核对 · ' + sources.length + ' 个来源' : '仅基于原文与模型知识，未联网核对';
    const body = this.doc.createElement('div');
    body.className = 'md';
    body.appendChild(renderMarkdown(this.doc, t.text));
    el.append(badge, body);
    if (t.stopped) {
      const note = this.doc.createElement('div');
      note.className = 'stopped';
      note.textContent = '已停止';
      el.appendChild(note);
    }
    if (sources.length) {
      const box = this.doc.createElement('div');
      box.className = 'sources';
      const title = this.doc.createElement('b');
      title.textContent = '来源';
      const ol = this.doc.createElement('ol');
      for (const src of sources) {
        const li = this.doc.createElement('li');
        const a = this.doc.createElement('a');
        a.href = src.url;
        a.target = '_blank';
        a.rel = 'noreferrer';
        a.textContent = src.title;
        li.appendChild(a);
        ol.appendChild(li);
      }
      box.append(title, ol);
      el.appendChild(box);
    }
    return el;
  }

  private renderGhost(): void {
    const s = this.current;
    this.ghost.textContent = '';
    if (!s || this.input.value) {
      this.ghost.style.display = 'none';
      this.swap.style.display = 'none';
      return;
    }
    this.ghost.style.display = 'block';
    if (s.suggesting) {
      this.ghost.className = 'ghost gen';
      this.ghost.textContent = '正在根据选区生成建议…';
      this.swap.style.display = 'none';
      return;
    }
    this.ghost.className = 'ghost';
    if (!s.suggestions.length) {
      this.ghost.textContent = FALLBACK_GHOST;
      this.swap.style.display = 'none';
      return;
    }
    const pill = this.doc.createElement('span');
    pill.className = 'pill';
    pill.textContent = '模型建议';
    this.ghost.append(pill, this.doc.createTextNode(this.ghostText()));
    this.swap.style.display = s.suggestions.length > 1 ? 'inline-flex' : 'none';
  }
}
