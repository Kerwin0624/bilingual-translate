import { DEFAULT_FEATURES } from '../shared/constants.ts';
import type { AskResponse, DeepCard, DisplayMode, FeatureKey, FeatureModel, PublicSettings, ReasoningEffort, SearchSource, SuggestResponse, TranslateItem, TranslateResponse, WidgetPos } from '../shared/types.ts';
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
  widgetPosition: 'right-middle',
  concurrency: 8,
  hasApiKey: false,
  activeProfile: null,
  features: DEFAULT_FEATURES,
  hasTavilyKey: false,
  widgetCustom: null,
};

const WAVE_SIZE = 40;

type DeepResult =
  | { ok: true; deep: DeepCard; sources: SearchSource[]; webUsed: boolean; model?: string; effort?: ReasoningEffort }
  | { ok: false; error: string };

interface DeepState {
  wrap: HTMLElement;
  text: string;
  open: boolean;
  seen: boolean;
  result: DeepResult | null;
}

class PageTranslator {
  private settings: PublicSettings = DEFAULT_PUBLIC;
  private status: PageStatus = 'idle';
  private message = '';
  private active = false;
  private epoch = 0;
  private injector: Injector;
  private widget: Widget | null = null;
  private domObserver: DomObserver | null = null;
  private units = new Map<string, Unit>();
  private byEl = new Map<Element, Unit>();
  private order = new Map<string, number>();
  private queued = new Set<string>();
  private doneIds = new Set<string>();
  private queue: Unit[] = [];
  private pumpToken = 0;
  private nextId = 1;
  private url = location.href;
  private popover: SelectionPopover | null = null;
  private drawer: Drawer | null = null;
  private deep = new WeakMap<Element, DeepState>();
  private doc: Document;
  private streamPort: chrome.runtime.Port | null = null;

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
      onPositionChange: (pos) => void this.setWidgetPos(pos),
    });
    this.injector.applyDisplayMode(this.settings.displayMode);
    this.popover = new SelectionPopover(this.doc, {
      onAsk: (text, block, inTranslation) => void this.askFromSelection(text, block, inTranslation),
      onDeep: (block) => this.toggleDeep(block),
    });
    this.drawer = new Drawer(this.doc, {
      onSend: (question) => void this.sendAsk(question),
      onStop: () => this.stopAsk(),
      onWebChange: (on) => void this.send({ type: 'set-feature-web', feature: 'ask', on }),
      onOpenSettings: () => void this.send({ type: 'open-options' }),
      onOpenChange: (open) => this.widget?.update({ hidden: open }),
      onSuggest: (context) => void this.requestSuggest(context),
    });
    this.syncWidget();

    chrome.runtime.onMessage.addListener((msg: { type?: string }) => {
      if (msg?.type === 'toggle') void this.toggle();
      else if (msg?.type === 'settings-changed') void this.reloadSettings();
      return undefined;
    });
    // 设置页保存后不会主动通知内容脚本：直接监听存储变化，标签与开关才能跟随真实设置
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) void this.reloadSettings();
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
    } else {
      this.enqueue(units);
      void this.pump();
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

  async setWidgetPos(pos: WidgetPos): Promise<void> {
    this.settings.widgetCustom = pos;
    await this.send({ type: 'set-widget-pos', pos });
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
    this.pumpToken++;
    this.domObserver?.disconnect();
    this.domObserver = null;
    this.injector.removeAll();
    this.units.clear();
    this.byEl.clear();
    this.order.clear();
    this.queued.clear();
    this.doneIds.clear();
    this.queue = [];
    for (const el of Array.from(this.doc.querySelectorAll('.bt-deep-wrap'))) el.remove();
    this.deep = new WeakMap();
    this.active = false;
    this.message = '';
  }

  private async reloadSettings(): Promise<void> {
    this.settings = await this.readSettings();
    this.injector.applyDisplayMode(this.settings.displayMode);
    this.syncWidget();
    this.syncDrawerHeader();
  }

  /** 抽屉开着时，把顶部标签与联网开关刷新成真实设置。 */
  private syncDrawerHeader(): void {
    if (!this.drawer?.isOpen()) return;
    this.drawer.setModelLabel(this.modelLabel('ask'));
    this.drawer.setWeb(this.settings.features.ask.web);
  }

  private startObservers(): void {
    if (this.domObserver) return;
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

  private enqueue(units: Unit[]): void {
    for (const unit of units) {
      if (this.queued.has(unit.id)) continue;
      this.queued.add(unit.id);
      this.queue.push(unit);
    }
  }

  /** 单元是否落在当前视口里（第一波优先翻这些）。 */
  private inViewport(unit: Unit): boolean {
    const win = this.doc.defaultView;
    if (!win) return false;
    const rect = unit.el.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < win.innerHeight;
  }

  private takeWave(viewportOnly: boolean): Unit[] {
    const wave: Unit[] = [];
    const rest: Unit[] = [];
    for (const unit of this.queue) {
      if (wave.length < WAVE_SIZE && (!viewportOnly || this.inViewport(unit))) wave.push(unit);
      else rest.push(unit);
    }
    this.queue = rest;
    return wave;
  }

  /**
   * 先翻当前视口，再按文档顺序在后台把剩下的翻完：
   * 用户滚到下面时看到的已经是译文，而不是才开始请求。
   */
  private async pump(): Promise<void> {
    const token = ++this.pumpToken;
    const epoch = this.epoch;
    let viewportOnly = true;
    while (this.active && token === this.pumpToken && epoch === this.epoch) {
      this.pruneDetached();
      let units = this.takeWave(viewportOnly);
      let skeleton = viewportOnly;
      viewportOnly = false;
      if (!units.length) {
        units = this.takeWave(false);
        skeleton = false;
      }
      if (!units.length) break;
      // 第一波先放骨架，用户马上看到反馈；后台波次等结果回来再插入，避免把正在读的内容顶走
      if (skeleton) for (const unit of units) this.injector.addPlaceholder(unit);
      this.syncWidget();
      await this.translateUnits(units, epoch);
    }
    if (token !== this.pumpToken || epoch !== this.epoch) return;
    if (this.active && !this.queue.length && this.doneIds.size === this.units.size) this.status = 'done';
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
    this.queue = this.queue.filter((u) => u.el.isConnected);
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
      this.injector.addPlaceholder(unit);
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
    const fresh: Unit[] = [];
    const { units } = extractUnits(scanRoot, { idStart: this.nextId });
    for (const unit of units) {
      if (this.byEl.has(unit.el)) continue;
      this.units.set(unit.id, unit);
      this.byEl.set(unit.el, unit);
      this.order.set(unit.id, this.order.size);
      fresh.push(unit);
    }
    this.nextId += units.length;
    if (!fresh.length) return false;
    this.enqueue(fresh);
    void this.pump();
    return true;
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

  private formatLabel(model: string, effort: ReasoningEffort, web: boolean, feature: FeatureKey): string {
    const e = effort === 'off' ? '关闭' : effort;
    const w = feature === 'translate' ? '' : web ? ' · 联网核对开' : ' · 联网核对关';
    return `${model} · 思考 ${e}${w}`;
  }

  private modelLabel(feature: FeatureKey): string {
    const f: FeatureModel = this.settings.features[feature];
    return this.formatLabel(f.model, f.reasoningEffort, f.web, feature);
  }

  private async openAsk(context: string, preset?: string): Promise<void> {
    if (!this.drawer) return;
    // 标签与开关必须反映真实设置：打开前先现读一次，不能用页面加载时的缓存
    await this.reloadSettings();
    const f = this.settings.features.ask;
    this.drawer.open({
      context,
      quote: context,
      modelLabel: this.modelLabel('ask'),
      web: f.web,
      pageTitle: this.doc.title || location.hostname,
      preset,
    });
  }

  /** 让模型按这次选中的内容现场生成几条可追问的问题，作为输入框预填。 */
  private async requestSuggest(context: string): Promise<void> {
    try {
      const res = (await chrome.runtime.sendMessage({ type: 'suggest', request: { context } })) as SuggestResponse | undefined;
      this.drawer?.setSuggestions(res?.ok ? res.questions : []);
    } catch {
      this.drawer?.setSuggestions([]);
    }
  }

  private async sendAsk(question: string): Promise<void> {
    const drawer = this.drawer;
    if (!drawer) return;
    const context = drawer.currentContext();
    // 历史要在插入本轮问题与空回答之前取，此时 turns 里就是之前的问答；不能再 slice 掉最后一条
    const history = drawer.history();
    const sessionId = drawer.appendQuestion(question);
    drawer.beginAnswer(sessionId);
    this.streamPort?.disconnect();
    const port = chrome.runtime.connect({ name: 'ask-stream' });
    this.streamPort = port;
    const close = (): void => {
      if (this.streamPort !== port) return;
      this.streamPort = null;
      port.disconnect();
    };
    port.onMessage.addListener((raw) => {
      if (this.streamPort !== port) return;
      const msg = raw as
        | { type: 'phase'; phase: 'queries' | 'search' | 'thinking' | 'answer' }
        | { type: 'thinking'; delta: string }
        | { type: 'text'; delta: string }
        | { type: 'done'; answer: string; sources: SearchSource[]; webUsed: boolean; followups: string[]; model?: string; effort?: ReasoningEffort }
        | { type: 'error'; message: string }
        | { type: 'aborted' };
      if (msg.type === 'phase') drawer.setPhase(sessionId, msg.phase);
      else if (msg.type === 'thinking') drawer.appendThinking(sessionId, msg.delta);
      else if (msg.type === 'text') drawer.appendText(sessionId, msg.delta);
      else if (msg.type === 'done') {
        drawer.finishAnswer(sessionId, msg);
        // 标签以后台实际使用的模型与档位为准
        if (msg.model) {
          drawer.setModelLabel(this.formatLabel(msg.model, msg.effort ?? this.settings.features.ask.reasoningEffort, this.settings.features.ask.web, 'ask'));
        }
        close();
      } else if (msg.type === 'error') {
        drawer.appendError(sessionId, msg.message);
        close();
      } else if (msg.type === 'aborted') {
        drawer.stopAnswer(sessionId);
        close();
      }
    });
    port.onDisconnect.addListener(() => {
      if (this.streamPort !== port) return;
      this.streamPort = null;
      drawer.appendError(sessionId, '连接中断，可重试');
    });
    port.postMessage({ type: 'start', request: { feature: 'ask', context, question, history } });
  }

  private stopAsk(): void {
    this.streamPort?.postMessage({ type: 'abort' });
  }

  /** 译文块、译文里的选区、原文块都能定位到所属单元。 */
  private unitOf(block: Element | null): Unit | undefined {
    if (!block) return undefined;
    const uid = (block.closest?.('.bt-trans[data-bt-for]') as HTMLElement | null)?.dataset.btFor;
    if (uid) {
      const hit = this.units.get(uid);
      if (hit) return hit;
    }
    return [...this.units.values()].find((u) => u.el === block || u.el.contains(block));
  }

  private async askFromSelection(text: string, block: Element | null, inTranslation: boolean): Promise<void> {
    if (!inTranslation) {
      await this.openAsk(this.pageContext(text));
      return;
    }
    // 划的是译文：把对应原文一起带上，模型才答得准
    const unit = this.unitOf(block);
    const original = unit ? unit.segments.join('\n') : '';
    const head = original && original !== text ? `选中的译文：${text}\n对应原文：${original}` : `选中的译文：${text}`;
    await this.openAsk(`${head}\n\n页面标题：${this.doc.title}\n网址：${location.href}`);
  }

  /** 深读：打开 / 收起；结果留在内存里，再点开直接显示，不再请求。 */
  private toggleDeep(block: Element | null): void {
    if (!block) return;
    const unit = this.unitOf(block);
    const text = unit ? unit.segments.join('\n') : (block.textContent ?? '').trim();
    if (!text) return;
    const anchor = unit ? this.doc.querySelector('.bt-trans[data-bt-for="' + unit.id + '"]') ?? block : block;
    const chip = unit ? (this.doc.querySelector('.bt-deep-chip[data-bt-deep="' + unit.id + '"]') as HTMLElement | null) : null;
    let state = this.deep.get(anchor);
    if (state?.open) {
      state.open = false;
      state.wrap.classList.remove('open');
      if (chip) {
        chip.classList.remove('on');
        chip.textContent = '深读';
      }
      return;
    }
    if (!state) {
      const wrap = this.doc.createElement('div');
      wrap.className = 'bt-deep-wrap';
      const inner = this.doc.createElement('div');
      inner.className = 'bt-deep-inner';
      wrap.appendChild(inner);
      state = { wrap, text, open: false, seen: false, result: null };
      this.deep.set(anchor, state);
    }
    if (state.wrap.previousElementSibling !== anchor) anchor.after(state.wrap);
    const cached = state.seen && state.result !== null;
    state.open = true;
    state.seen = true;
    state.wrap.classList.add('open');
    if (chip) {
      chip.classList.add('on');
      chip.textContent = '收起';
    }
    if (state.result) this.renderDeepResult(state, anchor, cached);
    else this.loadDeep(state, anchor);
  }

  private loadDeep(state: DeepState, anchor: Element): void {
    const inner = state.wrap.firstElementChild as HTMLElement;
    inner.textContent = '';
    inner.appendChild(renderDeepLoading(this.doc));
    const finish = (res: AskResponse | undefined) => {
      state.result =
        res && res.ok && res.deep
          ? { ok: true, deep: res.deep, sources: res.sources, webUsed: res.webUsed, model: res.model, effort: res.effort }
          : { ok: false, error: res?.error ?? '深读失败' };
      if (state.open) this.renderDeepResult(state, anchor, false);
    };
    void chrome.runtime
      .sendMessage({ type: 'ask', request: { feature: 'deep', context: this.pageContext(state.text), question: '请解读这段原文' } })
      .then((res: unknown) => finish(res as AskResponse | undefined))
      .catch(() => finish(undefined));
  }

  private renderDeepResult(state: DeepState, anchor: Element, cached: boolean): void {
    const inner = state.wrap.firstElementChild as HTMLElement;
    const result = state.result;
    inner.textContent = '';
    if (!result) return;
    if (!result.ok) {
      inner.appendChild(
        renderDeepError(
          this.doc,
          result.error,
          () => {
            state.result = null;
            this.loadDeep(state, anchor);
          },
          () => this.toggleDeep(anchor),
        ),
      );
      return;
    }
    const context = this.pageContext(state.text);
    const effort = result.effort ?? this.settings.features.deep.reasoningEffort;
    const label = result.model ? `${result.model} · 思考 ${effort === 'off' ? '关闭' : effort}` : '';
    inner.appendChild(
      renderDeepCard(this.doc, result.deep, result.sources, result.webUsed, (q) => void this.openAsk(context, q), () => this.toggleDeep(anchor), cached, label),
    );
  }

  private onClick(e: Event): void {
    const target = e.target as Element | null;
    const chip = target?.closest?.('.bt-deep-chip') as HTMLElement | null;
    if (chip) {
      this.toggleDeep(chip);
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
    return Boolean(el.closest('.bt-trans, .bt-deep-wrap, #bt-widget-host, #bt-drawer-host, #bt-select-host'));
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
      custom: this.settings.widgetCustom ?? null,
    });
  }
}

const globalRef = window as unknown as { __btTranslator?: PageTranslator };
if (!globalRef.__btTranslator) {
  globalRef.__btTranslator = new PageTranslator(document);
  void globalRef.__btTranslator.init();
}
