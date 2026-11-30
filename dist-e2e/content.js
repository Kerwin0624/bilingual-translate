"use strict";
(() => {
  // src/shared/constants.ts
  var LIMITS = {
    firstBatchItems: 3,
    firstBatchChars: 300,
    batchItems: 20,
    batchChars: 2e3,
    maxUnitsPerPage: 300,
    maxSegmentChars: 1e3,
    cacheMaxEntries: 5e3,
    requestTimeoutMs: 18e4,
    concurrency: 2,
    maxRetries: 3,
    backoffMs: [1e3, 2e3, 4e3]
  };

  // src/content/batcher.ts
  function planBatches(items) {
    const out = [];
    let cur = [];
    let chars = 0;
    let maxItems = LIMITS.firstBatchItems;
    let maxChars = LIMITS.firstBatchChars;
    const flush = () => {
      if (!cur.length) return;
      out.push(cur);
      cur = [];
      chars = 0;
      maxItems = LIMITS.batchItems;
      maxChars = LIMITS.batchChars;
    };
    for (const item of items) {
      if (cur.length && (cur.length >= maxItems || chars + item.text.length > maxChars)) flush();
      cur.push(item);
      chars += item.text.length;
    }
    flush();
    return out;
  }

  // src/shared/lang.ts
  var HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g;
  var KANA_RE = /[\u3040-\u30FF]/;
  var LETTER_RE = new RegExp("\\p{L}", "u");
  function looksChinese(text) {
    if (KANA_RE.test(text)) return false;
    const chars = text.replace(/\s+/g, "");
    if (!chars.length) return false;
    const han = chars.match(HAN_RE);
    return (han ? han.length : 0) / chars.length > 0.5;
  }
  function hasLetter(text) {
    return LETTER_RE.test(text);
  }

  // src/content/extract.ts
  var ELEMENT_NODE = 1;
  var TEXT_NODE = 3;
  var SHOW_ELEMENT = 1;
  var SHOW_TEXT = 4;
  var SKIP_TAGS = /* @__PURE__ */ new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "CODE",
    "PRE",
    "KBD",
    "SAMP",
    "VAR",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION",
    "SVG",
    "MATH",
    "CANVAS",
    "IFRAME",
    "AUDIO",
    "VIDEO"
  ]);
  var BLOCK_DISPLAYS = /* @__PURE__ */ new Set(["block", "list-item", "table-cell", "table-caption", "flow-root", "flex", "grid"]);
  var BLOCK_TAGS = /* @__PURE__ */ new Set([
    "P",
    "DIV",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "LI",
    "TD",
    "TH",
    "BLOCKQUOTE",
    "FIGCAPTION",
    "CAPTION",
    "DT",
    "DD",
    "SECTION",
    "ARTICLE",
    "MAIN",
    "HEADER",
    "FOOTER",
    "ASIDE",
    "UL",
    "OL",
    "TABLE",
    "TR",
    "ADDRESS",
    "DETAILS",
    "SUMMARY",
    "FIELDSET",
    "FORM",
    "HR"
  ]);
  var OWN_CLASSES = ["bt-trans", "bt-wrap", "bt-orig"];
  function displayOf(el, ctx) {
    const hit = ctx.display.get(el);
    if (hit !== void 0) return hit;
    const computed = ctx.win.getComputedStyle(el).display;
    const value = computed ? computed : BLOCK_TAGS.has(el.tagName) ? "block" : "inline";
    ctx.display.set(el, value);
    return value;
  }
  function isBlockLike(el, ctx) {
    return BLOCK_DISPLAYS.has(displayOf(el, ctx));
  }
  function isHidden(el, ctx) {
    const hit = ctx.hidden.get(el);
    if (hit !== void 0) return hit;
    let cur = el;
    let hidden = false;
    while (cur && cur !== ctx.rootEl.parentElement) {
      const cs = ctx.win.getComputedStyle(cur);
      if (cs.display === "none" || cs.visibility === "hidden" || cur.hidden) {
        hidden = true;
        break;
      }
      cur = cur.parentElement;
    }
    ctx.hidden.set(el, hidden);
    return hidden;
  }
  function hasBlockDescendant(el, ctx) {
    const hit = ctx.hasBlock.get(el);
    if (hit !== void 0) return hit;
    let found = false;
    for (const child of Array.from(el.querySelectorAll("*"))) {
      if (SKIP_TAGS.has(child.tagName)) continue;
      if (isBlockLike(child, ctx)) {
        found = true;
        break;
      }
    }
    ctx.hasBlock.set(el, found);
    return found;
  }
  function shouldSkipText(node, ctx, host = null) {
    let el = node.parentElement;
    if (!el) return true;
    while (el && el !== ctx.rootEl.parentElement) {
      const cur = el;
      if (SKIP_TAGS.has(cur.tagName)) return true;
      if (cur.hasAttribute("contenteditable") && cur.getAttribute("contenteditable") !== "false") return true;
      if (cur.getAttribute("translate") === "no") return true;
      if (cur.getAttribute("aria-hidden") === "true") return true;
      if (cur !== host && ctx.ownClasses.some((c) => cur.classList.contains(c))) return true;
      el = cur.parentElement;
    }
    if (!node.data.trim()) return true;
    const parent = node.parentElement;
    return parent ? isHidden(parent, ctx) : true;
  }
  function findHost(node, ctx) {
    let el = node.parentElement;
    while (el && el !== ctx.rootEl.parentElement) {
      if (isBlockLike(el, ctx)) {
        if (hasBlockDescendant(el, ctx)) {
          const wrap = ctx.doc.createElement("span");
          wrap.className = "bt-wrap";
          node.parentNode?.insertBefore(wrap, node);
          wrap.appendChild(node);
          return wrap;
        }
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }
  function normalize(text) {
    return text.replace(/\s+/g, " ").trim();
  }
  function splitLongSegment(text, maxChars) {
    if (text.length <= maxChars) return [text];
    const sentences = text.split(/(?<=[.!?。！？])\s+/);
    const out = [];
    let cur = "";
    for (const s of sentences) {
      const candidate = cur ? `${cur} ${s}` : s;
      if (cur && candidate.length > maxChars) {
        out.push(cur);
        cur = s;
      } else {
        cur = candidate;
      }
      while (cur.length > maxChars) {
        out.push(cur.slice(0, maxChars));
        cur = cur.slice(maxChars);
      }
    }
    if (cur) out.push(cur);
    return out;
  }
  function collectSegments(host, ctx) {
    const walker = ctx.doc.createTreeWalker(host, SHOW_ELEMENT | SHOW_TEXT);
    const segs = [];
    let buf = "";
    const flush = () => {
      const t = normalize(buf);
      if (t && /[\p{L}\p{N}]/u.test(t)) segs.push(t);
      buf = "";
    };
    let node = walker.nextNode();
    while (node) {
      if (node.nodeType === ELEMENT_NODE && node.tagName === "BR") flush();
      else if (node.nodeType === TEXT_NODE && !shouldSkipText(node, ctx, host)) buf += node.data;
      node = walker.nextNode();
    }
    flush();
    return segs.flatMap((s) => splitLongSegment(s, ctx.maxSeg));
  }
  function kindOf(el) {
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) return "heading";
    if (tag === "LI") return "list-item";
    if (tag === "BLOCKQUOTE") return "quote";
    if (tag === "TD" || tag === "TH") return "cell";
    if (tag === "FIGCAPTION" || tag === "CAPTION") return "caption";
    if (tag === "P") return "paragraph";
    if (el.classList.contains("bt-wrap")) {
      return el.parentElement?.tagName === "LI" ? "list-item" : "paragraph";
    }
    return "other";
  }
  function extractUnits(root, opts = {}) {
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    if (!win) return { units: [], truncated: false };
    const ctx = {
      rootEl: root,
      doc,
      win,
      display: /* @__PURE__ */ new WeakMap(),
      hidden: /* @__PURE__ */ new WeakMap(),
      hasBlock: /* @__PURE__ */ new WeakMap(),
      maxSeg: opts.maxSegmentChars ?? LIMITS.maxSegmentChars,
      ownClasses: opts.ignoreMarks ? ["bt-trans"] : OWN_CLASSES
    };
    const maxUnits = opts.maxUnits ?? LIMITS.maxUnitsPerPage;
    const idStart = opts.idStart ?? 1;
    const walker = doc.createTreeWalker(root, SHOW_TEXT);
    const texts = [];
    let n = walker.nextNode();
    while (n) {
      const text = n.data;
      if (!shouldSkipText(n, ctx) && hasLetter(text) && !looksChinese(text)) texts.push(n);
      n = walker.nextNode();
    }
    const seen = /* @__PURE__ */ new WeakSet();
    const units = [];
    let truncated = false;
    for (const node of texts) {
      if (!node.parentElement) continue;
      const host = findHost(node, ctx);
      if (!host || seen.has(host)) continue;
      seen.add(host);
      const segments = collectSegments(host, ctx);
      if (!segments.length) continue;
      if (units.length >= maxUnits) {
        truncated = true;
        break;
      }
      const fontSize = parseFloat(win.getComputedStyle(host).fontSize) || 16;
      units.push({ id: `u${idStart + units.length}`, el: host, kind: kindOf(host), segments, fontSize });
    }
    return { units, truncated };
  }
  function prioritizeUnits(units, viewHeight) {
    const inView = [];
    const rest = [];
    for (const u of units) {
      const rect = u.el.getBoundingClientRect();
      (rect.top < viewHeight && rect.bottom > 0 ? inView : rest).push(u);
    }
    return [...inView, ...rest];
  }

  // src/content/inject.ts
  var SIZE_FACTOR = {
    heading: 1,
    paragraph: 0.95,
    "list-item": 0.95,
    quote: 0.92,
    cell: 0.95,
    caption: 0.9,
    other: 0.95
  };
  var Injector = class {
    records = /* @__PURE__ */ new Map();
    marked = /* @__PURE__ */ new Map();
    doc;
    constructor(doc) {
      this.doc = doc;
    }
    addPlaceholder(unit) {
      if (this.records.has(unit.id)) return;
      const block = this.doc.createElement("div");
      block.className = "bt-trans";
      block.lang = "zh-CN";
      block.dataset.btFor = unit.id;
      block.dataset.btKind = unit.kind;
      block.style.setProperty("--bt-size", `${unit.fontSize * SIZE_FACTOR[unit.kind]}px`);
      this.showSkeleton(block);
      const host = unit.el;
      if (this.useChildMode(host)) {
        const wrap = this.doc.createElement("span");
        wrap.className = "bt-orig";
        wrap.setAttribute("data-bt-wrap", "1");
        while (host.firstChild) wrap.appendChild(host.firstChild);
        host.appendChild(wrap);
        host.appendChild(block);
      } else {
        this.marked.set(host, host.hasAttribute("class"));
        host.classList.add("bt-orig");
        host.insertAdjacentElement("afterend", block);
      }
      this.records.set(unit.id, { block, unit });
    }
    setTranslation(unitId, text) {
      const rec = this.records.get(unitId);
      if (!rec) return;
      rec.block.dataset.btState = "done";
      rec.block.textContent = text;
    }
    setError(unitId, message) {
      const rec = this.records.get(unitId);
      if (!rec) return;
      rec.block.dataset.btState = "error";
      rec.block.textContent = message;
    }
    setPending(unitId) {
      const rec = this.records.get(unitId);
      if (!rec) return;
      this.showSkeleton(rec.block);
    }
    applyDisplayMode(mode) {
      this.doc.documentElement.classList.toggle("bt-translation-only", mode === "translation-only");
    }
    removeAll() {
      for (const { block } of this.records.values()) block.remove();
      this.records.clear();
      const root = this.doc.body;
      for (const sel of ["[data-bt-wrap]", ".bt-wrap"]) {
        for (const el of Array.from(root.querySelectorAll(sel))) {
          const parent = el.parentNode;
          if (!parent) continue;
          while (el.firstChild) parent.insertBefore(el.firstChild, el);
          el.remove();
        }
      }
      for (const [el, hadClass] of this.marked) {
        el.classList.remove("bt-orig");
        if (!hadClass) el.removeAttribute("class");
      }
      this.marked.clear();
      this.doc.documentElement.classList.remove("bt-translation-only");
    }
    showSkeleton(block) {
      block.dataset.btState = "pending";
      block.textContent = "";
      const skel = this.doc.createElement("span");
      skel.className = "bt-skel";
      skel.appendChild(this.doc.createElement("i"));
      skel.appendChild(this.doc.createElement("i"));
      block.appendChild(skel);
    }
    useChildMode(host) {
      const tag = host.tagName;
      if (tag !== "LI" && tag !== "TD" && tag !== "TH") return false;
      const display = this.doc.defaultView?.getComputedStyle(host).display ?? "";
      return display === "" || display === "list-item" || display === "table-cell" || display === "block" || display === "flow-root";
    }
  };

  // src/content/observer.ts
  var TEXT_NODE2 = 3;
  function createDomObserver(root, handlers, isOwnNode, debounceMs = 400) {
    let timer = null;
    const added = [];
    const changed = [];
    const flush = () => {
      timer = null;
      const nodes = added.splice(0);
      const texts = changed.splice(0);
      if (nodes.length) handlers.onAdded(nodes);
      for (const node of texts) handlers.onTextChanged(node);
    };
    const win = root.ownerDocument.defaultView;
    if (!win) throw new Error("no window");
    const observer = new win.MutationObserver((records) => {
      for (const record of records) {
        if (isOwnNode(record.target)) continue;
        if (record.type === "childList") {
          for (const node of Array.from(record.addedNodes)) if (!isOwnNode(node)) added.push(node);
        } else if (record.type === "characterData" && record.target.nodeType === TEXT_NODE2) {
          changed.push(record.target);
        }
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return {
      disconnect() {
        if (timer) clearTimeout(timer);
        observer.disconnect();
      }
    };
  }

  // src/content/widget.ts
  var SVG_NS = "http://www.w3.org/2000/svg";
  var RING_R = 21;
  var RING_C = 2 * Math.PI * RING_R;
  var CSS = `
:host { all: initial; }
.w {
  position: fixed; z-index: 2147483647; right: 20px; bottom: 24px;
  display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  color: #f2f4f7; pointer-events: none;
}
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
  var Widget = class {
    host;
    state = {
      status: "idle",
      done: 0,
      total: 0,
      mode: "bilingual",
      alwaysTranslate: false,
      position: "bottom-right",
      message: ""
    };
    wrap;
    ball;
    glyph;
    count;
    prog;
    primary;
    segButtons = [];
    always;
    msg;
    doc;
    cb;
    constructor(doc, cb) {
      this.doc = doc;
      this.cb = cb;
      this.host = doc.createElement("div");
      this.host.id = "bt-widget-host";
      const root = this.host.attachShadow({ mode: "open" });
      const style = doc.createElement("style");
      style.textContent = CSS;
      root.appendChild(style);
      this.wrap = doc.createElement("div");
      this.wrap.className = "w";
      const card = doc.createElement("div");
      card.className = "card";
      this.primary = doc.createElement("button");
      this.primary.className = "btn primary";
      this.primary.type = "button";
      this.primary.addEventListener("click", () => this.cb.onToggle());
      const seg = doc.createElement("div");
      seg.className = "seg";
      for (const [mode, label] of [["bilingual", "\u53CC\u8BED"], ["translation-only", "\u4EC5\u8BD1\u6587"]]) {
        const b = doc.createElement("button");
        b.type = "button";
        b.dataset.mode = mode;
        b.textContent = label;
        b.addEventListener("click", () => this.cb.onModeChange(mode));
        seg.appendChild(b);
        this.segButtons.push(b);
      }
      const check = doc.createElement("label");
      check.className = "check";
      this.always = doc.createElement("input");
      this.always.type = "checkbox";
      this.always.addEventListener("change", () => this.cb.onAlwaysTranslateChange(this.always.checked));
      const checkText = doc.createElement("span");
      checkText.textContent = "\u603B\u662F\u7FFB\u8BD1\u6B64\u7F51\u7AD9";
      check.append(this.always, checkText);
      const link = doc.createElement("button");
      link.className = "link";
      link.type = "button";
      link.textContent = "\u8BBE\u7F6E\u2026";
      link.addEventListener("click", () => this.cb.onOpenSettings());
      this.msg = doc.createElement("span");
      this.msg.className = "msg";
      card.append(this.primary, seg, check, link, this.msg);
      this.ball = doc.createElement("button");
      this.ball.className = "ball";
      this.ball.type = "button";
      this.ball.addEventListener("click", () => this.cb.onToggle());
      const ring = doc.createElementNS(SVG_NS, "svg");
      ring.setAttribute("class", "ring");
      ring.setAttribute("viewBox", "0 0 48 48");
      const track = doc.createElementNS(SVG_NS, "circle");
      track.setAttribute("class", "track");
      track.setAttribute("cx", "24");
      track.setAttribute("cy", "24");
      track.setAttribute("r", String(RING_R));
      this.prog = doc.createElementNS(SVG_NS, "circle");
      this.prog.setAttribute("class", "prog");
      this.prog.setAttribute("cx", "24");
      this.prog.setAttribute("cy", "24");
      this.prog.setAttribute("r", String(RING_R));
      ring.append(track, this.prog);
      this.glyph = doc.createElement("span");
      this.glyph.className = "glyph";
      this.count = doc.createElement("span");
      this.count.className = "count";
      const dot = doc.createElement("span");
      dot.className = "dot";
      this.ball.append(ring, this.glyph, this.count, dot);
      this.wrap.append(card, this.ball);
      root.appendChild(this.wrap);
      doc.documentElement.appendChild(this.host);
      this.render();
    }
    update(patch) {
      this.state = { ...this.state, ...patch };
      this.render();
    }
    destroy() {
      this.host.remove();
    }
    render() {
      const s = this.state;
      const translated = s.status === "translating" || s.status === "done";
      this.wrap.dataset.status = s.status;
      this.wrap.dataset.pos = s.position;
      this.primary.textContent = translated ? "\u663E\u793A\u539F\u6587" : "\u7FFB\u8BD1\u672C\u9875";
      this.ball.setAttribute("aria-label", translated ? "\u663E\u793A\u539F\u6587" : "\u7FFB\u8BD1\u672C\u9875");
      this.glyph.textContent = s.status === "done" ? "\u2713" : "\u8BD1";
      this.count.textContent = `${s.done}/${s.total}`;
      const progress = s.total > 0 ? Math.min(1, s.done / s.total) : 0;
      this.prog.style.strokeDasharray = String(RING_C);
      this.prog.style.strokeDashoffset = String(RING_C * (1 - progress));
      for (const b of this.segButtons) b.classList.toggle("on", b.dataset.mode === s.mode);
      this.always.checked = s.alwaysTranslate;
      this.msg.textContent = s.message;
    }
  };

  // src/content/index.ts
  var DEFAULT_PUBLIC = {
    model: "",
    reasoningEffort: "max",
    displayMode: "bilingual",
    alwaysTranslateHosts: [],
    disabledHosts: [],
    widgetPosition: "bottom-right",
    hasApiKey: false
  };
  var PageTranslator = class {
    settings = DEFAULT_PUBLIC;
    status = "idle";
    message = "";
    injector;
    widget = null;
    observer = null;
    units = /* @__PURE__ */ new Map();
    doneIds = /* @__PURE__ */ new Set();
    nextId = 1;
    url = location.href;
    doc;
    constructor(doc) {
      this.doc = doc;
      this.injector = new Injector(doc);
    }
    async init() {
      this.settings = await this.readSettings();
      const host = location.hostname;
      if (this.settings.disabledHosts.includes(host)) return;
      this.widget = new Widget(this.doc, {
        onToggle: () => void this.toggle(),
        onModeChange: (mode) => void this.setMode(mode),
        onAlwaysTranslateChange: (on) => void this.setAlwaysTranslate(on),
        onOpenSettings: () => void this.send({ type: "open-options" })
      });
      this.injector.applyDisplayMode(this.settings.displayMode);
      this.syncWidget();
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg?.type === "toggle") void this.toggle();
        return void 0;
      });
      this.doc.addEventListener("click", (e) => this.onClick(e), true);
      this.watchNavigation();
      if (this.settings.alwaysTranslateHosts.includes(host)) void this.start();
    }
    async start() {
      if (this.status === "translating") return;
      const { units, truncated } = extractUnits(this.doc.body);
      if (!units.length) {
        this.status = "error";
        this.message = "\u6B64\u9875\u9762\u6CA1\u6709\u53EF\u7FFB\u8BD1\u7684\u5916\u6587\u5185\u5BB9";
        this.syncWidget();
        return;
      }
      this.units = new Map(units.map((u) => [u.id, u]));
      this.doneIds.clear();
      this.nextId = units.length + 1;
      this.status = "translating";
      this.message = truncated ? `\u672C\u9875\u5185\u5BB9\u8FC7\u591A\uFF0C\u4EC5\u7FFB\u8BD1\u524D ${units.length} \u6BB5` : "";
      for (const unit of units) this.injector.addPlaceholder(unit);
      this.syncWidget();
      this.startObserver();
      await this.translateUnits(prioritizeUnits(units, window.innerHeight));
      if (this.status === "translating") this.status = "done";
      this.syncWidget();
    }
    stop() {
      this.observer?.disconnect();
      this.observer = null;
      this.injector.removeAll();
      this.units.clear();
      this.doneIds.clear();
      this.status = "idle";
      this.message = "";
      this.syncWidget();
    }
    async toggle() {
      if (this.status === "translating" || this.status === "done") this.stop();
      else await this.start();
    }
    async setMode(mode) {
      this.settings.displayMode = mode;
      this.injector.applyDisplayMode(mode);
      this.syncWidget();
      await this.send({ type: "set-display-mode", mode });
    }
    async setAlwaysTranslate(on) {
      const host = location.hostname;
      const set = new Set(this.settings.alwaysTranslateHosts);
      if (on) set.add(host);
      else set.delete(host);
      this.settings.alwaysTranslateHosts = [...set];
      this.syncWidget();
      await this.send({ type: "set-always-translate", host, on });
    }
    async translateUnits(units) {
      const items = [];
      for (const unit of units) unit.segments.forEach((text, i) => items.push({ id: `${unit.id}:${i}`, text }));
      const batches = planBatches(items);
      const collected = /* @__PURE__ */ new Map();
      const errors = /* @__PURE__ */ new Map();
      const fatals = [];
      await Promise.all(
        batches.map(async (batch) => {
          const res = await this.request(batch);
          if (!res.ok) {
            fatals.push(res.error.message);
            return;
          }
          for (const r of res.results) {
            const [uid, idx] = r.id.split(":");
            const arr = collected.get(uid) ?? [];
            arr[Number(idx)] = r.text;
            collected.set(uid, arr);
          }
          for (const f of res.failed) {
            const uid = f.id.split(":")[0];
            if (!errors.has(uid)) errors.set(uid, f.error.message);
          }
        })
      );
      for (const unit of units) {
        const parts = collected.get(unit.id);
        if (fatals.length) {
          this.injector.setError(unit.id, `${fatals[0]} \xB7 \u70B9\u51FB\u91CD\u8BD5`);
        } else if (errors.has(unit.id) || !parts || parts.some((p) => p === void 0)) {
          this.injector.setError(unit.id, `${errors.get(unit.id) ?? "\u7FFB\u8BD1\u5931\u8D25"} \xB7 \u70B9\u51FB\u91CD\u8BD5`);
        } else {
          this.injector.setTranslation(unit.id, parts.join("\n"));
          this.doneIds.add(unit.id);
        }
      }
      if (fatals.length) {
        this.status = "error";
        this.message = fatals[0];
      }
      this.syncWidget();
    }
    async request(items) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await chrome.runtime.sendMessage({ type: "translate", items });
          if (res) return res;
        } catch {
        }
      }
      return { ok: false, error: { code: "network", message: "\u6269\u5C55\u540E\u53F0\u65E0\u54CD\u5E94\uFF0C\u8BF7\u5237\u65B0\u9875\u9762" } };
    }
    async readSettings() {
      try {
        const res = await chrome.runtime.sendMessage({ type: "get-public-settings" });
        if (res) return { ...DEFAULT_PUBLIC, ...res };
      } catch {
      }
      return DEFAULT_PUBLIC;
    }
    async send(msg) {
      try {
        await chrome.runtime.sendMessage(msg);
      } catch {
      }
    }
    startObserver() {
      if (this.observer) return;
      this.observer = createDomObserver(
        this.doc.body,
        { onAdded: (nodes) => this.onNodesAdded(nodes), onTextChanged: (node) => this.onTextChanged(node) },
        (node) => this.isOwnNode(node)
      );
    }
    onNodesAdded(nodes) {
      if (this.status !== "translating" && this.status !== "done") return;
      const fresh = [];
      for (const node of nodes) {
        const el = node.nodeType === 1 ? node : node.parentElement;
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
    onTextChanged(node) {
      if (this.status !== "translating" && this.status !== "done") return;
      const owner = [...this.units.values()].find((u) => u.el.contains(node));
      if (!owner) return;
      const { units } = extractUnits(owner.el, { idStart: 1, ignoreMarks: true });
      const fresh = units[0];
      if (!fresh || fresh.segments.join("\n") === owner.segments.join("\n")) return;
      fresh.id = owner.id;
      this.units.set(owner.id, fresh);
      this.injector.setPending(owner.id);
      void this.translateUnits([fresh]);
    }
    onClick(e) {
      const target = e.target;
      const block = target?.closest?.('.bt-trans[data-bt-state="error"]');
      if (!block) return;
      const uid = block.dataset.btFor;
      const unit = uid ? this.units.get(uid) : void 0;
      if (!unit) return;
      this.injector.setPending(unit.id);
      void this.translateUnits([unit]);
    }
    isOwnNode(node) {
      const el = node.nodeType === 1 ? node : node.parentElement;
      if (!el) return false;
      return Boolean(el.closest(".bt-trans, .bt-wrap, .bt-orig, #bt-widget-host"));
    }
    watchNavigation() {
      const nav = window.navigation;
      if (nav?.addEventListener) nav.addEventListener("navigate", () => this.onUrlChange());
      setInterval(() => this.onUrlChange(), 500);
    }
    onUrlChange() {
      const key = `${location.origin}${location.pathname}${location.search}`;
      if (key === this.url) return;
      this.url = key;
      if (this.status === "translating" || this.status === "done") {
        this.stop();
        void this.start();
      } else {
        this.syncWidget();
      }
    }
    syncWidget() {
      this.widget?.update({
        status: this.status,
        done: this.doneIds.size,
        total: this.units.size,
        mode: this.settings.displayMode,
        alwaysTranslate: this.settings.alwaysTranslateHosts.includes(location.hostname),
        position: this.settings.widgetPosition,
        message: this.message
      });
    }
  };
  var globalRef = window;
  if (!globalRef.__btTranslator) {
    globalRef.__btTranslator = new PageTranslator(document);
    void globalRef.__btTranslator.init();
  }
})();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL3NoYXJlZC9jb25zdGFudHMudHMiLCAiLi4vc3JjL2NvbnRlbnQvYmF0Y2hlci50cyIsICIuLi9zcmMvc2hhcmVkL2xhbmcudHMiLCAiLi4vc3JjL2NvbnRlbnQvZXh0cmFjdC50cyIsICIuLi9zcmMvY29udGVudC9pbmplY3QudHMiLCAiLi4vc3JjL2NvbnRlbnQvb2JzZXJ2ZXIudHMiLCAiLi4vc3JjL2NvbnRlbnQvd2lkZ2V0LnRzIiwgIi4uL3NyYy9jb250ZW50L2luZGV4LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgdHlwZSB7IFNldHRpbmdzIH0gZnJvbSAnLi90eXBlcy50cyc7XG5cbmV4cG9ydCBjb25zdCBUQVJHRVRfTEFORyA9ICd6aC1DTic7XG5cbmV4cG9ydCBjb25zdCBERUZBVUxUX1NFVFRJTkdTOiBTZXR0aW5ncyA9IHtcbiAgYXBpS2V5OiAnJyxcbiAgYmFzZVVybDogJ2h0dHBzOi8vYXBpLm1pbmltYXhpLmNvbS92MScsXG4gIG1vZGVsOiAnTWluaU1heC1NMy4xLUZsYXNoJyxcbiAgcmVhc29uaW5nRWZmb3J0OiAnbWF4JyxcbiAgZGlzcGxheU1vZGU6ICdiaWxpbmd1YWwnLFxuICBhbHdheXNUcmFuc2xhdGVIb3N0czogW10sXG4gIGRpc2FibGVkSG9zdHM6IFtdLFxuICB3aWRnZXRQb3NpdGlvbjogJ2JvdHRvbS1yaWdodCcsXG4gIGhhc0FwaUtleTogZmFsc2UsXG59O1xuXG5leHBvcnQgY29uc3QgTElNSVRTID0ge1xuICBmaXJzdEJhdGNoSXRlbXM6IDMsXG4gIGZpcnN0QmF0Y2hDaGFyczogMzAwLFxuICBiYXRjaEl0ZW1zOiAyMCxcbiAgYmF0Y2hDaGFyczogMjAwMCxcbiAgbWF4VW5pdHNQZXJQYWdlOiAzMDAsXG4gIG1heFNlZ21lbnRDaGFyczogMTAwMCxcbiAgY2FjaGVNYXhFbnRyaWVzOiA1MDAwLFxuICByZXF1ZXN0VGltZW91dE1zOiAxODBfMDAwLFxuICBjb25jdXJyZW5jeTogMixcbiAgbWF4UmV0cmllczogMyxcbiAgYmFja29mZk1zOiBbMTAwMCwgMjAwMCwgNDAwMF0sXG59IGFzIGNvbnN0O1xuXG5leHBvcnQgY29uc3QgU1lTVEVNX1BST01QVCA9IGBcdTRGNjBcdTY2MkZcdTRFMTNcdTRFMUFcdTc2ODRcdTRFMkRcdTY1ODdcdThCRDFcdTgwMDVcdTMwMDJcdTc1MjhcdTYyMzdcdTRGMUFcdTdFRDlcdTRGNjBcdTRFMDBcdTRFMkEgSlNPTiBcdTY1NzBcdTdFQzRcdUZGMENcdTY1NzBcdTdFQzRcdTZCQ0ZcdTRFMkFcdTUxNDNcdTdEMjBcdTY2MkZcdTRFMDBcdTZCQjVcdTVGODVcdTdGRkJcdThCRDFcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcblx1OEJGN1x1NjI4QVx1NkJDRlx1NEUyQVx1NTE0M1x1N0QyMFx1N0ZGQlx1OEJEMVx1NjIxMFx1N0I4MFx1NEY1M1x1NEUyRFx1NjU4N1x1RkYwOHpoLUNOXHVGRjA5XHUzMDAyXG5cdTg5QzRcdTUyMTlcdUZGMUFcbjEuIFx1NTNFQVx1OEY5M1x1NTFGQVx1NEUwMFx1NEUyQSBKU09OIFx1NjU3MFx1N0VDNFx1RkYwQ1x1NEUwRFx1ODk4MVx1OEY5M1x1NTFGQVx1NEVGQlx1NEY1NVx1ODlFM1x1OTFDQVx1MzAwMVx1NTI0RFx1NTQwRVx1N0YwMFx1NjIxNiBNYXJrZG93biBcdTRFRTNcdTc4MDFcdTU3NTdcdTMwMDJcbjIuIFx1OEY5M1x1NTFGQVx1NjU3MFx1N0VDNFx1NzY4NFx1NTE0M1x1N0QyMFx1NjU3MFx1OTFDRlx1NTQ4Q1x1OTg3QVx1NUU4Rlx1NUZDNVx1OTg3Qlx1NEUwRVx1OEY5M1x1NTE2NVx1NUI4Q1x1NTE2OFx1NEUwMFx1ODFGNFx1MzAwMlxuMy4gXHU0RkREXHU3NTU5XHU1MTZDXHU1M0Y4XHU1NDBEXHUzMDAxXHU0RUE3XHU1NEMxXHU1NDBEXHUzMDAxXHU1NzhCXHU1M0Y3XHUzMDAxXHU3RjI5XHU1MTk5XHU3Njg0XHU1MzlGXHU2NTg3XHVGRjA4XHU1OTgyIE5WSURJQVx1MzAwMUdQVVx1MzAwMVNMQVx1RkYwOVx1RkYxQlx1OTk5Nlx1NkIyMVx1NTFGQVx1NzNCMFx1NjVGNlx1NTNFRlx1NTE5OVx1NjIxMFx1MzAwQ1x1NTM5Rlx1NjU4N1x1RkYwOFx1NEUyRFx1NjU4N1x1RkYwOVx1MzAwRFx1RkYwQ1x1NTE3Nlx1NTQwRVx1NzUyOFx1NTM5Rlx1NjU4N1x1MzAwMlxuNC4gXHU2NTcwXHU1QjU3XHUzMDAxXHU2NUU1XHU2NzFGXHUzMDAxXHU5MUQxXHU5ODlEXHU2MzA5XHU0RTJEXHU2NTg3XHU0RTYwXHU2MEVGXHU0RTY2XHU1MTk5XHVGRjA4XHU1OTgyIDIwMjYgXHU1RTc0IDExIFx1NjcwOCAzMCBcdTY1RTVcdUZGMDlcdTMwMDJcbjUuIFx1NTM5Rlx1NjU4N1x1NURGMlx1NjYyRlx1NEUyRFx1NjU4N1x1NzY4NFx1NTE0M1x1N0QyMFx1NTM5Rlx1NjgzN1x1OEZENFx1NTZERVx1MzAwMmA7XG5cbmV4cG9ydCBjb25zdCBQUklDRVM6IFJlY29yZDxzdHJpbmcsIHsgaW5wdXQ6IG51bWJlcjsgb3V0cHV0OiBudW1iZXIgfT4gPSB7XG4gICdNaW5pTWF4LU0zLjEtRmxhc2gnOiB7IGlucHV0OiAxLjAsIG91dHB1dDogNC4wIH0sXG4gICdNaW5pTWF4LU0zJzogeyBpbnB1dDogMi4xLCBvdXRwdXQ6IDguNCB9LFxufTtcbiIsICJpbXBvcnQgeyBMSU1JVFMgfSBmcm9tICcuLi9zaGFyZWQvY29uc3RhbnRzLnRzJztcblxuZXhwb3J0IGZ1bmN0aW9uIHBsYW5CYXRjaGVzPFQgZXh0ZW5kcyB7IHRleHQ6IHN0cmluZyB9PihpdGVtczogVFtdKTogVFtdW10ge1xuICBjb25zdCBvdXQ6IFRbXVtdID0gW107XG4gIGxldCBjdXI6IFRbXSA9IFtdO1xuICBsZXQgY2hhcnMgPSAwO1xuICBsZXQgbWF4SXRlbXM6IG51bWJlciA9IExJTUlUUy5maXJzdEJhdGNoSXRlbXM7XG4gIGxldCBtYXhDaGFyczogbnVtYmVyID0gTElNSVRTLmZpcnN0QmF0Y2hDaGFycztcbiAgY29uc3QgZmx1c2ggPSAoKSA9PiB7XG4gICAgaWYgKCFjdXIubGVuZ3RoKSByZXR1cm47XG4gICAgb3V0LnB1c2goY3VyKTtcbiAgICBjdXIgPSBbXTtcbiAgICBjaGFycyA9IDA7XG4gICAgbWF4SXRlbXMgPSBMSU1JVFMuYmF0Y2hJdGVtcztcbiAgICBtYXhDaGFycyA9IExJTUlUUy5iYXRjaENoYXJzO1xuICB9O1xuICBmb3IgKGNvbnN0IGl0ZW0gb2YgaXRlbXMpIHtcbiAgICBpZiAoY3VyLmxlbmd0aCAmJiAoY3VyLmxlbmd0aCA+PSBtYXhJdGVtcyB8fCBjaGFycyArIGl0ZW0udGV4dC5sZW5ndGggPiBtYXhDaGFycykpIGZsdXNoKCk7XG4gICAgY3VyLnB1c2goaXRlbSk7XG4gICAgY2hhcnMgKz0gaXRlbS50ZXh0Lmxlbmd0aDtcbiAgfVxuICBmbHVzaCgpO1xuICByZXR1cm4gb3V0O1xufVxuIiwgImNvbnN0IEhBTl9SRSA9IC9bXFx1MzQwMC1cXHU0REJGXFx1NEUwMC1cXHU5RkZGXFx1RjkwMC1cXHVGQUZGXS9nO1xuY29uc3QgS0FOQV9SRSA9IC9bXFx1MzA0MC1cXHUzMEZGXS87XG5jb25zdCBMRVRURVJfUkUgPSAvXFxwe0x9L3U7XG5cbmV4cG9ydCBmdW5jdGlvbiBsb29rc0NoaW5lc2UodGV4dDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGlmIChLQU5BX1JFLnRlc3QodGV4dCkpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgY2hhcnMgPSB0ZXh0LnJlcGxhY2UoL1xccysvZywgJycpO1xuICBpZiAoIWNoYXJzLmxlbmd0aCkgcmV0dXJuIGZhbHNlO1xuICBjb25zdCBoYW4gPSBjaGFycy5tYXRjaChIQU5fUkUpO1xuICByZXR1cm4gKGhhbiA/IGhhbi5sZW5ndGggOiAwKSAvIGNoYXJzLmxlbmd0aCA+IDAuNTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGhhc0xldHRlcih0ZXh0OiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIExFVFRFUl9SRS50ZXN0KHRleHQpO1xufVxuIiwgImltcG9ydCB7IExJTUlUUyB9IGZyb20gJy4uL3NoYXJlZC9jb25zdGFudHMudHMnO1xuaW1wb3J0IHsgaGFzTGV0dGVyLCBsb29rc0NoaW5lc2UgfSBmcm9tICcuLi9zaGFyZWQvbGFuZy50cyc7XG5cbmV4cG9ydCB0eXBlIFVuaXRLaW5kID0gJ2hlYWRpbmcnIHwgJ3BhcmFncmFwaCcgfCAnbGlzdC1pdGVtJyB8ICdxdW90ZScgfCAnY2VsbCcgfCAnY2FwdGlvbicgfCAnb3RoZXInO1xuXG5leHBvcnQgaW50ZXJmYWNlIFVuaXQge1xuICBpZDogc3RyaW5nO1xuICBlbDogSFRNTEVsZW1lbnQ7XG4gIGtpbmQ6IFVuaXRLaW5kO1xuICBzZWdtZW50czogc3RyaW5nW107XG4gIGZvbnRTaXplOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRXh0cmFjdFJlc3VsdCB7XG4gIHVuaXRzOiBVbml0W107XG4gIHRydW5jYXRlZDogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBFeHRyYWN0T3B0aW9ucyB7XG4gIG1heFVuaXRzPzogbnVtYmVyO1xuICBtYXhTZWdtZW50Q2hhcnM/OiBudW1iZXI7XG4gIGlkU3RhcnQ/OiBudW1iZXI7XG4gIGlnbm9yZU1hcmtzPzogYm9vbGVhbjtcbn1cblxuY29uc3QgRUxFTUVOVF9OT0RFID0gMTtcbmNvbnN0IFRFWFRfTk9ERSA9IDM7XG5jb25zdCBTSE9XX0VMRU1FTlQgPSAxO1xuY29uc3QgU0hPV19URVhUID0gNDtcblxuY29uc3QgU0tJUF9UQUdTID0gbmV3IFNldChbXG4gICdTQ1JJUFQnLCAnU1RZTEUnLCAnTk9TQ1JJUFQnLCAnVEVNUExBVEUnLCAnQ09ERScsICdQUkUnLCAnS0JEJywgJ1NBTVAnLCAnVkFSJyxcbiAgJ1RFWFRBUkVBJywgJ0lOUFVUJywgJ1NFTEVDVCcsICdPUFRJT04nLCAnU1ZHJywgJ01BVEgnLCAnQ0FOVkFTJywgJ0lGUkFNRScsICdBVURJTycsICdWSURFTycsXG5dKTtcbmNvbnN0IEJMT0NLX0RJU1BMQVlTID0gbmV3IFNldChbJ2Jsb2NrJywgJ2xpc3QtaXRlbScsICd0YWJsZS1jZWxsJywgJ3RhYmxlLWNhcHRpb24nLCAnZmxvdy1yb290JywgJ2ZsZXgnLCAnZ3JpZCddKTtcbmNvbnN0IEJMT0NLX1RBR1MgPSBuZXcgU2V0KFtcbiAgJ1AnLCAnRElWJywgJ0gxJywgJ0gyJywgJ0gzJywgJ0g0JywgJ0g1JywgJ0g2JywgJ0xJJywgJ1REJywgJ1RIJywgJ0JMT0NLUVVPVEUnLCAnRklHQ0FQVElPTicsXG4gICdDQVBUSU9OJywgJ0RUJywgJ0REJywgJ1NFQ1RJT04nLCAnQVJUSUNMRScsICdNQUlOJywgJ0hFQURFUicsICdGT09URVInLCAnQVNJREUnLCAnVUwnLCAnT0wnLFxuICAnVEFCTEUnLCAnVFInLCAnQUREUkVTUycsICdERVRBSUxTJywgJ1NVTU1BUlknLCAnRklFTERTRVQnLCAnRk9STScsICdIUicsXG5dKTtcbmNvbnN0IE9XTl9DTEFTU0VTID0gWydidC10cmFucycsICdidC13cmFwJywgJ2J0LW9yaWcnXTtcblxuaW50ZXJmYWNlIEN0eCB7XG4gIHJvb3RFbDogRWxlbWVudDtcbiAgZG9jOiBEb2N1bWVudDtcbiAgd2luOiBXaW5kb3c7XG4gIGRpc3BsYXk6IFdlYWtNYXA8RWxlbWVudCwgc3RyaW5nPjtcbiAgaGlkZGVuOiBXZWFrTWFwPEVsZW1lbnQsIGJvb2xlYW4+O1xuICBoYXNCbG9jazogV2Vha01hcDxFbGVtZW50LCBib29sZWFuPjtcbiAgbWF4U2VnOiBudW1iZXI7XG4gIG93bkNsYXNzZXM6IHN0cmluZ1tdO1xufVxuXG5mdW5jdGlvbiBkaXNwbGF5T2YoZWw6IEVsZW1lbnQsIGN0eDogQ3R4KTogc3RyaW5nIHtcbiAgY29uc3QgaGl0ID0gY3R4LmRpc3BsYXkuZ2V0KGVsKTtcbiAgaWYgKGhpdCAhPT0gdW5kZWZpbmVkKSByZXR1cm4gaGl0O1xuICBjb25zdCBjb21wdXRlZCA9IGN0eC53aW4uZ2V0Q29tcHV0ZWRTdHlsZShlbCkuZGlzcGxheTtcbiAgY29uc3QgdmFsdWUgPSBjb21wdXRlZCA/IGNvbXB1dGVkIDogQkxPQ0tfVEFHUy5oYXMoZWwudGFnTmFtZSkgPyAnYmxvY2snIDogJ2lubGluZSc7XG4gIGN0eC5kaXNwbGF5LnNldChlbCwgdmFsdWUpO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbmZ1bmN0aW9uIGlzQmxvY2tMaWtlKGVsOiBFbGVtZW50LCBjdHg6IEN0eCk6IGJvb2xlYW4ge1xuICByZXR1cm4gQkxPQ0tfRElTUExBWVMuaGFzKGRpc3BsYXlPZihlbCwgY3R4KSk7XG59XG5cbmZ1bmN0aW9uIGlzSGlkZGVuKGVsOiBFbGVtZW50LCBjdHg6IEN0eCk6IGJvb2xlYW4ge1xuICBjb25zdCBoaXQgPSBjdHguaGlkZGVuLmdldChlbCk7XG4gIGlmIChoaXQgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGhpdDtcbiAgbGV0IGN1cjogRWxlbWVudCB8IG51bGwgPSBlbDtcbiAgbGV0IGhpZGRlbiA9IGZhbHNlO1xuICB3aGlsZSAoY3VyICYmIGN1ciAhPT0gY3R4LnJvb3RFbC5wYXJlbnRFbGVtZW50KSB7XG4gICAgY29uc3QgY3MgPSBjdHgud2luLmdldENvbXB1dGVkU3R5bGUoY3VyKTtcbiAgICBpZiAoY3MuZGlzcGxheSA9PT0gJ25vbmUnIHx8IGNzLnZpc2liaWxpdHkgPT09ICdoaWRkZW4nIHx8IChjdXIgYXMgSFRNTEVsZW1lbnQpLmhpZGRlbikge1xuICAgICAgaGlkZGVuID0gdHJ1ZTtcbiAgICAgIGJyZWFrO1xuICAgIH1cbiAgICBjdXIgPSBjdXIucGFyZW50RWxlbWVudDtcbiAgfVxuICBjdHguaGlkZGVuLnNldChlbCwgaGlkZGVuKTtcbiAgcmV0dXJuIGhpZGRlbjtcbn1cblxuZnVuY3Rpb24gaGFzQmxvY2tEZXNjZW5kYW50KGVsOiBFbGVtZW50LCBjdHg6IEN0eCk6IGJvb2xlYW4ge1xuICBjb25zdCBoaXQgPSBjdHguaGFzQmxvY2suZ2V0KGVsKTtcbiAgaWYgKGhpdCAhPT0gdW5kZWZpbmVkKSByZXR1cm4gaGl0O1xuICBsZXQgZm91bmQgPSBmYWxzZTtcbiAgZm9yIChjb25zdCBjaGlsZCBvZiBBcnJheS5mcm9tKGVsLnF1ZXJ5U2VsZWN0b3JBbGwoJyonKSkpIHtcbiAgICBpZiAoU0tJUF9UQUdTLmhhcyhjaGlsZC50YWdOYW1lKSkgY29udGludWU7XG4gICAgaWYgKGlzQmxvY2tMaWtlKGNoaWxkLCBjdHgpKSB7XG4gICAgICBmb3VuZCA9IHRydWU7XG4gICAgICBicmVhaztcbiAgICB9XG4gIH1cbiAgY3R4Lmhhc0Jsb2NrLnNldChlbCwgZm91bmQpO1xuICByZXR1cm4gZm91bmQ7XG59XG5cbmZ1bmN0aW9uIHNob3VsZFNraXBUZXh0KG5vZGU6IFRleHQsIGN0eDogQ3R4LCBob3N0OiBFbGVtZW50IHwgbnVsbCA9IG51bGwpOiBib29sZWFuIHtcbiAgbGV0IGVsOiBFbGVtZW50IHwgbnVsbCA9IG5vZGUucGFyZW50RWxlbWVudDtcbiAgaWYgKCFlbCkgcmV0dXJuIHRydWU7XG4gIHdoaWxlIChlbCAmJiBlbCAhPT0gY3R4LnJvb3RFbC5wYXJlbnRFbGVtZW50KSB7XG4gICAgY29uc3QgY3VyOiBFbGVtZW50ID0gZWw7XG4gICAgaWYgKFNLSVBfVEFHUy5oYXMoY3VyLnRhZ05hbWUpKSByZXR1cm4gdHJ1ZTtcbiAgICBpZiAoY3VyLmhhc0F0dHJpYnV0ZSgnY29udGVudGVkaXRhYmxlJykgJiYgY3VyLmdldEF0dHJpYnV0ZSgnY29udGVudGVkaXRhYmxlJykgIT09ICdmYWxzZScpIHJldHVybiB0cnVlO1xuICAgIGlmIChjdXIuZ2V0QXR0cmlidXRlKCd0cmFuc2xhdGUnKSA9PT0gJ25vJykgcmV0dXJuIHRydWU7XG4gICAgaWYgKGN1ci5nZXRBdHRyaWJ1dGUoJ2FyaWEtaGlkZGVuJykgPT09ICd0cnVlJykgcmV0dXJuIHRydWU7XG4gICAgaWYgKGN1ciAhPT0gaG9zdCAmJiBjdHgub3duQ2xhc3Nlcy5zb21lKChjKSA9PiBjdXIuY2xhc3NMaXN0LmNvbnRhaW5zKGMpKSkgcmV0dXJuIHRydWU7XG4gICAgZWwgPSBjdXIucGFyZW50RWxlbWVudDtcbiAgfVxuICBpZiAoIW5vZGUuZGF0YS50cmltKCkpIHJldHVybiB0cnVlO1xuICBjb25zdCBwYXJlbnQgPSBub2RlLnBhcmVudEVsZW1lbnQ7XG4gIHJldHVybiBwYXJlbnQgPyBpc0hpZGRlbihwYXJlbnQsIGN0eCkgOiB0cnVlO1xufVxuXG5mdW5jdGlvbiBmaW5kSG9zdChub2RlOiBUZXh0LCBjdHg6IEN0eCk6IEhUTUxFbGVtZW50IHwgbnVsbCB7XG4gIGxldCBlbCA9IG5vZGUucGFyZW50RWxlbWVudDtcbiAgd2hpbGUgKGVsICYmIGVsICE9PSBjdHgucm9vdEVsLnBhcmVudEVsZW1lbnQpIHtcbiAgICBpZiAoaXNCbG9ja0xpa2UoZWwsIGN0eCkpIHtcbiAgICAgIGlmIChoYXNCbG9ja0Rlc2NlbmRhbnQoZWwsIGN0eCkpIHtcbiAgICAgICAgY29uc3Qgd3JhcCA9IGN0eC5kb2MuY3JlYXRlRWxlbWVudCgnc3BhbicpO1xuICAgICAgICB3cmFwLmNsYXNzTmFtZSA9ICdidC13cmFwJztcbiAgICAgICAgbm9kZS5wYXJlbnROb2RlPy5pbnNlcnRCZWZvcmUod3JhcCwgbm9kZSk7XG4gICAgICAgIHdyYXAuYXBwZW5kQ2hpbGQobm9kZSk7XG4gICAgICAgIHJldHVybiB3cmFwO1xuICAgICAgfVxuICAgICAgcmV0dXJuIGVsIGFzIEhUTUxFbGVtZW50O1xuICAgIH1cbiAgICBlbCA9IGVsLnBhcmVudEVsZW1lbnQ7XG4gIH1cbiAgcmV0dXJuIG51bGw7XG59XG5cbmZ1bmN0aW9uIG5vcm1hbGl6ZSh0ZXh0OiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gdGV4dC5yZXBsYWNlKC9cXHMrL2csICcgJykudHJpbSgpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc3BsaXRMb25nU2VnbWVudCh0ZXh0OiBzdHJpbmcsIG1heENoYXJzOiBudW1iZXIpOiBzdHJpbmdbXSB7XG4gIGlmICh0ZXh0Lmxlbmd0aCA8PSBtYXhDaGFycykgcmV0dXJuIFt0ZXh0XTtcbiAgY29uc3Qgc2VudGVuY2VzID0gdGV4dC5zcGxpdCgvKD88PVsuIT9cdTMwMDJcdUZGMDFcdUZGMUZdKVxccysvKTtcbiAgY29uc3Qgb3V0OiBzdHJpbmdbXSA9IFtdO1xuICBsZXQgY3VyID0gJyc7XG4gIGZvciAoY29uc3QgcyBvZiBzZW50ZW5jZXMpIHtcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBjdXIgPyBgJHtjdXJ9ICR7c31gIDogcztcbiAgICBpZiAoY3VyICYmIGNhbmRpZGF0ZS5sZW5ndGggPiBtYXhDaGFycykge1xuICAgICAgb3V0LnB1c2goY3VyKTtcbiAgICAgIGN1ciA9IHM7XG4gICAgfSBlbHNlIHtcbiAgICAgIGN1ciA9IGNhbmRpZGF0ZTtcbiAgICB9XG4gICAgd2hpbGUgKGN1ci5sZW5ndGggPiBtYXhDaGFycykge1xuICAgICAgb3V0LnB1c2goY3VyLnNsaWNlKDAsIG1heENoYXJzKSk7XG4gICAgICBjdXIgPSBjdXIuc2xpY2UobWF4Q2hhcnMpO1xuICAgIH1cbiAgfVxuICBpZiAoY3VyKSBvdXQucHVzaChjdXIpO1xuICByZXR1cm4gb3V0O1xufVxuXG5mdW5jdGlvbiBjb2xsZWN0U2VnbWVudHMoaG9zdDogSFRNTEVsZW1lbnQsIGN0eDogQ3R4KTogc3RyaW5nW10ge1xuICBjb25zdCB3YWxrZXIgPSBjdHguZG9jLmNyZWF0ZVRyZWVXYWxrZXIoaG9zdCwgU0hPV19FTEVNRU5UIHwgU0hPV19URVhUKTtcbiAgY29uc3Qgc2Vnczogc3RyaW5nW10gPSBbXTtcbiAgbGV0IGJ1ZiA9ICcnO1xuICBjb25zdCBmbHVzaCA9ICgpID0+IHtcbiAgICBjb25zdCB0ID0gbm9ybWFsaXplKGJ1Zik7XG4gICAgaWYgKHQgJiYgL1tcXHB7TH1cXHB7Tn1dL3UudGVzdCh0KSkgc2Vncy5wdXNoKHQpO1xuICAgIGJ1ZiA9ICcnO1xuICB9O1xuICBsZXQgbm9kZSA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB3aGlsZSAobm9kZSkge1xuICAgIGlmIChub2RlLm5vZGVUeXBlID09PSBFTEVNRU5UX05PREUgJiYgKG5vZGUgYXMgRWxlbWVudCkudGFnTmFtZSA9PT0gJ0JSJykgZmx1c2goKTtcbiAgICBlbHNlIGlmIChub2RlLm5vZGVUeXBlID09PSBURVhUX05PREUgJiYgIXNob3VsZFNraXBUZXh0KG5vZGUgYXMgVGV4dCwgY3R4LCBob3N0KSkgYnVmICs9IChub2RlIGFzIFRleHQpLmRhdGE7XG4gICAgbm9kZSA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB9XG4gIGZsdXNoKCk7XG4gIHJldHVybiBzZWdzLmZsYXRNYXAoKHMpID0+IHNwbGl0TG9uZ1NlZ21lbnQocywgY3R4Lm1heFNlZykpO1xufVxuXG5mdW5jdGlvbiBraW5kT2YoZWw6IEhUTUxFbGVtZW50KTogVW5pdEtpbmQge1xuICBjb25zdCB0YWcgPSBlbC50YWdOYW1lO1xuICBpZiAoL15IWzEtNl0kLy50ZXN0KHRhZykpIHJldHVybiAnaGVhZGluZyc7XG4gIGlmICh0YWcgPT09ICdMSScpIHJldHVybiAnbGlzdC1pdGVtJztcbiAgaWYgKHRhZyA9PT0gJ0JMT0NLUVVPVEUnKSByZXR1cm4gJ3F1b3RlJztcbiAgaWYgKHRhZyA9PT0gJ1REJyB8fCB0YWcgPT09ICdUSCcpIHJldHVybiAnY2VsbCc7XG4gIGlmICh0YWcgPT09ICdGSUdDQVBUSU9OJyB8fCB0YWcgPT09ICdDQVBUSU9OJykgcmV0dXJuICdjYXB0aW9uJztcbiAgaWYgKHRhZyA9PT0gJ1AnKSByZXR1cm4gJ3BhcmFncmFwaCc7XG4gIGlmIChlbC5jbGFzc0xpc3QuY29udGFpbnMoJ2J0LXdyYXAnKSkge1xuICAgIHJldHVybiBlbC5wYXJlbnRFbGVtZW50Py50YWdOYW1lID09PSAnTEknID8gJ2xpc3QtaXRlbScgOiAncGFyYWdyYXBoJztcbiAgfVxuICByZXR1cm4gJ290aGVyJztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGV4dHJhY3RVbml0cyhyb290OiBFbGVtZW50LCBvcHRzOiBFeHRyYWN0T3B0aW9ucyA9IHt9KTogRXh0cmFjdFJlc3VsdCB7XG4gIGNvbnN0IGRvYyA9IHJvb3Qub3duZXJEb2N1bWVudDtcbiAgY29uc3Qgd2luID0gZG9jLmRlZmF1bHRWaWV3O1xuICBpZiAoIXdpbikgcmV0dXJuIHsgdW5pdHM6IFtdLCB0cnVuY2F0ZWQ6IGZhbHNlIH07XG4gIGNvbnN0IGN0eDogQ3R4ID0ge1xuICAgIHJvb3RFbDogcm9vdCxcbiAgICBkb2MsXG4gICAgd2luLFxuICAgIGRpc3BsYXk6IG5ldyBXZWFrTWFwKCksXG4gICAgaGlkZGVuOiBuZXcgV2Vha01hcCgpLFxuICAgIGhhc0Jsb2NrOiBuZXcgV2Vha01hcCgpLFxuICAgIG1heFNlZzogb3B0cy5tYXhTZWdtZW50Q2hhcnMgPz8gTElNSVRTLm1heFNlZ21lbnRDaGFycyxcbiAgICBvd25DbGFzc2VzOiBvcHRzLmlnbm9yZU1hcmtzID8gWydidC10cmFucyddIDogT1dOX0NMQVNTRVMsXG4gIH07XG4gIGNvbnN0IG1heFVuaXRzID0gb3B0cy5tYXhVbml0cyA/PyBMSU1JVFMubWF4VW5pdHNQZXJQYWdlO1xuICBjb25zdCBpZFN0YXJ0ID0gb3B0cy5pZFN0YXJ0ID8/IDE7XG5cbiAgY29uc3Qgd2Fsa2VyID0gZG9jLmNyZWF0ZVRyZWVXYWxrZXIocm9vdCwgU0hPV19URVhUKTtcbiAgY29uc3QgdGV4dHM6IFRleHRbXSA9IFtdO1xuICBsZXQgbiA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB3aGlsZSAobikge1xuICAgIGNvbnN0IHRleHQgPSAobiBhcyBUZXh0KS5kYXRhO1xuICAgIGlmICghc2hvdWxkU2tpcFRleHQobiBhcyBUZXh0LCBjdHgpICYmIGhhc0xldHRlcih0ZXh0KSAmJiAhbG9va3NDaGluZXNlKHRleHQpKSB0ZXh0cy5wdXNoKG4gYXMgVGV4dCk7XG4gICAgbiA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB9XG5cbiAgY29uc3Qgc2VlbiA9IG5ldyBXZWFrU2V0PEVsZW1lbnQ+KCk7XG4gIGNvbnN0IHVuaXRzOiBVbml0W10gPSBbXTtcbiAgbGV0IHRydW5jYXRlZCA9IGZhbHNlO1xuICBmb3IgKGNvbnN0IG5vZGUgb2YgdGV4dHMpIHtcbiAgICBpZiAoIW5vZGUucGFyZW50RWxlbWVudCkgY29udGludWU7XG4gICAgY29uc3QgaG9zdCA9IGZpbmRIb3N0KG5vZGUsIGN0eCk7XG4gICAgaWYgKCFob3N0IHx8IHNlZW4uaGFzKGhvc3QpKSBjb250aW51ZTtcbiAgICBzZWVuLmFkZChob3N0KTtcbiAgICBjb25zdCBzZWdtZW50cyA9IGNvbGxlY3RTZWdtZW50cyhob3N0LCBjdHgpO1xuICAgIGlmICghc2VnbWVudHMubGVuZ3RoKSBjb250aW51ZTtcbiAgICBpZiAodW5pdHMubGVuZ3RoID49IG1heFVuaXRzKSB7XG4gICAgICB0cnVuY2F0ZWQgPSB0cnVlO1xuICAgICAgYnJlYWs7XG4gICAgfVxuICAgIGNvbnN0IGZvbnRTaXplID0gcGFyc2VGbG9hdCh3aW4uZ2V0Q29tcHV0ZWRTdHlsZShob3N0KS5mb250U2l6ZSkgfHwgMTY7XG4gICAgdW5pdHMucHVzaCh7IGlkOiBgdSR7aWRTdGFydCArIHVuaXRzLmxlbmd0aH1gLCBlbDogaG9zdCwga2luZDoga2luZE9mKGhvc3QpLCBzZWdtZW50cywgZm9udFNpemUgfSk7XG4gIH1cbiAgcmV0dXJuIHsgdW5pdHMsIHRydW5jYXRlZCB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcHJpb3JpdGl6ZVVuaXRzKHVuaXRzOiBVbml0W10sIHZpZXdIZWlnaHQ6IG51bWJlcik6IFVuaXRbXSB7XG4gIGNvbnN0IGluVmlldzogVW5pdFtdID0gW107XG4gIGNvbnN0IHJlc3Q6IFVuaXRbXSA9IFtdO1xuICBmb3IgKGNvbnN0IHUgb2YgdW5pdHMpIHtcbiAgICBjb25zdCByZWN0ID0gdS5lbC5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICAocmVjdC50b3AgPCB2aWV3SGVpZ2h0ICYmIHJlY3QuYm90dG9tID4gMCA/IGluVmlldyA6IHJlc3QpLnB1c2godSk7XG4gIH1cbiAgcmV0dXJuIFsuLi5pblZpZXcsIC4uLnJlc3RdO1xufVxuIiwgImltcG9ydCB0eXBlIHsgRGlzcGxheU1vZGUgfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuaW1wb3J0IHR5cGUgeyBVbml0IH0gZnJvbSAnLi9leHRyYWN0LnRzJztcblxuaW50ZXJmYWNlIEJsb2NrUmVjb3JkIHtcbiAgYmxvY2s6IEhUTUxEaXZFbGVtZW50O1xuICB1bml0OiBVbml0O1xufVxuXG5jb25zdCBTSVpFX0ZBQ1RPUjogUmVjb3JkPFVuaXRbJ2tpbmQnXSwgbnVtYmVyPiA9IHtcbiAgaGVhZGluZzogMSxcbiAgcGFyYWdyYXBoOiAwLjk1LFxuICAnbGlzdC1pdGVtJzogMC45NSxcbiAgcXVvdGU6IDAuOTIsXG4gIGNlbGw6IDAuOTUsXG4gIGNhcHRpb246IDAuOSxcbiAgb3RoZXI6IDAuOTUsXG59O1xuXG5leHBvcnQgY2xhc3MgSW5qZWN0b3Ige1xuICBwcml2YXRlIHJlY29yZHMgPSBuZXcgTWFwPHN0cmluZywgQmxvY2tSZWNvcmQ+KCk7XG4gIHByaXZhdGUgbWFya2VkID0gbmV3IE1hcDxIVE1MRWxlbWVudCwgYm9vbGVhbj4oKTtcbiAgcHJpdmF0ZSBkb2M6IERvY3VtZW50O1xuXG4gIGNvbnN0cnVjdG9yKGRvYzogRG9jdW1lbnQpIHtcbiAgICB0aGlzLmRvYyA9IGRvYztcbiAgfVxuXG4gIGFkZFBsYWNlaG9sZGVyKHVuaXQ6IFVuaXQpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5yZWNvcmRzLmhhcyh1bml0LmlkKSkgcmV0dXJuO1xuICAgIGNvbnN0IGJsb2NrID0gdGhpcy5kb2MuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgYmxvY2suY2xhc3NOYW1lID0gJ2J0LXRyYW5zJztcbiAgICBibG9jay5sYW5nID0gJ3poLUNOJztcbiAgICBibG9jay5kYXRhc2V0LmJ0Rm9yID0gdW5pdC5pZDtcbiAgICBibG9jay5kYXRhc2V0LmJ0S2luZCA9IHVuaXQua2luZDtcbiAgICBibG9jay5zdHlsZS5zZXRQcm9wZXJ0eSgnLS1idC1zaXplJywgYCR7dW5pdC5mb250U2l6ZSAqIFNJWkVfRkFDVE9SW3VuaXQua2luZF19cHhgKTtcbiAgICB0aGlzLnNob3dTa2VsZXRvbihibG9jayk7XG5cbiAgICBjb25zdCBob3N0ID0gdW5pdC5lbDtcbiAgICBpZiAodGhpcy51c2VDaGlsZE1vZGUoaG9zdCkpIHtcbiAgICAgIGNvbnN0IHdyYXAgPSB0aGlzLmRvYy5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgICB3cmFwLmNsYXNzTmFtZSA9ICdidC1vcmlnJztcbiAgICAgIHdyYXAuc2V0QXR0cmlidXRlKCdkYXRhLWJ0LXdyYXAnLCAnMScpO1xuICAgICAgd2hpbGUgKGhvc3QuZmlyc3RDaGlsZCkgd3JhcC5hcHBlbmRDaGlsZChob3N0LmZpcnN0Q2hpbGQpO1xuICAgICAgaG9zdC5hcHBlbmRDaGlsZCh3cmFwKTtcbiAgICAgIGhvc3QuYXBwZW5kQ2hpbGQoYmxvY2spO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLm1hcmtlZC5zZXQoaG9zdCwgaG9zdC5oYXNBdHRyaWJ1dGUoJ2NsYXNzJykpO1xuICAgICAgaG9zdC5jbGFzc0xpc3QuYWRkKCdidC1vcmlnJyk7XG4gICAgICBob3N0Lmluc2VydEFkamFjZW50RWxlbWVudCgnYWZ0ZXJlbmQnLCBibG9jayk7XG4gICAgfVxuICAgIHRoaXMucmVjb3Jkcy5zZXQodW5pdC5pZCwgeyBibG9jaywgdW5pdCB9KTtcbiAgfVxuXG4gIHNldFRyYW5zbGF0aW9uKHVuaXRJZDogc3RyaW5nLCB0ZXh0OiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCByZWMgPSB0aGlzLnJlY29yZHMuZ2V0KHVuaXRJZCk7XG4gICAgaWYgKCFyZWMpIHJldHVybjtcbiAgICByZWMuYmxvY2suZGF0YXNldC5idFN0YXRlID0gJ2RvbmUnO1xuICAgIHJlYy5ibG9jay50ZXh0Q29udGVudCA9IHRleHQ7XG4gIH1cblxuICBzZXRFcnJvcih1bml0SWQ6IHN0cmluZywgbWVzc2FnZTogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcmVjID0gdGhpcy5yZWNvcmRzLmdldCh1bml0SWQpO1xuICAgIGlmICghcmVjKSByZXR1cm47XG4gICAgcmVjLmJsb2NrLmRhdGFzZXQuYnRTdGF0ZSA9ICdlcnJvcic7XG4gICAgcmVjLmJsb2NrLnRleHRDb250ZW50ID0gbWVzc2FnZTtcbiAgfVxuXG4gIHNldFBlbmRpbmcodW5pdElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCByZWMgPSB0aGlzLnJlY29yZHMuZ2V0KHVuaXRJZCk7XG4gICAgaWYgKCFyZWMpIHJldHVybjtcbiAgICB0aGlzLnNob3dTa2VsZXRvbihyZWMuYmxvY2spO1xuICB9XG5cbiAgYXBwbHlEaXNwbGF5TW9kZShtb2RlOiBEaXNwbGF5TW9kZSk6IHZvaWQge1xuICAgIHRoaXMuZG9jLmRvY3VtZW50RWxlbWVudC5jbGFzc0xpc3QudG9nZ2xlKCdidC10cmFuc2xhdGlvbi1vbmx5JywgbW9kZSA9PT0gJ3RyYW5zbGF0aW9uLW9ubHknKTtcbiAgfVxuXG4gIHJlbW92ZUFsbCgpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IHsgYmxvY2sgfSBvZiB0aGlzLnJlY29yZHMudmFsdWVzKCkpIGJsb2NrLnJlbW92ZSgpO1xuICAgIHRoaXMucmVjb3Jkcy5jbGVhcigpO1xuICAgIGNvbnN0IHJvb3QgPSB0aGlzLmRvYy5ib2R5O1xuICAgIGZvciAoY29uc3Qgc2VsIG9mIFsnW2RhdGEtYnQtd3JhcF0nLCAnLmJ0LXdyYXAnXSkge1xuICAgICAgZm9yIChjb25zdCBlbCBvZiBBcnJheS5mcm9tKHJvb3QucXVlcnlTZWxlY3RvckFsbDxIVE1MRWxlbWVudD4oc2VsKSkpIHtcbiAgICAgICAgY29uc3QgcGFyZW50ID0gZWwucGFyZW50Tm9kZTtcbiAgICAgICAgaWYgKCFwYXJlbnQpIGNvbnRpbnVlO1xuICAgICAgICB3aGlsZSAoZWwuZmlyc3RDaGlsZCkgcGFyZW50Lmluc2VydEJlZm9yZShlbC5maXJzdENoaWxkLCBlbCk7XG4gICAgICAgIGVsLnJlbW92ZSgpO1xuICAgICAgfVxuICAgIH1cbiAgICBmb3IgKGNvbnN0IFtlbCwgaGFkQ2xhc3NdIG9mIHRoaXMubWFya2VkKSB7XG4gICAgICBlbC5jbGFzc0xpc3QucmVtb3ZlKCdidC1vcmlnJyk7XG4gICAgICBpZiAoIWhhZENsYXNzKSBlbC5yZW1vdmVBdHRyaWJ1dGUoJ2NsYXNzJyk7XG4gICAgfVxuICAgIHRoaXMubWFya2VkLmNsZWFyKCk7XG4gICAgdGhpcy5kb2MuZG9jdW1lbnRFbGVtZW50LmNsYXNzTGlzdC5yZW1vdmUoJ2J0LXRyYW5zbGF0aW9uLW9ubHknKTtcbiAgfVxuXG4gIHByaXZhdGUgc2hvd1NrZWxldG9uKGJsb2NrOiBIVE1MRGl2RWxlbWVudCk6IHZvaWQge1xuICAgIGJsb2NrLmRhdGFzZXQuYnRTdGF0ZSA9ICdwZW5kaW5nJztcbiAgICBibG9jay50ZXh0Q29udGVudCA9ICcnO1xuICAgIGNvbnN0IHNrZWwgPSB0aGlzLmRvYy5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgc2tlbC5jbGFzc05hbWUgPSAnYnQtc2tlbCc7XG4gICAgc2tlbC5hcHBlbmRDaGlsZCh0aGlzLmRvYy5jcmVhdGVFbGVtZW50KCdpJykpO1xuICAgIHNrZWwuYXBwZW5kQ2hpbGQodGhpcy5kb2MuY3JlYXRlRWxlbWVudCgnaScpKTtcbiAgICBibG9jay5hcHBlbmRDaGlsZChza2VsKTtcbiAgfVxuXG4gIHByaXZhdGUgdXNlQ2hpbGRNb2RlKGhvc3Q6IEhUTUxFbGVtZW50KTogYm9vbGVhbiB7XG4gICAgY29uc3QgdGFnID0gaG9zdC50YWdOYW1lO1xuICAgIGlmICh0YWcgIT09ICdMSScgJiYgdGFnICE9PSAnVEQnICYmIHRhZyAhPT0gJ1RIJykgcmV0dXJuIGZhbHNlO1xuICAgIGNvbnN0IGRpc3BsYXkgPSB0aGlzLmRvYy5kZWZhdWx0Vmlldz8uZ2V0Q29tcHV0ZWRTdHlsZShob3N0KS5kaXNwbGF5ID8/ICcnO1xuICAgIHJldHVybiBkaXNwbGF5ID09PSAnJyB8fCBkaXNwbGF5ID09PSAnbGlzdC1pdGVtJyB8fCBkaXNwbGF5ID09PSAndGFibGUtY2VsbCcgfHwgZGlzcGxheSA9PT0gJ2Jsb2NrJyB8fCBkaXNwbGF5ID09PSAnZmxvdy1yb290JztcbiAgfVxufVxuIiwgImV4cG9ydCBpbnRlcmZhY2UgT2JzZXJ2ZXJIYW5kbGVycyB7XG4gIG9uQWRkZWQobm9kZXM6IE5vZGVbXSk6IHZvaWQ7XG4gIG9uVGV4dENoYW5nZWQobm9kZTogVGV4dCk6IHZvaWQ7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRG9tT2JzZXJ2ZXIge1xuICBkaXNjb25uZWN0KCk6IHZvaWQ7XG59XG5cbmNvbnN0IFRFWFRfTk9ERSA9IDM7XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVEb21PYnNlcnZlcihcbiAgcm9vdDogRWxlbWVudCxcbiAgaGFuZGxlcnM6IE9ic2VydmVySGFuZGxlcnMsXG4gIGlzT3duTm9kZTogKG5vZGU6IE5vZGUpID0+IGJvb2xlYW4sXG4gIGRlYm91bmNlTXMgPSA0MDAsXG4pOiBEb21PYnNlcnZlciB7XG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbDtcbiAgY29uc3QgYWRkZWQ6IE5vZGVbXSA9IFtdO1xuICBjb25zdCBjaGFuZ2VkOiBUZXh0W10gPSBbXTtcbiAgY29uc3QgZmx1c2ggPSAoKSA9PiB7XG4gICAgdGltZXIgPSBudWxsO1xuICAgIGNvbnN0IG5vZGVzID0gYWRkZWQuc3BsaWNlKDApO1xuICAgIGNvbnN0IHRleHRzID0gY2hhbmdlZC5zcGxpY2UoMCk7XG4gICAgaWYgKG5vZGVzLmxlbmd0aCkgaGFuZGxlcnMub25BZGRlZChub2Rlcyk7XG4gICAgZm9yIChjb25zdCBub2RlIG9mIHRleHRzKSBoYW5kbGVycy5vblRleHRDaGFuZ2VkKG5vZGUpO1xuICB9O1xuICBjb25zdCB3aW4gPSByb290Lm93bmVyRG9jdW1lbnQuZGVmYXVsdFZpZXc7XG4gIGlmICghd2luKSB0aHJvdyBuZXcgRXJyb3IoJ25vIHdpbmRvdycpO1xuICBjb25zdCBvYnNlcnZlciA9IG5ldyB3aW4uTXV0YXRpb25PYnNlcnZlcigocmVjb3JkcykgPT4ge1xuICAgIGZvciAoY29uc3QgcmVjb3JkIG9mIHJlY29yZHMpIHtcbiAgICAgIGlmIChpc093bk5vZGUocmVjb3JkLnRhcmdldCkpIGNvbnRpbnVlO1xuICAgICAgaWYgKHJlY29yZC50eXBlID09PSAnY2hpbGRMaXN0Jykge1xuICAgICAgICBmb3IgKGNvbnN0IG5vZGUgb2YgQXJyYXkuZnJvbShyZWNvcmQuYWRkZWROb2RlcykpIGlmICghaXNPd25Ob2RlKG5vZGUpKSBhZGRlZC5wdXNoKG5vZGUpO1xuICAgICAgfSBlbHNlIGlmIChyZWNvcmQudHlwZSA9PT0gJ2NoYXJhY3RlckRhdGEnICYmIHJlY29yZC50YXJnZXQubm9kZVR5cGUgPT09IFRFWFRfTk9ERSkge1xuICAgICAgICBjaGFuZ2VkLnB1c2gocmVjb3JkLnRhcmdldCBhcyBUZXh0KTtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKHRpbWVyKSBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgIHRpbWVyID0gc2V0VGltZW91dChmbHVzaCwgZGVib3VuY2VNcyk7XG4gIH0pO1xuICBvYnNlcnZlci5vYnNlcnZlKHJvb3QsIHsgY2hpbGRMaXN0OiB0cnVlLCBzdWJ0cmVlOiB0cnVlLCBjaGFyYWN0ZXJEYXRhOiB0cnVlIH0pO1xuICByZXR1cm4ge1xuICAgIGRpc2Nvbm5lY3QoKSB7XG4gICAgICBpZiAodGltZXIpIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICBvYnNlcnZlci5kaXNjb25uZWN0KCk7XG4gICAgfSxcbiAgfTtcbn1cbiIsICJpbXBvcnQgdHlwZSB7IERpc3BsYXlNb2RlLCBXaWRnZXRQb3NpdGlvbiB9IGZyb20gJy4uL3NoYXJlZC90eXBlcy50cyc7XG5cbmV4cG9ydCB0eXBlIFdpZGdldFN0YXR1cyA9ICdpZGxlJyB8ICd0cmFuc2xhdGluZycgfCAnZG9uZScgfCAnZXJyb3InO1xuXG5leHBvcnQgaW50ZXJmYWNlIFdpZGdldFN0YXRlIHtcbiAgc3RhdHVzOiBXaWRnZXRTdGF0dXM7XG4gIGRvbmU6IG51bWJlcjtcbiAgdG90YWw6IG51bWJlcjtcbiAgbW9kZTogRGlzcGxheU1vZGU7XG4gIGFsd2F5c1RyYW5zbGF0ZTogYm9vbGVhbjtcbiAgcG9zaXRpb246IFdpZGdldFBvc2l0aW9uO1xuICBtZXNzYWdlOiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgV2lkZ2V0Q2FsbGJhY2tzIHtcbiAgb25Ub2dnbGUoKTogdm9pZDtcbiAgb25Nb2RlQ2hhbmdlKG1vZGU6IERpc3BsYXlNb2RlKTogdm9pZDtcbiAgb25BbHdheXNUcmFuc2xhdGVDaGFuZ2Uob246IGJvb2xlYW4pOiB2b2lkO1xuICBvbk9wZW5TZXR0aW5ncygpOiB2b2lkO1xufVxuXG5jb25zdCBTVkdfTlMgPSAnaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnO1xuY29uc3QgUklOR19SID0gMjE7XG5jb25zdCBSSU5HX0MgPSAyICogTWF0aC5QSSAqIFJJTkdfUjtcblxuY29uc3QgQ1NTID0gYFxuOmhvc3QgeyBhbGw6IGluaXRpYWw7IH1cbi53IHtcbiAgcG9zaXRpb246IGZpeGVkOyB6LWluZGV4OiAyMTQ3NDgzNjQ3OyByaWdodDogMjBweDsgYm90dG9tOiAyNHB4O1xuICBkaXNwbGF5OiBmbGV4OyBmbGV4LWRpcmVjdGlvbjogY29sdW1uOyBhbGlnbi1pdGVtczogZmxleC1lbmQ7IGdhcDogMTBweDtcbiAgZm9udC1mYW1pbHk6IC1hcHBsZS1zeXN0ZW0sIEJsaW5rTWFjU3lzdGVtRm9udCwgXCJQaW5nRmFuZyBTQ1wiLCBcIk1pY3Jvc29mdCBZYUhlaVwiLCBcIk5vdG8gU2FucyBDSksgU0NcIiwgc2Fucy1zZXJpZjtcbiAgY29sb3I6ICNmMmY0Zjc7IHBvaW50ZXItZXZlbnRzOiBub25lO1xufVxuLndbZGF0YS1wb3M9XCJib3R0b20tbGVmdFwiXSB7IHJpZ2h0OiBhdXRvOyBsZWZ0OiAyMHB4OyBhbGlnbi1pdGVtczogZmxleC1zdGFydDsgfVxuLndbZGF0YS1wb3M9XCJyaWdodC1taWRkbGVcIl0geyBib3R0b206IGF1dG87IHRvcDogNTAlOyB0cmFuc2Zvcm06IHRyYW5zbGF0ZVkoLTUwJSk7IGZsZXgtZGlyZWN0aW9uOiByb3ctcmV2ZXJzZTsgfVxuLmJhbGwge1xuICBwb2ludGVyLWV2ZW50czogYXV0bzsgcG9zaXRpb246IHJlbGF0aXZlOyB3aWR0aDogNDhweDsgaGVpZ2h0OiA0OHB4OyBib3JkZXItcmFkaXVzOiA1MCU7IHBhZGRpbmc6IDA7XG4gIGJvcmRlcjogMXB4IHNvbGlkIHJnYmEoMjU1LCAyNTUsIDI1NSwgLjE0KTsgYmFja2dyb3VuZDogcmdiYSgyMCwgMjIsIDI2LCAuNzIpO1xuICAtd2Via2l0LWJhY2tkcm9wLWZpbHRlcjogYmx1cigxMnB4KTsgYmFja2Ryb3AtZmlsdGVyOiBibHVyKDEycHgpO1xuICBib3gtc2hhZG93OiAwIDZweCAyMHB4IHJnYmEoMCwgMCwgMCwgLjE4KTsgY29sb3I6ICNmZmY7IGN1cnNvcjogcG9pbnRlcjtcbiAgb3BhY2l0eTogLjc4OyBkaXNwbGF5OiBncmlkOyBwbGFjZS1pdGVtczogY2VudGVyO1xuICB0cmFuc2l0aW9uOiBvcGFjaXR5IC4xNnMgZWFzZSwgdHJhbnNmb3JtIC4xNnMgY3ViaWMtYmV6aWVyKC4yLCAuOCwgLjIsIDEpO1xufVxuLmJhbGw6aG92ZXIsIC5iYWxsOmZvY3VzLXZpc2libGUgeyBvcGFjaXR5OiAxOyB0cmFuc2Zvcm06IHNjYWxlKDEuMDYpOyBvdXRsaW5lOiBub25lOyB9XG4uZ2x5cGggeyBmb250LXNpemU6IDE4cHg7IGZvbnQtd2VpZ2h0OiA2MDA7IGxpbmUtaGVpZ2h0OiAxOyB9XG4uY291bnQgeyBwb3NpdGlvbjogYWJzb2x1dGU7IGZvbnQtc2l6ZTogMTBweDsgZm9udC13ZWlnaHQ6IDYwMDsgbGV0dGVyLXNwYWNpbmc6IC0uMDJlbTsgZGlzcGxheTogbm9uZTsgfVxuLnJpbmcgeyBwb3NpdGlvbjogYWJzb2x1dGU7IGluc2V0OiAwOyB3aWR0aDogNDhweDsgaGVpZ2h0OiA0OHB4OyB0cmFuc2Zvcm06IHJvdGF0ZSgtOTBkZWcpOyB9XG4ucmluZyBjaXJjbGUgeyBmaWxsOiBub25lOyBzdHJva2Utd2lkdGg6IDIuNTsgfVxuLnJpbmcgLnRyYWNrIHsgc3Ryb2tlOiByZ2JhKDI1NSwgMjU1LCAyNTUsIC4xMik7IH1cbi5yaW5nIC5wcm9nIHsgc3Ryb2tlOiAjN2FhMmY3OyBzdHJva2UtbGluZWNhcDogcm91bmQ7IHRyYW5zaXRpb246IHN0cm9rZS1kYXNob2Zmc2V0IC4zcyBlYXNlOyB9XG4uZG90IHsgcG9zaXRpb246IGFic29sdXRlOyB0b3A6IDRweDsgcmlnaHQ6IDRweDsgd2lkdGg6IDhweDsgaGVpZ2h0OiA4cHg7IGJvcmRlci1yYWRpdXM6IDUwJTsgYmFja2dyb3VuZDogIzRjYzM4YTsgZGlzcGxheTogbm9uZTsgfVxuLndbZGF0YS1zdGF0dXM9XCJkb25lXCJdIC5kb3QgeyBkaXNwbGF5OiBibG9jazsgfVxuLndbZGF0YS1zdGF0dXM9XCJlcnJvclwiXSAuZG90IHsgYmFja2dyb3VuZDogI2ZmNmI2YjsgZGlzcGxheTogYmxvY2s7IH1cbi53W2RhdGEtc3RhdHVzPVwidHJhbnNsYXRpbmdcIl0gLmdseXBoIHsgZGlzcGxheTogbm9uZTsgfVxuLndbZGF0YS1zdGF0dXM9XCJ0cmFuc2xhdGluZ1wiXSAuY291bnQgeyBkaXNwbGF5OiBibG9jazsgfVxuLmNhcmQge1xuICBwb2ludGVyLWV2ZW50czogbm9uZTsgb3BhY2l0eTogMDsgdHJhbnNmb3JtOiB0cmFuc2xhdGVZKDZweCk7XG4gIHRyYW5zaXRpb246IG9wYWNpdHkgLjE4cyBlYXNlLCB0cmFuc2Zvcm0gLjE4cyBlYXNlO1xuICB3aWR0aDogMTk2cHg7IHBhZGRpbmc6IDEycHg7IGJvcmRlci1yYWRpdXM6IDE0cHg7XG4gIGJhY2tncm91bmQ6IHJnYmEoMjAsIDIyLCAyNiwgLjg2KTsgYm9yZGVyOiAxcHggc29saWQgcmdiYSgyNTUsIDI1NSwgMjU1LCAuMSk7XG4gIC13ZWJraXQtYmFja2Ryb3AtZmlsdGVyOiBibHVyKDE0cHgpOyBiYWNrZHJvcC1maWx0ZXI6IGJsdXIoMTRweCk7XG4gIGJveC1zaGFkb3c6IDAgMTBweCAzMHB4IHJnYmEoMCwgMCwgMCwgLjI0KTtcbiAgZGlzcGxheTogZmxleDsgZmxleC1kaXJlY3Rpb246IGNvbHVtbjsgZ2FwOiAxMHB4O1xufVxuLnc6aG92ZXIgLmNhcmQsIC53OmZvY3VzLXdpdGhpbiAuY2FyZCB7IG9wYWNpdHk6IDE7IHRyYW5zZm9ybTogbm9uZTsgcG9pbnRlci1ldmVudHM6IGF1dG87IH1cbi5idG4geyBhcHBlYXJhbmNlOiBub25lOyBib3JkZXI6IDA7IGJvcmRlci1yYWRpdXM6IDEwcHg7IGhlaWdodDogMzZweDsgZm9udC1zaXplOiAxNHB4OyBmb250LXdlaWdodDogNjAwOyBjdXJzb3I6IHBvaW50ZXI7IGZvbnQtZmFtaWx5OiBpbmhlcml0OyB9XG4uYnRuLnByaW1hcnkgeyBiYWNrZ3JvdW5kOiAjM2I2ZmQ0OyBjb2xvcjogI2ZmZjsgfVxuLmJ0bi5wcmltYXJ5OmhvdmVyIHsgYmFja2dyb3VuZDogIzRhN2ZlMDsgfVxuLnNlZyB7IGRpc3BsYXk6IGdyaWQ7IGdyaWQtdGVtcGxhdGUtY29sdW1uczogMWZyIDFmcjsgZ2FwOiA0cHg7IHBhZGRpbmc6IDNweDsgYm9yZGVyLXJhZGl1czogMTBweDsgYmFja2dyb3VuZDogcmdiYSgyNTUsIDI1NSwgMjU1LCAuMDgpOyB9XG4uc2VnIGJ1dHRvbiB7IGFwcGVhcmFuY2U6IG5vbmU7IGJvcmRlcjogMDsgaGVpZ2h0OiAzMHB4OyBib3JkZXItcmFkaXVzOiA4cHg7IGJhY2tncm91bmQ6IHRyYW5zcGFyZW50OyBjb2xvcjogI2M5Y2VkNjsgZm9udC1zaXplOiAxM3B4OyBjdXJzb3I6IHBvaW50ZXI7IGZvbnQtZmFtaWx5OiBpbmhlcml0OyB9XG4uc2VnIGJ1dHRvbi5vbiB7IGJhY2tncm91bmQ6IHJnYmEoMjU1LCAyNTUsIDI1NSwgLjE2KTsgY29sb3I6ICNmZmY7IH1cbi5jaGVjayB7IGRpc3BsYXk6IGZsZXg7IGFsaWduLWl0ZW1zOiBjZW50ZXI7IGdhcDogOHB4OyBmb250LXNpemU6IDEycHg7IGNvbG9yOiAjYzljZWQ2OyBjdXJzb3I6IHBvaW50ZXI7IH1cbi5jaGVjayBpbnB1dCB7IGFjY2VudC1jb2xvcjogIzNiNmZkNDsgfVxuLmxpbmsgeyBhcHBlYXJhbmNlOiBub25lOyBib3JkZXI6IDA7IGJhY2tncm91bmQ6IG5vbmU7IGNvbG9yOiAjOWRiN2YwOyBmb250LXNpemU6IDEycHg7IHRleHQtYWxpZ246IGxlZnQ7IHBhZGRpbmc6IDA7IGN1cnNvcjogcG9pbnRlcjsgZm9udC1mYW1pbHk6IGluaGVyaXQ7IH1cbi5saW5rOmhvdmVyIHsgdGV4dC1kZWNvcmF0aW9uOiB1bmRlcmxpbmU7IH1cbi5tc2cgeyBmb250LXNpemU6IDEycHg7IGNvbG9yOiAjZmZiNGFiOyBkaXNwbGF5OiBub25lOyB9XG4ud1tkYXRhLXN0YXR1cz1cImVycm9yXCJdIC5tc2cgeyBkaXNwbGF5OiBibG9jazsgfVxuQG1lZGlhIChwcmVmZXJzLXJlZHVjZWQtbW90aW9uOiByZWR1Y2UpIHsgLmJhbGwsIC5jYXJkIHsgdHJhbnNpdGlvbjogbm9uZTsgfSB9XG5AbWVkaWEgcHJpbnQgeyAudyB7IGRpc3BsYXk6IG5vbmU7IH0gfVxuYDtcblxuZXhwb3J0IGNsYXNzIFdpZGdldCB7XG4gIHJlYWRvbmx5IGhvc3Q6IEhUTUxEaXZFbGVtZW50O1xuICBwcml2YXRlIHN0YXRlOiBXaWRnZXRTdGF0ZSA9IHtcbiAgICBzdGF0dXM6ICdpZGxlJyxcbiAgICBkb25lOiAwLFxuICAgIHRvdGFsOiAwLFxuICAgIG1vZGU6ICdiaWxpbmd1YWwnLFxuICAgIGFsd2F5c1RyYW5zbGF0ZTogZmFsc2UsXG4gICAgcG9zaXRpb246ICdib3R0b20tcmlnaHQnLFxuICAgIG1lc3NhZ2U6ICcnLFxuICB9O1xuICBwcml2YXRlIHdyYXA6IEhUTUxEaXZFbGVtZW50O1xuICBwcml2YXRlIGJhbGw6IEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIGdseXBoOiBIVE1MU3BhbkVsZW1lbnQ7XG4gIHByaXZhdGUgY291bnQ6IEhUTUxTcGFuRWxlbWVudDtcbiAgcHJpdmF0ZSBwcm9nOiBTVkdDaXJjbGVFbGVtZW50O1xuICBwcml2YXRlIHByaW1hcnk6IEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIHNlZ0J1dHRvbnM6IEhUTUxCdXR0b25FbGVtZW50W10gPSBbXTtcbiAgcHJpdmF0ZSBhbHdheXM6IEhUTUxJbnB1dEVsZW1lbnQ7XG4gIHByaXZhdGUgbXNnOiBIVE1MU3BhbkVsZW1lbnQ7XG5cbiAgcHJpdmF0ZSBkb2M6IERvY3VtZW50O1xuICBwcml2YXRlIGNiOiBXaWRnZXRDYWxsYmFja3M7XG5cbiAgY29uc3RydWN0b3IoZG9jOiBEb2N1bWVudCwgY2I6IFdpZGdldENhbGxiYWNrcykge1xuICAgIHRoaXMuZG9jID0gZG9jO1xuICAgIHRoaXMuY2IgPSBjYjtcbiAgICB0aGlzLmhvc3QgPSBkb2MuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgdGhpcy5ob3N0LmlkID0gJ2J0LXdpZGdldC1ob3N0JztcbiAgICBjb25zdCByb290ID0gdGhpcy5ob3N0LmF0dGFjaFNoYWRvdyh7IG1vZGU6ICdvcGVuJyB9KTtcbiAgICBjb25zdCBzdHlsZSA9IGRvYy5jcmVhdGVFbGVtZW50KCdzdHlsZScpO1xuICAgIHN0eWxlLnRleHRDb250ZW50ID0gQ1NTO1xuICAgIHJvb3QuYXBwZW5kQ2hpbGQoc3R5bGUpO1xuXG4gICAgdGhpcy53cmFwID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHRoaXMud3JhcC5jbGFzc05hbWUgPSAndyc7XG5cbiAgICBjb25zdCBjYXJkID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGNhcmQuY2xhc3NOYW1lID0gJ2NhcmQnO1xuICAgIHRoaXMucHJpbWFyeSA9IGRvYy5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICB0aGlzLnByaW1hcnkuY2xhc3NOYW1lID0gJ2J0biBwcmltYXJ5JztcbiAgICB0aGlzLnByaW1hcnkudHlwZSA9ICdidXR0b24nO1xuICAgIHRoaXMucHJpbWFyeS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuY2Iub25Ub2dnbGUoKSk7XG5cbiAgICBjb25zdCBzZWcgPSBkb2MuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgc2VnLmNsYXNzTmFtZSA9ICdzZWcnO1xuICAgIGZvciAoY29uc3QgW21vZGUsIGxhYmVsXSBvZiBbWydiaWxpbmd1YWwnLCAnXHU1M0NDXHU4QkVEJ10sIFsndHJhbnNsYXRpb24tb25seScsICdcdTRFQzVcdThCRDFcdTY1ODcnXV0gYXMgY29uc3QpIHtcbiAgICAgIGNvbnN0IGIgPSBkb2MuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBiLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGIuZGF0YXNldC5tb2RlID0gbW9kZTtcbiAgICAgIGIudGV4dENvbnRlbnQgPSBsYWJlbDtcbiAgICAgIGIuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uTW9kZUNoYW5nZShtb2RlKSk7XG4gICAgICBzZWcuYXBwZW5kQ2hpbGQoYik7XG4gICAgICB0aGlzLnNlZ0J1dHRvbnMucHVzaChiKTtcbiAgICB9XG5cbiAgICBjb25zdCBjaGVjayA9IGRvYy5jcmVhdGVFbGVtZW50KCdsYWJlbCcpO1xuICAgIGNoZWNrLmNsYXNzTmFtZSA9ICdjaGVjayc7XG4gICAgdGhpcy5hbHdheXMgPSBkb2MuY3JlYXRlRWxlbWVudCgnaW5wdXQnKTtcbiAgICB0aGlzLmFsd2F5cy50eXBlID0gJ2NoZWNrYm94JztcbiAgICB0aGlzLmFsd2F5cy5hZGRFdmVudExpc3RlbmVyKCdjaGFuZ2UnLCAoKSA9PiB0aGlzLmNiLm9uQWx3YXlzVHJhbnNsYXRlQ2hhbmdlKHRoaXMuYWx3YXlzLmNoZWNrZWQpKTtcbiAgICBjb25zdCBjaGVja1RleHQgPSBkb2MuY3JlYXRlRWxlbWVudCgnc3BhbicpO1xuICAgIGNoZWNrVGV4dC50ZXh0Q29udGVudCA9ICdcdTYwM0JcdTY2MkZcdTdGRkJcdThCRDFcdTZCNjRcdTdGNTFcdTdBRDknO1xuICAgIGNoZWNrLmFwcGVuZCh0aGlzLmFsd2F5cywgY2hlY2tUZXh0KTtcblxuICAgIGNvbnN0IGxpbmsgPSBkb2MuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgbGluay5jbGFzc05hbWUgPSAnbGluayc7XG4gICAgbGluay50eXBlID0gJ2J1dHRvbic7XG4gICAgbGluay50ZXh0Q29udGVudCA9ICdcdThCQkVcdTdGNkVcdTIwMjYnO1xuICAgIGxpbmsuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uT3BlblNldHRpbmdzKCkpO1xuXG4gICAgdGhpcy5tc2cgPSBkb2MuY3JlYXRlRWxlbWVudCgnc3BhbicpO1xuICAgIHRoaXMubXNnLmNsYXNzTmFtZSA9ICdtc2cnO1xuXG4gICAgY2FyZC5hcHBlbmQodGhpcy5wcmltYXJ5LCBzZWcsIGNoZWNrLCBsaW5rLCB0aGlzLm1zZyk7XG5cbiAgICB0aGlzLmJhbGwgPSBkb2MuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgdGhpcy5iYWxsLmNsYXNzTmFtZSA9ICdiYWxsJztcbiAgICB0aGlzLmJhbGwudHlwZSA9ICdidXR0b24nO1xuICAgIHRoaXMuYmFsbC5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuY2Iub25Ub2dnbGUoKSk7XG5cbiAgICBjb25zdCByaW5nID0gZG9jLmNyZWF0ZUVsZW1lbnROUyhTVkdfTlMsICdzdmcnKTtcbiAgICByaW5nLnNldEF0dHJpYnV0ZSgnY2xhc3MnLCAncmluZycpO1xuICAgIHJpbmcuc2V0QXR0cmlidXRlKCd2aWV3Qm94JywgJzAgMCA0OCA0OCcpO1xuICAgIGNvbnN0IHRyYWNrID0gZG9jLmNyZWF0ZUVsZW1lbnROUyhTVkdfTlMsICdjaXJjbGUnKTtcbiAgICB0cmFjay5zZXRBdHRyaWJ1dGUoJ2NsYXNzJywgJ3RyYWNrJyk7XG4gICAgdHJhY2suc2V0QXR0cmlidXRlKCdjeCcsICcyNCcpO1xuICAgIHRyYWNrLnNldEF0dHJpYnV0ZSgnY3knLCAnMjQnKTtcbiAgICB0cmFjay5zZXRBdHRyaWJ1dGUoJ3InLCBTdHJpbmcoUklOR19SKSk7XG4gICAgdGhpcy5wcm9nID0gZG9jLmNyZWF0ZUVsZW1lbnROUyhTVkdfTlMsICdjaXJjbGUnKTtcbiAgICB0aGlzLnByb2cuc2V0QXR0cmlidXRlKCdjbGFzcycsICdwcm9nJyk7XG4gICAgdGhpcy5wcm9nLnNldEF0dHJpYnV0ZSgnY3gnLCAnMjQnKTtcbiAgICB0aGlzLnByb2cuc2V0QXR0cmlidXRlKCdjeScsICcyNCcpO1xuICAgIHRoaXMucHJvZy5zZXRBdHRyaWJ1dGUoJ3InLCBTdHJpbmcoUklOR19SKSk7XG4gICAgcmluZy5hcHBlbmQodHJhY2ssIHRoaXMucHJvZyk7XG5cbiAgICB0aGlzLmdseXBoID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICB0aGlzLmdseXBoLmNsYXNzTmFtZSA9ICdnbHlwaCc7XG4gICAgdGhpcy5jb3VudCA9IGRvYy5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgdGhpcy5jb3VudC5jbGFzc05hbWUgPSAnY291bnQnO1xuICAgIGNvbnN0IGRvdCA9IGRvYy5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgZG90LmNsYXNzTmFtZSA9ICdkb3QnO1xuICAgIHRoaXMuYmFsbC5hcHBlbmQocmluZywgdGhpcy5nbHlwaCwgdGhpcy5jb3VudCwgZG90KTtcblxuICAgIHRoaXMud3JhcC5hcHBlbmQoY2FyZCwgdGhpcy5iYWxsKTtcbiAgICByb290LmFwcGVuZENoaWxkKHRoaXMud3JhcCk7XG4gICAgZG9jLmRvY3VtZW50RWxlbWVudC5hcHBlbmRDaGlsZCh0aGlzLmhvc3QpO1xuICAgIHRoaXMucmVuZGVyKCk7XG4gIH1cblxuICB1cGRhdGUocGF0Y2g6IFBhcnRpYWw8V2lkZ2V0U3RhdGU+KTogdm9pZCB7XG4gICAgdGhpcy5zdGF0ZSA9IHsgLi4udGhpcy5zdGF0ZSwgLi4ucGF0Y2ggfTtcbiAgICB0aGlzLnJlbmRlcigpO1xuICB9XG5cbiAgZGVzdHJveSgpOiB2b2lkIHtcbiAgICB0aGlzLmhvc3QucmVtb3ZlKCk7XG4gIH1cblxuICBwcml2YXRlIHJlbmRlcigpOiB2b2lkIHtcbiAgICBjb25zdCBzID0gdGhpcy5zdGF0ZTtcbiAgICBjb25zdCB0cmFuc2xhdGVkID0gcy5zdGF0dXMgPT09ICd0cmFuc2xhdGluZycgfHwgcy5zdGF0dXMgPT09ICdkb25lJztcbiAgICB0aGlzLndyYXAuZGF0YXNldC5zdGF0dXMgPSBzLnN0YXR1cztcbiAgICB0aGlzLndyYXAuZGF0YXNldC5wb3MgPSBzLnBvc2l0aW9uO1xuICAgIHRoaXMucHJpbWFyeS50ZXh0Q29udGVudCA9IHRyYW5zbGF0ZWQgPyAnXHU2NjNFXHU3OTNBXHU1MzlGXHU2NTg3JyA6ICdcdTdGRkJcdThCRDFcdTY3MkNcdTk4NzUnO1xuICAgIHRoaXMuYmFsbC5zZXRBdHRyaWJ1dGUoJ2FyaWEtbGFiZWwnLCB0cmFuc2xhdGVkID8gJ1x1NjYzRVx1NzkzQVx1NTM5Rlx1NjU4NycgOiAnXHU3RkZCXHU4QkQxXHU2NzJDXHU5ODc1Jyk7XG4gICAgdGhpcy5nbHlwaC50ZXh0Q29udGVudCA9IHMuc3RhdHVzID09PSAnZG9uZScgPyAnXHUyNzEzJyA6ICdcdThCRDEnO1xuICAgIHRoaXMuY291bnQudGV4dENvbnRlbnQgPSBgJHtzLmRvbmV9LyR7cy50b3RhbH1gO1xuICAgIGNvbnN0IHByb2dyZXNzID0gcy50b3RhbCA+IDAgPyBNYXRoLm1pbigxLCBzLmRvbmUgLyBzLnRvdGFsKSA6IDA7XG4gICAgdGhpcy5wcm9nLnN0eWxlLnN0cm9rZURhc2hhcnJheSA9IFN0cmluZyhSSU5HX0MpO1xuICAgIHRoaXMucHJvZy5zdHlsZS5zdHJva2VEYXNob2Zmc2V0ID0gU3RyaW5nKFJJTkdfQyAqICgxIC0gcHJvZ3Jlc3MpKTtcbiAgICBmb3IgKGNvbnN0IGIgb2YgdGhpcy5zZWdCdXR0b25zKSBiLmNsYXNzTGlzdC50b2dnbGUoJ29uJywgYi5kYXRhc2V0Lm1vZGUgPT09IHMubW9kZSk7XG4gICAgdGhpcy5hbHdheXMuY2hlY2tlZCA9IHMuYWx3YXlzVHJhbnNsYXRlO1xuICAgIHRoaXMubXNnLnRleHRDb250ZW50ID0gcy5tZXNzYWdlO1xuICB9XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBEaXNwbGF5TW9kZSwgUHVibGljU2V0dGluZ3MsIFRyYW5zbGF0ZUl0ZW0sIFRyYW5zbGF0ZVJlc3BvbnNlIH0gZnJvbSAnLi4vc2hhcmVkL3R5cGVzLnRzJztcbmltcG9ydCB7IHBsYW5CYXRjaGVzIH0gZnJvbSAnLi9iYXRjaGVyLnRzJztcbmltcG9ydCB7IGV4dHJhY3RVbml0cywgcHJpb3JpdGl6ZVVuaXRzLCB0eXBlIFVuaXQgfSBmcm9tICcuL2V4dHJhY3QudHMnO1xuaW1wb3J0IHsgSW5qZWN0b3IgfSBmcm9tICcuL2luamVjdC50cyc7XG5pbXBvcnQgeyBjcmVhdGVEb21PYnNlcnZlciwgdHlwZSBEb21PYnNlcnZlciB9IGZyb20gJy4vb2JzZXJ2ZXIudHMnO1xuaW1wb3J0IHsgV2lkZ2V0LCB0eXBlIFdpZGdldFN0YXR1cyB9IGZyb20gJy4vd2lkZ2V0LnRzJztcblxudHlwZSBQYWdlU3RhdHVzID0gV2lkZ2V0U3RhdHVzO1xuXG5jb25zdCBERUZBVUxUX1BVQkxJQzogUHVibGljU2V0dGluZ3MgPSB7XG4gIG1vZGVsOiAnJyxcbiAgcmVhc29uaW5nRWZmb3J0OiAnbWF4JyxcbiAgZGlzcGxheU1vZGU6ICdiaWxpbmd1YWwnLFxuICBhbHdheXNUcmFuc2xhdGVIb3N0czogW10sXG4gIGRpc2FibGVkSG9zdHM6IFtdLFxuICB3aWRnZXRQb3NpdGlvbjogJ2JvdHRvbS1yaWdodCcsXG4gIGhhc0FwaUtleTogZmFsc2UsXG59O1xuXG5jbGFzcyBQYWdlVHJhbnNsYXRvciB7XG4gIHByaXZhdGUgc2V0dGluZ3M6IFB1YmxpY1NldHRpbmdzID0gREVGQVVMVF9QVUJMSUM7XG4gIHByaXZhdGUgc3RhdHVzOiBQYWdlU3RhdHVzID0gJ2lkbGUnO1xuICBwcml2YXRlIG1lc3NhZ2UgPSAnJztcbiAgcHJpdmF0ZSBpbmplY3RvcjogSW5qZWN0b3I7XG4gIHByaXZhdGUgd2lkZ2V0OiBXaWRnZXQgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBvYnNlcnZlcjogRG9tT2JzZXJ2ZXIgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSB1bml0cyA9IG5ldyBNYXA8c3RyaW5nLCBVbml0PigpO1xuICBwcml2YXRlIGRvbmVJZHMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgcHJpdmF0ZSBuZXh0SWQgPSAxO1xuICBwcml2YXRlIHVybCA9IGxvY2F0aW9uLmhyZWY7XG5cbiAgcHJpdmF0ZSBkb2M6IERvY3VtZW50O1xuXG4gIGNvbnN0cnVjdG9yKGRvYzogRG9jdW1lbnQpIHtcbiAgICB0aGlzLmRvYyA9IGRvYztcbiAgICB0aGlzLmluamVjdG9yID0gbmV3IEluamVjdG9yKGRvYyk7XG4gIH1cblxuICBhc3luYyBpbml0KCk6IFByb21pc2U8dm9pZD4ge1xuICAgIHRoaXMuc2V0dGluZ3MgPSBhd2FpdCB0aGlzLnJlYWRTZXR0aW5ncygpO1xuICAgIGNvbnN0IGhvc3QgPSBsb2NhdGlvbi5ob3N0bmFtZTtcbiAgICBpZiAodGhpcy5zZXR0aW5ncy5kaXNhYmxlZEhvc3RzLmluY2x1ZGVzKGhvc3QpKSByZXR1cm47XG5cbiAgICB0aGlzLndpZGdldCA9IG5ldyBXaWRnZXQodGhpcy5kb2MsIHtcbiAgICAgIG9uVG9nZ2xlOiAoKSA9PiB2b2lkIHRoaXMudG9nZ2xlKCksXG4gICAgICBvbk1vZGVDaGFuZ2U6IChtb2RlKSA9PiB2b2lkIHRoaXMuc2V0TW9kZShtb2RlKSxcbiAgICAgIG9uQWx3YXlzVHJhbnNsYXRlQ2hhbmdlOiAob24pID0+IHZvaWQgdGhpcy5zZXRBbHdheXNUcmFuc2xhdGUob24pLFxuICAgICAgb25PcGVuU2V0dGluZ3M6ICgpID0+IHZvaWQgdGhpcy5zZW5kKHsgdHlwZTogJ29wZW4tb3B0aW9ucycgfSksXG4gICAgfSk7XG4gICAgdGhpcy5pbmplY3Rvci5hcHBseURpc3BsYXlNb2RlKHRoaXMuc2V0dGluZ3MuZGlzcGxheU1vZGUpO1xuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuXG4gICAgY2hyb21lLnJ1bnRpbWUub25NZXNzYWdlLmFkZExpc3RlbmVyKChtc2c6IHsgdHlwZT86IHN0cmluZyB9KSA9PiB7XG4gICAgICBpZiAobXNnPy50eXBlID09PSAndG9nZ2xlJykgdm9pZCB0aGlzLnRvZ2dsZSgpO1xuICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICB9KTtcbiAgICB0aGlzLmRvYy5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIChlKSA9PiB0aGlzLm9uQ2xpY2soZSksIHRydWUpO1xuICAgIHRoaXMud2F0Y2hOYXZpZ2F0aW9uKCk7XG5cbiAgICBpZiAodGhpcy5zZXR0aW5ncy5hbHdheXNUcmFuc2xhdGVIb3N0cy5pbmNsdWRlcyhob3N0KSkgdm9pZCB0aGlzLnN0YXJ0KCk7XG4gIH1cblxuICBhc3luYyBzdGFydCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAodGhpcy5zdGF0dXMgPT09ICd0cmFuc2xhdGluZycpIHJldHVybjtcbiAgICBjb25zdCB7IHVuaXRzLCB0cnVuY2F0ZWQgfSA9IGV4dHJhY3RVbml0cyh0aGlzLmRvYy5ib2R5KTtcbiAgICBpZiAoIXVuaXRzLmxlbmd0aCkge1xuICAgICAgdGhpcy5zdGF0dXMgPSAnZXJyb3InO1xuICAgICAgdGhpcy5tZXNzYWdlID0gJ1x1NkI2NFx1OTg3NVx1OTc2Mlx1NkNBMVx1NjcwOVx1NTNFRlx1N0ZGQlx1OEJEMVx1NzY4NFx1NTkxNlx1NjU4N1x1NTE4NVx1NUJCOSc7XG4gICAgICB0aGlzLnN5bmNXaWRnZXQoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgdGhpcy51bml0cyA9IG5ldyBNYXAodW5pdHMubWFwKCh1KSA9PiBbdS5pZCwgdV0pKTtcbiAgICB0aGlzLmRvbmVJZHMuY2xlYXIoKTtcbiAgICB0aGlzLm5leHRJZCA9IHVuaXRzLmxlbmd0aCArIDE7XG4gICAgdGhpcy5zdGF0dXMgPSAndHJhbnNsYXRpbmcnO1xuICAgIHRoaXMubWVzc2FnZSA9IHRydW5jYXRlZCA/IGBcdTY3MkNcdTk4NzVcdTUxODVcdTVCQjlcdThGQzdcdTU5MUFcdUZGMENcdTRFQzVcdTdGRkJcdThCRDFcdTUyNEQgJHt1bml0cy5sZW5ndGh9IFx1NkJCNWAgOiAnJztcbiAgICBmb3IgKGNvbnN0IHVuaXQgb2YgdW5pdHMpIHRoaXMuaW5qZWN0b3IuYWRkUGxhY2Vob2xkZXIodW5pdCk7XG4gICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gICAgdGhpcy5zdGFydE9ic2VydmVyKCk7XG4gICAgYXdhaXQgdGhpcy50cmFuc2xhdGVVbml0cyhwcmlvcml0aXplVW5pdHModW5pdHMsIHdpbmRvdy5pbm5lckhlaWdodCkpO1xuICAgIGlmICh0aGlzLnN0YXR1cyA9PT0gJ3RyYW5zbGF0aW5nJykgdGhpcy5zdGF0dXMgPSAnZG9uZSc7XG4gICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gIH1cblxuICBzdG9wKCk6IHZvaWQge1xuICAgIHRoaXMub2JzZXJ2ZXI/LmRpc2Nvbm5lY3QoKTtcbiAgICB0aGlzLm9ic2VydmVyID0gbnVsbDtcbiAgICB0aGlzLmluamVjdG9yLnJlbW92ZUFsbCgpO1xuICAgIHRoaXMudW5pdHMuY2xlYXIoKTtcbiAgICB0aGlzLmRvbmVJZHMuY2xlYXIoKTtcbiAgICB0aGlzLnN0YXR1cyA9ICdpZGxlJztcbiAgICB0aGlzLm1lc3NhZ2UgPSAnJztcbiAgICB0aGlzLnN5bmNXaWRnZXQoKTtcbiAgfVxuXG4gIGFzeW5jIHRvZ2dsZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAodGhpcy5zdGF0dXMgPT09ICd0cmFuc2xhdGluZycgfHwgdGhpcy5zdGF0dXMgPT09ICdkb25lJykgdGhpcy5zdG9wKCk7XG4gICAgZWxzZSBhd2FpdCB0aGlzLnN0YXJ0KCk7XG4gIH1cblxuICBhc3luYyBzZXRNb2RlKG1vZGU6IERpc3BsYXlNb2RlKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgdGhpcy5zZXR0aW5ncy5kaXNwbGF5TW9kZSA9IG1vZGU7XG4gICAgdGhpcy5pbmplY3Rvci5hcHBseURpc3BsYXlNb2RlKG1vZGUpO1xuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuICAgIGF3YWl0IHRoaXMuc2VuZCh7IHR5cGU6ICdzZXQtZGlzcGxheS1tb2RlJywgbW9kZSB9KTtcbiAgfVxuXG4gIGFzeW5jIHNldEFsd2F5c1RyYW5zbGF0ZShvbjogYm9vbGVhbik6IFByb21pc2U8dm9pZD4ge1xuICAgIGNvbnN0IGhvc3QgPSBsb2NhdGlvbi5ob3N0bmFtZTtcbiAgICBjb25zdCBzZXQgPSBuZXcgU2V0KHRoaXMuc2V0dGluZ3MuYWx3YXlzVHJhbnNsYXRlSG9zdHMpO1xuICAgIGlmIChvbikgc2V0LmFkZChob3N0KTtcbiAgICBlbHNlIHNldC5kZWxldGUoaG9zdCk7XG4gICAgdGhpcy5zZXR0aW5ncy5hbHdheXNUcmFuc2xhdGVIb3N0cyA9IFsuLi5zZXRdO1xuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuICAgIGF3YWl0IHRoaXMuc2VuZCh7IHR5cGU6ICdzZXQtYWx3YXlzLXRyYW5zbGF0ZScsIGhvc3QsIG9uIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyB0cmFuc2xhdGVVbml0cyh1bml0czogVW5pdFtdKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgaXRlbXM6IFRyYW5zbGF0ZUl0ZW1bXSA9IFtdO1xuICAgIGZvciAoY29uc3QgdW5pdCBvZiB1bml0cykgdW5pdC5zZWdtZW50cy5mb3JFYWNoKCh0ZXh0LCBpKSA9PiBpdGVtcy5wdXNoKHsgaWQ6IGAke3VuaXQuaWR9OiR7aX1gLCB0ZXh0IH0pKTtcbiAgICBjb25zdCBiYXRjaGVzID0gcGxhbkJhdGNoZXMoaXRlbXMpO1xuICAgIGNvbnN0IGNvbGxlY3RlZCA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmdbXT4oKTtcbiAgICBjb25zdCBlcnJvcnMgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nPigpO1xuICAgIGNvbnN0IGZhdGFsczogc3RyaW5nW10gPSBbXTtcblxuICAgIGF3YWl0IFByb21pc2UuYWxsKFxuICAgICAgYmF0Y2hlcy5tYXAoYXN5bmMgKGJhdGNoKSA9PiB7XG4gICAgICAgIGNvbnN0IHJlcyA9IGF3YWl0IHRoaXMucmVxdWVzdChiYXRjaCk7XG4gICAgICAgIGlmICghcmVzLm9rKSB7XG4gICAgICAgICAgZmF0YWxzLnB1c2gocmVzLmVycm9yLm1lc3NhZ2UpO1xuICAgICAgICAgIHJldHVybjtcbiAgICAgICAgfVxuICAgICAgICBmb3IgKGNvbnN0IHIgb2YgcmVzLnJlc3VsdHMpIHtcbiAgICAgICAgICBjb25zdCBbdWlkLCBpZHhdID0gci5pZC5zcGxpdCgnOicpO1xuICAgICAgICAgIGNvbnN0IGFyciA9IGNvbGxlY3RlZC5nZXQodWlkISkgPz8gW107XG4gICAgICAgICAgYXJyW051bWJlcihpZHgpXSA9IHIudGV4dDtcbiAgICAgICAgICBjb2xsZWN0ZWQuc2V0KHVpZCEsIGFycik7XG4gICAgICAgIH1cbiAgICAgICAgZm9yIChjb25zdCBmIG9mIHJlcy5mYWlsZWQpIHtcbiAgICAgICAgICBjb25zdCB1aWQgPSBmLmlkLnNwbGl0KCc6JylbMF0hO1xuICAgICAgICAgIGlmICghZXJyb3JzLmhhcyh1aWQpKSBlcnJvcnMuc2V0KHVpZCwgZi5lcnJvci5tZXNzYWdlKTtcbiAgICAgICAgfVxuICAgICAgfSksXG4gICAgKTtcblxuICAgIGZvciAoY29uc3QgdW5pdCBvZiB1bml0cykge1xuICAgICAgY29uc3QgcGFydHMgPSBjb2xsZWN0ZWQuZ2V0KHVuaXQuaWQpO1xuICAgICAgaWYgKGZhdGFscy5sZW5ndGgpIHtcbiAgICAgICAgdGhpcy5pbmplY3Rvci5zZXRFcnJvcih1bml0LmlkLCBgJHtmYXRhbHNbMF19IFx1MDBCNyBcdTcwQjlcdTUxRkJcdTkxQ0RcdThCRDVgKTtcbiAgICAgIH0gZWxzZSBpZiAoZXJyb3JzLmhhcyh1bml0LmlkKSB8fCAhcGFydHMgfHwgcGFydHMuc29tZSgocCkgPT4gcCA9PT0gdW5kZWZpbmVkKSkge1xuICAgICAgICB0aGlzLmluamVjdG9yLnNldEVycm9yKHVuaXQuaWQsIGAke2Vycm9ycy5nZXQodW5pdC5pZCkgPz8gJ1x1N0ZGQlx1OEJEMVx1NTkzMVx1OEQyNSd9IFx1MDBCNyBcdTcwQjlcdTUxRkJcdTkxQ0RcdThCRDVgKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMuaW5qZWN0b3Iuc2V0VHJhbnNsYXRpb24odW5pdC5pZCwgcGFydHMuam9pbignXFxuJykpO1xuICAgICAgICB0aGlzLmRvbmVJZHMuYWRkKHVuaXQuaWQpO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAoZmF0YWxzLmxlbmd0aCkge1xuICAgICAgdGhpcy5zdGF0dXMgPSAnZXJyb3InO1xuICAgICAgdGhpcy5tZXNzYWdlID0gZmF0YWxzWzBdITtcbiAgICB9XG4gICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHJlcXVlc3QoaXRlbXM6IFRyYW5zbGF0ZUl0ZW1bXSk6IFByb21pc2U8VHJhbnNsYXRlUmVzcG9uc2U+IHtcbiAgICBmb3IgKGxldCBhdHRlbXB0ID0gMDsgYXR0ZW1wdCA8IDI7IGF0dGVtcHQrKykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgcmVzID0gKGF3YWl0IGNocm9tZS5ydW50aW1lLnNlbmRNZXNzYWdlKHsgdHlwZTogJ3RyYW5zbGF0ZScsIGl0ZW1zIH0pKSBhcyBUcmFuc2xhdGVSZXNwb25zZSB8IHVuZGVmaW5lZDtcbiAgICAgICAgaWYgKHJlcykgcmV0dXJuIHJlcztcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvLyBcdTU0MEVcdTUzRjBcdTg4QUJcdTU2REVcdTY1MzZcdTYyMTZcdTYyNjlcdTVDNTVcdTkxQ0RcdThGN0RcdUZGMUFcdTkxQ0RcdThCRDVcdTRFMDBcdTZCMjFcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBlcnJvcjogeyBjb2RlOiAnbmV0d29yaycsIG1lc3NhZ2U6ICdcdTYyNjlcdTVDNTVcdTU0MEVcdTUzRjBcdTY1RTBcdTU0Q0RcdTVFOTRcdUZGMENcdThCRjdcdTUyMzdcdTY1QjBcdTk4NzVcdTk3NjInIH0gfTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgcmVhZFNldHRpbmdzKCk6IFByb21pc2U8UHVibGljU2V0dGluZ3M+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcmVzID0gKGF3YWl0IGNocm9tZS5ydW50aW1lLnNlbmRNZXNzYWdlKHsgdHlwZTogJ2dldC1wdWJsaWMtc2V0dGluZ3MnIH0pKSBhcyBQdWJsaWNTZXR0aW5ncyB8IHVuZGVmaW5lZDtcbiAgICAgIGlmIChyZXMpIHJldHVybiB7IC4uLkRFRkFVTFRfUFVCTElDLCAuLi5yZXMgfTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIFx1NjI2OVx1NUM1NVx1NEUwQVx1NEUwQlx1NjU4N1x1NTkzMVx1NjU0OFx1RkYxQVx1NzUyOFx1OUVEOFx1OEJBNFx1NTAzQ1xuICAgIH1cbiAgICByZXR1cm4gREVGQVVMVF9QVUJMSUM7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHNlbmQobXNnOiB7IHR5cGU6IHN0cmluZzsgW2tleTogc3RyaW5nXTogdW5rbm93biB9KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGNocm9tZS5ydW50aW1lLnNlbmRNZXNzYWdlKG1zZyk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBcdTVGRkRcdTc1NjVcdUZGMUFcdThCQkVcdTdGNkVcdTRGRERcdTVCNThcdTU5MzFcdThEMjVcdTRFMERcdTVGNzFcdTU0Q0RcdTVGNTNcdTUyNERcdTk4NzVcdTk3NjJcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHN0YXJ0T2JzZXJ2ZXIoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMub2JzZXJ2ZXIpIHJldHVybjtcbiAgICB0aGlzLm9ic2VydmVyID0gY3JlYXRlRG9tT2JzZXJ2ZXIoXG4gICAgICB0aGlzLmRvYy5ib2R5LFxuICAgICAgeyBvbkFkZGVkOiAobm9kZXMpID0+IHRoaXMub25Ob2Rlc0FkZGVkKG5vZGVzKSwgb25UZXh0Q2hhbmdlZDogKG5vZGUpID0+IHRoaXMub25UZXh0Q2hhbmdlZChub2RlKSB9LFxuICAgICAgKG5vZGUpID0+IHRoaXMuaXNPd25Ob2RlKG5vZGUpLFxuICAgICk7XG4gIH1cblxuICBwcml2YXRlIG9uTm9kZXNBZGRlZChub2RlczogTm9kZVtdKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc3RhdHVzICE9PSAndHJhbnNsYXRpbmcnICYmIHRoaXMuc3RhdHVzICE9PSAnZG9uZScpIHJldHVybjtcbiAgICBjb25zdCBmcmVzaDogVW5pdFtdID0gW107XG4gICAgZm9yIChjb25zdCBub2RlIG9mIG5vZGVzKSB7XG4gICAgICBjb25zdCBlbCA9IG5vZGUubm9kZVR5cGUgPT09IDEgPyAobm9kZSBhcyBFbGVtZW50KSA6IG5vZGUucGFyZW50RWxlbWVudDtcbiAgICAgIGlmICghZWwgfHwgdGhpcy5pc093bk5vZGUoZWwpKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHsgdW5pdHMgfSA9IGV4dHJhY3RVbml0cyhlbCwgeyBpZFN0YXJ0OiB0aGlzLm5leHRJZCB9KTtcbiAgICAgIGZvciAoY29uc3QgdW5pdCBvZiB1bml0cykge1xuICAgICAgICBpZiAodGhpcy51bml0cy5oYXModW5pdC5pZCkpIGNvbnRpbnVlO1xuICAgICAgICB0aGlzLnVuaXRzLnNldCh1bml0LmlkLCB1bml0KTtcbiAgICAgICAgZnJlc2gucHVzaCh1bml0KTtcbiAgICAgIH1cbiAgICAgIHRoaXMubmV4dElkICs9IHVuaXRzLmxlbmd0aDtcbiAgICB9XG4gICAgaWYgKCFmcmVzaC5sZW5ndGgpIHJldHVybjtcbiAgICBmb3IgKGNvbnN0IHVuaXQgb2YgZnJlc2gpIHRoaXMuaW5qZWN0b3IuYWRkUGxhY2Vob2xkZXIodW5pdCk7XG4gICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gICAgdm9pZCB0aGlzLnRyYW5zbGF0ZVVuaXRzKHByaW9yaXRpemVVbml0cyhmcmVzaCwgd2luZG93LmlubmVySGVpZ2h0KSk7XG4gIH1cblxuICBwcml2YXRlIG9uVGV4dENoYW5nZWQobm9kZTogVGV4dCk6IHZvaWQge1xuICAgIGlmICh0aGlzLnN0YXR1cyAhPT0gJ3RyYW5zbGF0aW5nJyAmJiB0aGlzLnN0YXR1cyAhPT0gJ2RvbmUnKSByZXR1cm47XG4gICAgY29uc3Qgb3duZXIgPSBbLi4udGhpcy51bml0cy52YWx1ZXMoKV0uZmluZCgodSkgPT4gdS5lbC5jb250YWlucyhub2RlKSk7XG4gICAgaWYgKCFvd25lcikgcmV0dXJuO1xuICAgIGNvbnN0IHsgdW5pdHMgfSA9IGV4dHJhY3RVbml0cyhvd25lci5lbCwgeyBpZFN0YXJ0OiAxLCBpZ25vcmVNYXJrczogdHJ1ZSB9KTtcbiAgICBjb25zdCBmcmVzaCA9IHVuaXRzWzBdO1xuICAgIGlmICghZnJlc2ggfHwgZnJlc2guc2VnbWVudHMuam9pbignXFxuJykgPT09IG93bmVyLnNlZ21lbnRzLmpvaW4oJ1xcbicpKSByZXR1cm47XG4gICAgZnJlc2guaWQgPSBvd25lci5pZDtcbiAgICB0aGlzLnVuaXRzLnNldChvd25lci5pZCwgZnJlc2gpO1xuICAgIHRoaXMuaW5qZWN0b3Iuc2V0UGVuZGluZyhvd25lci5pZCk7XG4gICAgdm9pZCB0aGlzLnRyYW5zbGF0ZVVuaXRzKFtmcmVzaF0pO1xuICB9XG5cbiAgcHJpdmF0ZSBvbkNsaWNrKGU6IEV2ZW50KTogdm9pZCB7XG4gICAgY29uc3QgdGFyZ2V0ID0gZS50YXJnZXQgYXMgRWxlbWVudCB8IG51bGw7XG4gICAgY29uc3QgYmxvY2sgPSB0YXJnZXQ/LmNsb3Nlc3Q/LignLmJ0LXRyYW5zW2RhdGEtYnQtc3RhdGU9XCJlcnJvclwiXScpIGFzIEhUTUxFbGVtZW50IHwgbnVsbDtcbiAgICBpZiAoIWJsb2NrKSByZXR1cm47XG4gICAgY29uc3QgdWlkID0gYmxvY2suZGF0YXNldC5idEZvcjtcbiAgICBjb25zdCB1bml0ID0gdWlkID8gdGhpcy51bml0cy5nZXQodWlkKSA6IHVuZGVmaW5lZDtcbiAgICBpZiAoIXVuaXQpIHJldHVybjtcbiAgICB0aGlzLmluamVjdG9yLnNldFBlbmRpbmcodW5pdC5pZCk7XG4gICAgdm9pZCB0aGlzLnRyYW5zbGF0ZVVuaXRzKFt1bml0XSk7XG4gIH1cblxuICBwcml2YXRlIGlzT3duTm9kZShub2RlOiBOb2RlKTogYm9vbGVhbiB7XG4gICAgY29uc3QgZWwgPSBub2RlLm5vZGVUeXBlID09PSAxID8gKG5vZGUgYXMgRWxlbWVudCkgOiBub2RlLnBhcmVudEVsZW1lbnQ7XG4gICAgaWYgKCFlbCkgcmV0dXJuIGZhbHNlO1xuICAgIHJldHVybiBCb29sZWFuKGVsLmNsb3Nlc3QoJy5idC10cmFucywgLmJ0LXdyYXAsIC5idC1vcmlnLCAjYnQtd2lkZ2V0LWhvc3QnKSk7XG4gIH1cblxuICBwcml2YXRlIHdhdGNoTmF2aWdhdGlvbigpOiB2b2lkIHtcbiAgICBjb25zdCBuYXYgPSAod2luZG93IGFzIHVua25vd24gYXMgeyBuYXZpZ2F0aW9uPzogeyBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgY2I6ICgpID0+IHZvaWQpOiB2b2lkIH0gfSkubmF2aWdhdGlvbjtcbiAgICBpZiAobmF2Py5hZGRFdmVudExpc3RlbmVyKSBuYXYuYWRkRXZlbnRMaXN0ZW5lcignbmF2aWdhdGUnLCAoKSA9PiB0aGlzLm9uVXJsQ2hhbmdlKCkpO1xuICAgIHNldEludGVydmFsKCgpID0+IHRoaXMub25VcmxDaGFuZ2UoKSwgNTAwKTtcbiAgfVxuXG4gIHByaXZhdGUgb25VcmxDaGFuZ2UoKTogdm9pZCB7XG4gICAgY29uc3Qga2V5ID0gYCR7bG9jYXRpb24ub3JpZ2lufSR7bG9jYXRpb24ucGF0aG5hbWV9JHtsb2NhdGlvbi5zZWFyY2h9YDtcbiAgICBpZiAoa2V5ID09PSB0aGlzLnVybCkgcmV0dXJuO1xuICAgIHRoaXMudXJsID0ga2V5O1xuICAgIGlmICh0aGlzLnN0YXR1cyA9PT0gJ3RyYW5zbGF0aW5nJyB8fCB0aGlzLnN0YXR1cyA9PT0gJ2RvbmUnKSB7XG4gICAgICB0aGlzLnN0b3AoKTtcbiAgICAgIHZvaWQgdGhpcy5zdGFydCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnN5bmNXaWRnZXQoKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHN5bmNXaWRnZXQoKTogdm9pZCB7XG4gICAgdGhpcy53aWRnZXQ/LnVwZGF0ZSh7XG4gICAgICBzdGF0dXM6IHRoaXMuc3RhdHVzLFxuICAgICAgZG9uZTogdGhpcy5kb25lSWRzLnNpemUsXG4gICAgICB0b3RhbDogdGhpcy51bml0cy5zaXplLFxuICAgICAgbW9kZTogdGhpcy5zZXR0aW5ncy5kaXNwbGF5TW9kZSxcbiAgICAgIGFsd2F5c1RyYW5zbGF0ZTogdGhpcy5zZXR0aW5ncy5hbHdheXNUcmFuc2xhdGVIb3N0cy5pbmNsdWRlcyhsb2NhdGlvbi5ob3N0bmFtZSksXG4gICAgICBwb3NpdGlvbjogdGhpcy5zZXR0aW5ncy53aWRnZXRQb3NpdGlvbixcbiAgICAgIG1lc3NhZ2U6IHRoaXMubWVzc2FnZSxcbiAgICB9KTtcbiAgfVxufVxuXG5jb25zdCBnbG9iYWxSZWYgPSB3aW5kb3cgYXMgdW5rbm93biBhcyB7IF9fYnRUcmFuc2xhdG9yPzogUGFnZVRyYW5zbGF0b3IgfTtcbmlmICghZ2xvYmFsUmVmLl9fYnRUcmFuc2xhdG9yKSB7XG4gIGdsb2JhbFJlZi5fX2J0VHJhbnNsYXRvciA9IG5ldyBQYWdlVHJhbnNsYXRvcihkb2N1bWVudCk7XG4gIHZvaWQgZ2xvYmFsUmVmLl9fYnRUcmFuc2xhdG9yLmluaXQoKTtcbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7OztBQWdCTyxNQUFNLFNBQVM7QUFBQSxJQUNwQixpQkFBaUI7QUFBQSxJQUNqQixpQkFBaUI7QUFBQSxJQUNqQixZQUFZO0FBQUEsSUFDWixZQUFZO0FBQUEsSUFDWixpQkFBaUI7QUFBQSxJQUNqQixpQkFBaUI7QUFBQSxJQUNqQixpQkFBaUI7QUFBQSxJQUNqQixrQkFBa0I7QUFBQSxJQUNsQixhQUFhO0FBQUEsSUFDYixZQUFZO0FBQUEsSUFDWixXQUFXLENBQUMsS0FBTSxLQUFNLEdBQUk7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
