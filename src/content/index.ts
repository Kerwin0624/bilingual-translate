import { DEFAULT_FEATURES } from '../shared/constants.ts';
import type { AskResponse, DisplayMode, FeatureKey, FeatureModel, PublicSettings, TranslateItem, TranslateResponse } from '../shared/types.ts';
import { renderDeepCard, renderDeepError, renderDeepLoading } from './deepcard.ts';
import { Drawer } from './drawer.ts';
import { SelectionPopover } from './select.ts';
import { planBatches } from './batcher.ts';
import { extractUnits, nearestBlockAncestor, type Unit } from './extract.ts';
import { Injector } from './inject.ts';
import { createDomObserver, type DomObserver } from './observer.ts';
import { Widget, type WidgetStatus } from './widget.ts';

type PageStatus = WidgetStatus;

const DEFAULT_PUBLIC: PublicSettings = {
  displayMode: 'bilingual',
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: 'bottom-right',
  concurrency: 8,
  hasApiKey: false,
  activeProfile: null,
  features: DEFAULT_FEATURES,
  hasTavilyKey: false,
};

const VISIBLE_MARGIN = '400px 0px';
const FLUSH_DELAY_MS = 120;

class PageTranslator {
  private settings: PublicSettings = DEFAULT_PUBLIC;
  private status: PageStatus = 'idle';
  private message = '';
  private active = false;
  private epoch = 0;
  private injector: Injector;
  private widget: Widget | null = null;
  private domObserver: DomObserver | null = null;
  private io: IntersectionObserver | null = null;
  private units = new Map<string, Unit>();
  private byEl = new Map<Element, Unit>();
  private order = new Map<string, number>();
  private queued = new Set<string>();
  private doneIds = new Set<string>();
  private pending: Unit[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private nextId = 1;
  private url = location.href;
  private popover: SelectionPopover | null = null;
  private drawer: Drawer | null = null;
  private askContext = '';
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
    this.popover = new SelectionPopover(this.doc, {
      onAsk: (text) => this.openAsk(this.pageContext(text)),
      onDeep: (block) => this.openDeep(block),
    });
    this.drawer = new Drawer(this.doc, {
      onSend: (question) => void this.sendAsk(question),
      onWebChange: (on) => void this.send({ type: 'set-feature-web', feature: 'ask', on }),
      onOpenSettings: () => void this.send({ type: 'open-options' }),
      onOpenChange: (open) => this.widget?.update({ hidden: open }),
    });
    this.syncWidget();

    chrome.runtime.onMessage.addListener((msg: { type?: string }) => {
      if (msg?.type === 'toggle') void this.toggle();
      else if (msg?.type === 'settings-changed') void this.reloadSettings();
      return undefined;
    });
    this.doc.addEventListener('click', (e) => this.onClick(e), true);
    this.watchNavigation();

    if (this.settings.alwaysTranslateHosts.includes(host)) void this.start();
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.epoch++;
    this.reset();
    this.active = true;
    const { units, truncated } = extractUnits(this.doc.body);
    this.units = new Map(units.map((u) => [u.id, u]));
    this.byEl = new Map(units.map((u) => [u.el, u]));
    this.order = new Map(units.map((u, i) => [u.id, i]));
    this.nextId = units.length + 1;
    this.status = 'translating';
    this.message = truncated ? `本页内容过多，仅翻译前 ${units.length} 段` : '';
    this.startObservers();
    if (!units.length) {
      // 客户端渲染的页面此刻可能还是空壳：保持会话、继续观察，内容到达后再翻
      this.status = 'idle';
      this.message = '此页面暂时没有可翻译的外文内容';
    }
    this.syncWidget();
  }

  stop(): void {
    this.epoch++;
    this.reset();
    this.status = 'idle';
    this.syncWidget();
  }

