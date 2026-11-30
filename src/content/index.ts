import type { DisplayMode, PublicSettings, TranslateItem, TranslateResponse } from '../shared/types.ts';
import { planBatches } from './batcher.ts';
import { extractUnits, prioritizeUnits, type Unit } from './extract.ts';
import { Injector } from './inject.ts';
import { createDomObserver, type DomObserver } from './observer.ts';
import { Widget, type WidgetStatus } from './widget.ts';

type PageStatus = WidgetStatus;

const DEFAULT_PUBLIC: PublicSettings = {
  model: '',
  reasoningEffort: 'max',
  displayMode: 'bilingual',
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: 'bottom-right',
  concurrency: 8,
  hasApiKey: false,
};

class PageTranslator {
  private settings: PublicSettings = DEFAULT_PUBLIC;
  private status: PageStatus = 'idle';
  private message = '';
  private injector: Injector;
  private widget: Widget | null = null;
  private observer: DomObserver | null = null;
  private units = new Map<string, Unit>();
  private doneIds = new Set<string>();
  private nextId = 1;
  private url = location.href;

  private doc: Document;

  constructor(doc: Document) {
    this.doc = doc;
    this.injector = new Injector(doc);
  }

  async init(): Promise<void> {
    this.settings = await this.readSettings();
    const host = location.hostname;
    if (this.settings.disabledHosts.includes(host)) return;

    this.widget = new Widget(this.doc, {
      onToggle: () => void this.toggle(),
      onModeChange: (mode) => void this.setMode(mode),
      onAlwaysTranslateChange: (on) => void this.setAlwaysTranslate(on),
      onOpenSettings: () => void this.send({ type: 'open-options' }),
    });
    this.injector.applyDisplayMode(this.settings.displayMode);
    this.syncWidget();

    chrome.runtime.onMessage.addListener((msg: { type?: string }) => {
      if (msg?.type === 'toggle') void this.toggle();
      return undefined;
    });
    this.doc.addEventListener('click', (e) => this.onClick(e), true);
    this.watchNavigation();

    if (this.settings.alwaysTranslateHosts.includes(host)) void this.start();
  }

  async start(): Promise<void> {
    if (this.status === 'translating') return;
    const { units, truncated } = extractUnits(this.doc.body);
    if (!units.length) {
      this.status = 'error';
      this.message = '此页面没有可翻译的外文内容';
      this.syncWidget();
      return;
    }
    this.units = new Map(units.map((u) => [u.id, u]));
    this.doneIds.clear();
    this.nextId = units.length + 1;
    this.status = 'translating';
    this.message = truncated ? `本页内容过多，仅翻译前 ${units.length} 段` : '';
    for (const unit of units) this.injector.addPlaceholder(unit);
    this.syncWidget();
    this.startObserver();
    await this.translateUnits(prioritizeUnits(units, window.innerHeight));
    if (this.status === 'translating') this.status = 'done';
    this.syncWidget();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.injector.removeAll();
    this.units.clear();
    this.doneIds.clear();
    this.status = 'idle';
    this.message = '';
    this.syncWidget();
  }

  async toggle(): Promise<void> {
    if (this.status === 'translating' || this.status === 'done') this.stop();
    else await this.start();
  }

  async setMode(mode: DisplayMode): Promise<void> {
    this.settings.displayMode = mode;
    this.injector.applyDisplayMode(mode);
    this.syncWidget();
    await this.send({ type: 'set-display-mode', mode });
  }

  async setAlwaysTranslate(on: boolean): Promise<void> {
    const host = location.hostname;
    const set = new Set(this.settings.alwaysTranslateHosts);
    if (on) set.add(host);
    else set.delete(host);
    this.settings.alwaysTranslateHosts = [...set];
    this.syncWidget();
    await this.send({ type: 'set-always-translate', host, on });
  }

  private async translateUnits(units: Unit[]): Promise<void> {
    const items: TranslateItem[] = [];
    for (const unit of units) unit.segments.forEach((text, i) => items.push({ id: `${unit.id}:${i}`, text }));
    const batches = planBatches(items);
    const collected = new Map<string, string[]>();
    const errors = new Map<string, string>();
    const fatals: string[] = [];

    await Promise.all(
      batches.map(async (batch) => {
        const res = await this.request(batch);
        if (!res.ok) {
          fatals.push(res.error.message);
          return;
        }
        for (const r of res.results) {
          const [uid, idx] = r.id.split(':');
          const arr = collected.get(uid!) ?? [];
          arr[Number(idx)] = r.text;
          collected.set(uid!, arr);
        }
        for (const f of res.failed) {
          const uid = f.id.split(':')[0]!;
          if (!errors.has(uid)) errors.set(uid, f.error.message);
        }
      }),
    );

    for (const unit of units) {
      const parts = collected.get(unit.id);
      if (fatals.length) {
        this.injector.setError(unit.id, `${fatals[0]} · 点击重试`);
      } else if (errors.has(unit.id) || !parts || parts.some((p) => p === undefined)) {
        this.injector.setError(unit.id, `${errors.get(unit.id) ?? '翻译失败'} · 点击重试`);
      } else {
        this.injector.setTranslation(unit.id, parts.join('\n'));
        this.doneIds.add(unit.id);
      }
    }
    if (fatals.length) {
      this.status = 'error';
      this.message = fatals[0]!;
    }
    this.syncWidget();
  }

