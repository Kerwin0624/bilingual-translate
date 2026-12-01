import type { SearchSource } from '../shared/types.ts';

export interface DrawerCallbacks {
  onSend(question: string): void;
  onWebChange(on: boolean): void;
  onOpenSettings(): void;
  onOpenChange?(open: boolean): void;
}

export interface DrawerOpenOptions {
  quote: string;
  modelLabel: string;
  web: boolean;
  ghost: string;
}

const CSS = `
:host { all: initial; }
.panel { position: fixed; top: 0; right: 0; bottom: 0; width: 400px; max-width: 92vw; background: #fff; color: #1f2329; border-left: 1px solid #e3e6ea; box-shadow: -12px 0 32px rgba(0,0,0,.10); transform: translateX(102%); transition: transform .22s cubic-bezier(.2,.8,.2,1); z-index: 2147483645; display: flex; flex-direction: column; font: 14px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
.panel.open { transform: none; }
header { padding: 14px 16px 10px; border-bottom: 1px solid #e3e6ea; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.title { font-weight: 700; font-size: 15px; }
.tag { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: #eaf0fb; color: #3b6fd4; }
.switch { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #6b7280; cursor: pointer; user-select: none; }
.switch input { accent-color: #3b6fd4; }
.link { margin-left: auto; border: 0; background: none; color: #3b6fd4; font-size: 12px; cursor: pointer; padding: 0; }
.quote { margin-top: 10px; padding: 8px 10px; background: #f5f6f8; border-left: 3px solid #c9ced4; font-size: 13px; color: #3b4149; max-height: 88px; overflow: auto; white-space: pre-wrap; }
.thread { flex: 1; overflow: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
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
.ghost { position: absolute; left: 10px; top: 8px; right: 10px; color: #a3a9b3; font-size: 14px; line-height: 1.6; pointer-events: none; white-space: pre-wrap; }
textarea { width: 100%; min-height: 66px; resize: vertical; border: 1px solid #e3e6ea; border-radius: 10px; padding: 8px 10px; font: inherit; font-size: 14px; line-height: 1.6; background: transparent; position: relative; color: inherit; }
textarea:focus { outline: 2px solid #3b6fd4; outline-offset: 1px; }
.crow { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.hint { font-size: 12px; color: #6b7280; flex: 1; }
.send { height: 34px; padding: 0 14px; border-radius: 8px; border: 0; background: #3b6fd4; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
.send:disabled { opacity: .5; cursor: default; }
@media (prefers-color-scheme: dark) {
  .panel { background: #1e2125; color: #e3e5e8; border-left-color: #2f343a; }
  header, .composer { border-color: #2f343a; }
  .quote, .msg.a { background: #262a2f; color: #cfd4da; }
  textarea { border-color: #2f343a; }
}
`;

export class Drawer {
  readonly host: HTMLDivElement;
  private doc: Document;
  private cb: DrawerCallbacks;
  private panel: HTMLDivElement;
  private quote: HTMLDivElement;
  private modelTag: HTMLSpanElement;
  private web: HTMLInputElement;
  private thread: HTMLDivElement;
  private input: HTMLTextAreaElement;
  private ghost: HTMLDivElement;
  private hint: HTMLSpanElement;
  private sendBtn: HTMLButtonElement;
  private turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  private busy = false;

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
    row.append(title, this.modelTag, sw, settings);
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
    this.hint = doc.createElement('span');
    this.hint.className = 'hint';
    this.sendBtn = doc.createElement('button');
    this.sendBtn.className = 'send';
    this.sendBtn.type = 'button';
    this.sendBtn.textContent = '发送';
    crow.append(this.hint, this.sendBtn);
    composer.append(wrap, crow);

    this.panel.append(header, this.thread, composer);
    root.append(style, this.panel);
    doc.documentElement.appendChild(this.host);

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !this.input.value && this.ghost.style.display !== 'none') {
        e.preventDefault();
        this.input.value = this.ghost.textContent ?? '';
        this.ghost.style.display = 'none';
        this.hint.textContent = '已接受预填，可继续修改';
        this.input.setSelectionRange(this.input.value.length, this.input.value.length);
      }
    });
    this.input.addEventListener('input', () => {
      this.ghost.style.display = this.input.value ? 'none' : 'block';
    });
    this.sendBtn.addEventListener('click', () => {
      if (this.busy) return;
      const q = this.input.value.trim() || (this.ghost.textContent ?? '').trim();
      if (!q) return;
      this.cb.onSend(q);
    });
  }

  open(opts: DrawerOpenOptions): void {
    this.quote.textContent = opts.quote.length > 260 ? opts.quote.slice(0, 260) + '…' : opts.quote;
    this.modelTag.textContent = opts.modelLabel;
    this.web.checked = opts.web;
    this.thread.textContent = '';
    this.turns = [];
    this.setGhost(opts.ghost);
    this.panel.classList.add('open');
    this.cb.onOpenChange?.(true);
    this.doc.defaultView?.setTimeout(() => this.input.focus(), 240);
  }

  close(): void {
    this.panel.classList.remove('open');
    this.cb.onOpenChange?.(false);
  }

  isOpen(): boolean {
    return this.panel.classList.contains('open');
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.sendBtn.disabled = busy;
    this.sendBtn.textContent = busy ? '生成中…' : '发送';
  }

  setGhost(text: string): void {
    this.ghost.textContent = text;
    this.input.value = '';
    this.ghost.style.display = 'block';
    this.hint.textContent = '按 Tab 接受预填，或直接输入你的问题';
  }

  appendQuestion(text: string): void {
    const el = this.doc.createElement('div');
    el.className = 'msg q';
    el.textContent = text;
    this.thread.appendChild(el);
    this.turns.push({ role: 'user', text });
    this.thread.scrollTop = this.thread.scrollHeight;
  }

  appendAnswer(answer: string, sources: SearchSource[], webUsed: boolean): void {
    const el = this.doc.createElement('div');
    el.className = 'msg a';
    const badge = this.doc.createElement('span');
    badge.className = 'badge';
    badge.textContent = webUsed ? `已联网核对 · ${sources.length} 个来源` : '仅基于原文与模型知识，未联网核对';
    const body = this.doc.createElement('div');
    body.textContent = answer;
    el.append(badge, body);
    if (sources.length) {
      const box = this.doc.createElement('div');
      box.className = 'sources';
      const title = this.doc.createElement('b');
      title.textContent = '来源';
      const ol = this.doc.createElement('ol');
      for (const s of sources) {
        const li = this.doc.createElement('li');
        const a = this.doc.createElement('a');
        a.href = s.url;
        a.target = '_blank';
        a.rel = 'noreferrer';
        a.textContent = s.title;
        li.appendChild(a);
        ol.appendChild(li);
      }
      box.append(title, ol);
      el.appendChild(box);
    }
    this.thread.appendChild(el);
    this.turns.push({ role: 'assistant', text: answer });
    this.thread.scrollTop = this.thread.scrollHeight;
  }

  appendError(message: string): void {
    const el = this.doc.createElement('div');
    el.className = 'msg err';
    el.textContent = message;
    this.thread.appendChild(el);
  }

  history(): Array<{ role: 'user' | 'assistant'; text: string }> {
    return this.turns.slice(-6);
  }
}