  async toggle(): Promise<void> {
    if (this.active) this.stop();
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

  private reset(): void {
    this.domObserver?.disconnect();
    this.domObserver = null;
    this.io?.disconnect();
    this.io = null;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.injector.removeAll();
    this.units.clear();
    this.byEl.clear();
    this.order.clear();
    this.queued.clear();
    this.doneIds.clear();
    this.pending = [];
    this.active = false;
    this.message = '';
  }

  private async reloadSettings(): Promise<void> {
    this.settings = await this.readSettings();
    this.injector.applyDisplayMode(this.settings.displayMode);
    this.syncWidget();
  }

  private startObservers(): void {
    if (!this.domObserver) {
      this.domObserver = createDomObserver(
        this.doc.body,
        {
          onAdded: (nodes) => this.onNodesAdded(nodes),
          onTextChanged: (node) => this.onTextChanged(node),
          onAttributes: (el) => this.onAttributesChanged(el),
        },
        (node) => this.isOwnNode(node),
      );
    }
    if (!this.io) {
      const win = this.doc.defaultView;
      if (win && 'IntersectionObserver' in win) {
        this.io = new win.IntersectionObserver((entries) => this.onIntersect(entries), { rootMargin: VISIBLE_MARGIN });
      }
    }
    if (this.io) {
      for (const unit of this.units.values()) this.io.observe(unit.el);
    } else {
      for (const unit of this.units.values()) this.enqueue(unit);
      this.scheduleFlush();
    }
  }

  private onIntersect(entries: IntersectionObserverEntry[]): void {
    if (!this.active) return;
    let added = false;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const unit = this.byEl.get(entry.target);
      if (!unit) continue;
      this.io?.unobserve(entry.target);
      if (this.queued.has(unit.id)) continue;
      this.enqueue(unit);
      added = true;
    }
    if (added) this.scheduleFlush();
  }