  private async request(items: TranslateItem[]): Promise<TranslateResponse> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = (await chrome.runtime.sendMessage({ type: 'translate', items })) as TranslateResponse | undefined;
        if (res) return res;
      } catch {
        // 后台被回收或扩展重载：重试一次
      }
    }
    return { ok: false, error: { code: 'network', message: '扩展后台无响应，请刷新页面' } };
  }

  private async readSettings(): Promise<PublicSettings> {
    try {
      const res = (await chrome.runtime.sendMessage({ type: 'get-public-settings' })) as PublicSettings | undefined;
      if (res) return { ...DEFAULT_PUBLIC, ...res };
    } catch {
      // 扩展上下文失效：用默认值
    }
    return DEFAULT_PUBLIC;
  }

  private async send(msg: { type: string; [key: string]: unknown }): Promise<void> {
    try {
      await chrome.runtime.sendMessage(msg);
    } catch {
      // 忽略：设置保存失败不影响当前页面
    }
  }

  private startObserver(): void {
    if (this.observer) return;
    this.observer = createDomObserver(
      this.doc.body,
      { onAdded: (nodes) => this.onNodesAdded(nodes), onTextChanged: (node) => this.onTextChanged(node) },
      (node) => this.isOwnNode(node),
    );
  }

  private onNodesAdded(nodes: Node[]): void {
    if (this.status !== 'translating' && this.status !== 'done') return;
    const fresh: Unit[] = [];
    for (const node of nodes) {
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      if (!el || this.isOwnNode(el)) continue;
      const { units } = extractUnits(el, { idStart: this.nextId });
      for (const unit of units) {
        if (this.units.has(unit.id)) continue;
        this.units.set(unit.id, unit);
        fresh.push(unit);
      }
      this.nextId += units.length;
    }
    if (!fresh.length) return;
    for (const unit of fresh) this.injector.addPlaceholder(unit);
    this.syncWidget();
    void this.translateUnits(prioritizeUnits(fresh, window.innerHeight));
  }

  private onTextChanged(node: Text): void {
    if (this.status !== 'translating' && this.status !== 'done') return;
    const owner = [...this.units.values()].find((u) => u.el.contains(node));
    if (!owner) return;
    const { units } = extractUnits(owner.el, { idStart: 1, ignoreMarks: true });
    const fresh = units[0];
    if (!fresh || fresh.segments.join('\n') === owner.segments.join('\n')) return;
    fresh.id = owner.id;
    this.units.set(owner.id, fresh);
    this.injector.setPending(owner.id);
    void this.translateUnits([fresh]);
  }

  private onClick(e: Event): void {
    const target = e.target as Element | null;
    const block = target?.closest?.('.bt-trans[data-bt-state="error"]') as HTMLElement | null;
    if (!block) return;
    const uid = block.dataset.btFor;
    const unit = uid ? this.units.get(uid) : undefined;
    if (!unit) return;
    this.injector.setPending(unit.id);
    void this.translateUnits([unit]);
  }

  private isOwnNode(node: Node): boolean {
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!el) return false;
    return Boolean(el.closest('.bt-trans, .bt-wrap, .bt-orig, #bt-widget-host'));
  }

  private watchNavigation(): void {
    const nav = (window as unknown as { navigation?: { addEventListener(type: string, cb: () => void): void } }).navigation;
    if (nav?.addEventListener) nav.addEventListener('navigate', () => this.onUrlChange());
    setInterval(() => this.onUrlChange(), 500);
  }

  private onUrlChange(): void {
    const key = `${location.origin}${location.pathname}${location.search}`;
    if (key === this.url) return;
    this.url = key;
    if (this.status === 'translating' || this.status === 'done') {
      this.stop();
      void this.start();
    } else {
      this.syncWidget();
    }
  }

  private syncWidget(): void {
    this.widget?.update({
      status: this.status,
      done: this.doneIds.size,
      total: this.units.size,
      mode: this.settings.displayMode,
      alwaysTranslate: this.settings.alwaysTranslateHosts.includes(location.hostname),
      position: this.settings.widgetPosition,
      message: this.message,
    });
  }
}

const globalRef = window as unknown as { __btTranslator?: PageTranslator };
if (!globalRef.__btTranslator) {
  globalRef.__btTranslator = new PageTranslator(document);
  void globalRef.__btTranslator.init();
}