  private enqueue(unit: Unit): void {
    if (this.queued.has(unit.id)) return;
    this.queued.add(unit.id);
    this.pending.push(unit);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, FLUSH_DELAY_MS);
  }

  private async flush(): Promise<void> {
    if (!this.pending.length) return;
    const epoch = this.epoch;
    this.pruneDetached();
    const units = this.pending.splice(0).sort((a, b) => (this.order.get(a.id) ?? 0) - (this.order.get(b.id) ?? 0));
    for (const unit of units) this.injector.addPlaceholder(unit);
    this.syncWidget();
    await this.translateUnits(units, epoch);
    if (epoch !== this.epoch) return;
    if (this.active && this.doneIds.size === this.units.size) this.status = 'done';
    this.syncWidget();
  }

  private pruneDetached(): void {
    for (const [id, unit] of [...this.units]) {
      if (unit.el.isConnected) continue;
      this.units.delete(id);
      this.byEl.delete(unit.el);
      this.order.delete(id);
      this.queued.delete(id);
      this.doneIds.delete(id);
    }
    this.pending = this.pending.filter((u) => u.el.isConnected);
  }

  private async translateUnits(units: Unit[], epoch = this.epoch): Promise<void> {
    const items: TranslateItem[] = [];
    for (const unit of units) unit.segments.forEach((text, i) => items.push({ id: `${unit.id}:${i}`, text }));
    const batches = planBatches(items);
    const collected = new Map<string, string[]>();
    const errors = new Map<string, string>();
    const fatals: string[] = [];

    await Promise.all(
      batches.map(async (batch) => {
        const res = await this.request(batch);
        if (epoch !== this.epoch) return;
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
    if (epoch !== this.epoch) return;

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
      // 致命错误（Key 无效、余额不足、模型不可用）：结束会话，错误块留在页面上；
      // 再点一次「翻译本页」会先恢复原文再重新翻译
      this.status = 'error';
      this.message = fatals[0]!;
      this.active = false;
    } else if (this.status === 'error') {
      this.status = 'translating';
      this.message = '';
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

  private onNodesAdded(nodes: Node[]): void {
    if (!this.active) return;
    const refreshed = new Set<string>();
    const scanned = new Set<Element>();
    let added = false;
    for (const node of nodes) {
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      if (!el || this.isOwnNode(el)) continue;
      const owner = this.findOwner(el);
      if (owner) {
        if (!refreshed.has(owner.id)) {
          refreshed.add(owner.id);
          this.refreshUnit(owner);
        }
        continue;
      }
      const block = nearestBlockAncestor(el);
      const scanRoot = block === this.doc.body ? el : block;
      if (scanned.has(scanRoot)) continue;
      scanned.add(scanRoot);
      if (this.addNewUnits(scanRoot)) added = true;
    }
    if (added) this.syncWidget();
  }

  private onAttributesChanged(el: Element): void {
    if (!this.active || this.isOwnNode(el)) return;
    const block = nearestBlockAncestor(el);
    this.addNewUnits(block === this.doc.body ? el : block);
  }

  private addNewUnits(scanRoot: Element): boolean {
    let added = false;
    const { units } = extractUnits(scanRoot, { idStart: this.nextId });
    for (const unit of units) {
      if (this.byEl.has(unit.el)) continue;
      this.units.set(unit.id, unit);
      this.byEl.set(unit.el, unit);
      this.order.set(unit.id, this.order.size);
      this.io?.observe(unit.el);
      added = true;
    }
    this.nextId += units.length;
    return added;
  }

  private findOwner(el: Element | null): Unit | undefined {
    if (!el) return undefined;
    for (const unit of this.units.values()) {
      if (unit.el === el || unit.el.contains(el)) return unit;
    }
    return undefined;
  }

  private refreshUnit(owner: Unit): void {
    const { units } = extractUnits(owner.el, { idStart: 1, ignoreMarks: true });
    const fresh = units[0];
    if (!fresh || fresh.segments.join('\n') === owner.segments.join('\n')) return;
    fresh.id = owner.id;
    this.units.set(owner.id, fresh);
    if (fresh.el !== owner.el) {
      this.byEl.delete(owner.el);
      this.byEl.set(fresh.el, fresh);
    }
    if (!this.queued.has(owner.id)) return;
    this.injector.setPending(owner.id);
    void this.translateUnits([fresh]);
  }

  private onTextChanged(node: Text): void {
    if (!this.active) return;
    const owner = this.findOwner(node.parentElement);
    if (owner) this.refreshUnit(owner);
  }

  private pageContext(text: string): string {
    return `${text}\n\n页面标题：${this.doc.title}\n网址：${location.href}`;
  }

  private modelLabel(feature: FeatureKey): string {
    const f: FeatureModel = this.settings.features[feature];
    const effort = f.reasoningEffort === 'off' ? '关闭' : f.reasoningEffort;
    const web = feature === 'translate' ? '' : f.web ? ' · 联网核对开' : ' · 联网核对关';
    return `${f.model} · 思考 ${effort}${web}`;
  }

  private openAsk(context: string, preset?: string): void {
    if (!this.drawer) return;
    this.askContext = context;
    const f = this.settings.features.ask;
    this.drawer.open({
      quote: context,
      modelLabel: this.modelLabel('ask'),
      web: f.web,
      ghost: preset ?? '解释这段内容的含义，并说明它对我方采购选型意味着什么',
    });
  }

  private async sendAsk(question: string): Promise<void> {
    if (!this.drawer) return;
    const drawer = this.drawer;
    drawer.appendQuestion(question);
    drawer.setBusy(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'ask',
        request: { feature: 'ask', context: this.askContext, question, history: drawer.history().slice(0, -1) },
      })) as AskResponse | undefined;
      if (!res || !res.ok) {
        drawer.appendError(res?.error ?? '扩展后台无响应');
      } else {
        drawer.appendAnswer(res.answer, res.sources, res.webUsed);
        drawer.setGhost('它的生效时间和适用范围是什么？');
      }
    } catch {
      drawer.appendError('扩展后台无响应，请刷新页面');
    } finally {
      drawer.setBusy(false);
    }
  }

  private openDeep(block: Element | null): void {
    if (!block) return;
    const unit = [...this.units.values()].find((u) => u.el === block || u.el.contains(block));
    const text = unit ? unit.segments.join('\n') : (block.textContent ?? '').trim();
    if (!text) return;
    const anchor = unit ? this.doc.querySelector('.bt-trans[data-bt-for="' + unit.id + '"]') ?? block : block;
    const existing = anchor.nextElementSibling;
    if (existing && existing.classList.contains('bt-deep-card')) existing.remove();
    const context = this.pageContext(text);
    const loading = renderDeepLoading(this.doc);
    anchor.after(loading);
    const done = (res: AskResponse | undefined) => {
      loading.remove();
      if (!res || !res.ok || !res.deep) {
        anchor.after(renderDeepError(this.doc, res?.error ?? '深读失败', () => this.openDeep(block)));
        return;
      }
      anchor.after(renderDeepCard(this.doc, res.deep, res.sources, res.webUsed, (q) => this.openAsk(context, q)));
    };
    void chrome.runtime
      .sendMessage({ type: 'ask', request: { feature: 'deep', context, question: '请解读这段原文' } })
      .then((res: unknown) => done(res as AskResponse | undefined))
      .catch(() => done(undefined));
  }

  private onClick(e: Event): void {
    const target = e.target as Element | null;
    const chip = target?.closest?.('.bt-deep-chip') as HTMLElement | null;
    if (chip) {
      const unit = chip.dataset.btDeep ? this.units.get(chip.dataset.btDeep) : undefined;
      this.openDeep(unit ? unit.el : chip.closest('.bt-trans'));
      return;
    }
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
    return Boolean(el.closest('.bt-trans, #bt-widget-host, #bt-drawer-host, #bt-select-host'));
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
    if (this.active) {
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
