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
    heading: 0.9,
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
      block.dataset.btLevel = unit.el.tagName;
      block.dataset.btTheme = this.themeFor(unit.el);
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
    themeFor(host) {
      const win = this.doc.defaultView;
      if (!win) return "light";
      let el = host;
      while (el) {
        const match = win.getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
        if (match) {
          const parts = match[1].split(",").map((s) => parseFloat(s));
          const alpha = parts.length > 3 ? parts[3] : 1;
          if (alpha > 0.5) {
            const luminance = (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255;
            return luminance < 0.4 ? "dark" : "light";
          }
        }
        el = el.parentElement;
      }
      return "light";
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL3NoYXJlZC9jb25zdGFudHMudHMiLCAiLi4vc3JjL2NvbnRlbnQvYmF0Y2hlci50cyIsICIuLi9zcmMvc2hhcmVkL2xhbmcudHMiLCAiLi4vc3JjL2NvbnRlbnQvZXh0cmFjdC50cyIsICIuLi9zcmMvY29udGVudC9pbmplY3QudHMiLCAiLi4vc3JjL2NvbnRlbnQvb2JzZXJ2ZXIudHMiLCAiLi4vc3JjL2NvbnRlbnQvd2lkZ2V0LnRzIiwgIi4uL3NyYy9jb250ZW50L2luZGV4LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgdHlwZSB7IFNldHRpbmdzIH0gZnJvbSAnLi90eXBlcy50cyc7XG5cbmV4cG9ydCBjb25zdCBUQVJHRVRfTEFORyA9ICd6aC1DTic7XG5cbmV4cG9ydCBjb25zdCBERUZBVUxUX1NFVFRJTkdTOiBTZXR0aW5ncyA9IHtcbiAgYXBpS2V5OiAnJyxcbiAgYmFzZVVybDogJ2h0dHBzOi8vYXBpLm1pbmltYXhpLmNvbS92MScsXG4gIG1vZGVsOiAnTWluaU1heC1NMy4xLUZsYXNoJyxcbiAgcmVhc29uaW5nRWZmb3J0OiAnbWF4JyxcbiAgZGlzcGxheU1vZGU6ICdiaWxpbmd1YWwnLFxuICBhbHdheXNUcmFuc2xhdGVIb3N0czogW10sXG4gIGRpc2FibGVkSG9zdHM6IFtdLFxuICB3aWRnZXRQb3NpdGlvbjogJ2JvdHRvbS1yaWdodCcsXG4gIGhhc0FwaUtleTogZmFsc2UsXG59O1xuXG5leHBvcnQgY29uc3QgTElNSVRTID0ge1xuICBmaXJzdEJhdGNoSXRlbXM6IDMsXG4gIGZpcnN0QmF0Y2hDaGFyczogMzAwLFxuICBiYXRjaEl0ZW1zOiAyMCxcbiAgYmF0Y2hDaGFyczogMjAwMCxcbiAgbWF4VW5pdHNQZXJQYWdlOiAzMDAsXG4gIG1heFNlZ21lbnRDaGFyczogMTAwMCxcbiAgY2FjaGVNYXhFbnRyaWVzOiA1MDAwLFxuICByZXF1ZXN0VGltZW91dE1zOiAxODBfMDAwLFxuICBjb25jdXJyZW5jeTogMixcbiAgbWF4UmV0cmllczogMyxcbiAgYmFja29mZk1zOiBbMTAwMCwgMjAwMCwgNDAwMF0sXG59IGFzIGNvbnN0O1xuXG5leHBvcnQgY29uc3QgU1lTVEVNX1BST01QVCA9IGBcdTRGNjBcdTY2MkZcdTRFMTNcdTRFMUFcdTc2ODRcdTRFMkRcdTY1ODdcdThCRDFcdTgwMDVcdTMwMDJcdTc1MjhcdTYyMzdcdTRGMUFcdTdFRDlcdTRGNjBcdTRFMDBcdTRFMkEgSlNPTiBcdTY1NzBcdTdFQzRcdUZGMENcdTY1NzBcdTdFQzRcdTZCQ0ZcdTRFMkFcdTUxNDNcdTdEMjBcdTY2MkZcdTRFMDBcdTZCQjVcdTVGODVcdTdGRkJcdThCRDFcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcblx1OEJGN1x1NjI4QVx1NkJDRlx1NEUyQVx1NTE0M1x1N0QyMFx1N0ZGQlx1OEJEMVx1NjIxMFx1N0I4MFx1NEY1M1x1NEUyRFx1NjU4N1x1RkYwOHpoLUNOXHVGRjA5XHUzMDAyXG5cdTg5QzRcdTUyMTlcdUZGMUFcbjEuIFx1NTNFQVx1OEY5M1x1NTFGQVx1NEUwMFx1NEUyQSBKU09OIFx1NjU3MFx1N0VDNFx1RkYwQ1x1NEUwRFx1ODk4MVx1OEY5M1x1NTFGQVx1NEVGQlx1NEY1NVx1ODlFM1x1OTFDQVx1MzAwMVx1NTI0RFx1NTQwRVx1N0YwMFx1NjIxNiBNYXJrZG93biBcdTRFRTNcdTc4MDFcdTU3NTdcdTMwMDJcbjIuIFx1OEY5M1x1NTFGQVx1NjU3MFx1N0VDNFx1NzY4NFx1NTE0M1x1N0QyMFx1NjU3MFx1OTFDRlx1NTQ4Q1x1OTg3QVx1NUU4Rlx1NUZDNVx1OTg3Qlx1NEUwRVx1OEY5M1x1NTE2NVx1NUI4Q1x1NTE2OFx1NEUwMFx1ODFGNFx1MzAwMlxuMy4gXHU0RkREXHU3NTU5XHU1MTZDXHU1M0Y4XHU1NDBEXHUzMDAxXHU0RUE3XHU1NEMxXHU1NDBEXHUzMDAxXHU1NzhCXHU1M0Y3XHUzMDAxXHU3RjI5XHU1MTk5XHU3Njg0XHU1MzlGXHU2NTg3XHVGRjA4XHU1OTgyIE5WSURJQVx1MzAwMUdQVVx1MzAwMVNMQVx1RkYwOVx1RkYxQlx1OTk5Nlx1NkIyMVx1NTFGQVx1NzNCMFx1NjVGNlx1NTNFRlx1NTE5OVx1NjIxMFx1MzAwQ1x1NTM5Rlx1NjU4N1x1RkYwOFx1NEUyRFx1NjU4N1x1RkYwOVx1MzAwRFx1RkYwQ1x1NTE3Nlx1NTQwRVx1NzUyOFx1NTM5Rlx1NjU4N1x1MzAwMlxuNC4gXHU2NTcwXHU1QjU3XHUzMDAxXHU2NUU1XHU2NzFGXHUzMDAxXHU5MUQxXHU5ODlEXHU2MzA5XHU0RTJEXHU2NTg3XHU0RTYwXHU2MEVGXHU0RTY2XHU1MTk5XHVGRjA4XHU1OTgyIDIwMjYgXHU1RTc0IDExIFx1NjcwOCAzMCBcdTY1RTVcdUZGMDlcdTMwMDJcbjUuIFx1NTM5Rlx1NjU4N1x1NURGMlx1NjYyRlx1NEUyRFx1NjU4N1x1NzY4NFx1NTE0M1x1N0QyMFx1NTM5Rlx1NjgzN1x1OEZENFx1NTZERVx1MzAwMmA7XG5cbmV4cG9ydCBjb25zdCBQUklDRVM6IFJlY29yZDxzdHJpbmcsIHsgaW5wdXQ6IG51bWJlcjsgb3V0cHV0OiBudW1iZXIgfT4gPSB7XG4gICdNaW5pTWF4LU0zLjEtRmxhc2gnOiB7IGlucHV0OiAxLjAsIG91dHB1dDogNC4wIH0sXG4gICdNaW5pTWF4LU0zJzogeyBpbnB1dDogMi4xLCBvdXRwdXQ6IDguNCB9LFxufTtcbiIsICJpbXBvcnQgeyBMSU1JVFMgfSBmcm9tICcuLi9zaGFyZWQvY29uc3RhbnRzLnRzJztcblxuZXhwb3J0IGZ1bmN0aW9uIHBsYW5CYXRjaGVzPFQgZXh0ZW5kcyB7IHRleHQ6IHN0cmluZyB9PihpdGVtczogVFtdKTogVFtdW10ge1xuICBjb25zdCBvdXQ6IFRbXVtdID0gW107XG4gIGxldCBjdXI6IFRbXSA9IFtdO1xuICBsZXQgY2hhcnMgPSAwO1xuICBsZXQgbWF4SXRlbXM6IG51bWJlciA9IExJTUlUUy5maXJzdEJhdGNoSXRlbXM7XG4gIGxldCBtYXhDaGFyczogbnVtYmVyID0gTElNSVRTLmZpcnN0QmF0Y2hDaGFycztcbiAgY29uc3QgZmx1c2ggPSAoKSA9PiB7XG4gICAgaWYgKCFjdXIubGVuZ3RoKSByZXR1cm47XG4gICAgb3V0LnB1c2goY3VyKTtcbiAgICBjdXIgPSBbXTtcbiAgICBjaGFycyA9IDA7XG4gICAgbWF4SXRlbXMgPSBMSU1JVFMuYmF0Y2hJdGVtcztcbiAgICBtYXhDaGFycyA9IExJTUlUUy5iYXRjaENoYXJzO1xuICB9O1xuICBmb3IgKGNvbnN0IGl0ZW0gb2YgaXRlbXMpIHtcbiAgICBpZiAoY3VyLmxlbmd0aCAmJiAoY3VyLmxlbmd0aCA+PSBtYXhJdGVtcyB8fCBjaGFycyArIGl0ZW0udGV4dC5sZW5ndGggPiBtYXhDaGFycykpIGZsdXNoKCk7XG4gICAgY3VyLnB1c2goaXRlbSk7XG4gICAgY2hhcnMgKz0gaXRlbS50ZXh0Lmxlbmd0aDtcbiAgfVxuICBmbHVzaCgpO1xuICByZXR1cm4gb3V0O1xufVxuIiwgImNvbnN0IEhBTl9SRSA9IC9bXFx1MzQwMC1cXHU0REJGXFx1NEUwMC1cXHU5RkZGXFx1RjkwMC1cXHVGQUZGXS9nO1xuY29uc3QgS0FOQV9SRSA9IC9bXFx1MzA0MC1cXHUzMEZGXS87XG5jb25zdCBMRVRURVJfUkUgPSAvXFxwe0x9L3U7XG5cbmV4cG9ydCBmdW5jdGlvbiBsb29rc0NoaW5lc2UodGV4dDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGlmIChLQU5BX1JFLnRlc3QodGV4dCkpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgY2hhcnMgPSB0ZXh0LnJlcGxhY2UoL1xccysvZywgJycpO1xuICBpZiAoIWNoYXJzLmxlbmd0aCkgcmV0dXJuIGZhbHNlO1xuICBjb25zdCBoYW4gPSBjaGFycy5tYXRjaChIQU5fUkUpO1xuICByZXR1cm4gKGhhbiA/IGhhbi5sZW5ndGggOiAwKSAvIGNoYXJzLmxlbmd0aCA+IDAuNTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGhhc0xldHRlcih0ZXh0OiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIExFVFRFUl9SRS50ZXN0KHRleHQpO1xufVxuIiwgImltcG9ydCB7IExJTUlUUyB9IGZyb20gJy4uL3NoYXJlZC9jb25zdGFudHMudHMnO1xuaW1wb3J0IHsgaGFzTGV0dGVyLCBsb29rc0NoaW5lc2UgfSBmcm9tICcuLi9zaGFyZWQvbGFuZy50cyc7XG5cbmV4cG9ydCB0eXBlIFVuaXRLaW5kID0gJ2hlYWRpbmcnIHwgJ3BhcmFncmFwaCcgfCAnbGlzdC1pdGVtJyB8ICdxdW90ZScgfCAnY2VsbCcgfCAnY2FwdGlvbicgfCAnb3RoZXInO1xuXG5leHBvcnQgaW50ZXJmYWNlIFVuaXQge1xuICBpZDogc3RyaW5nO1xuICBlbDogSFRNTEVsZW1lbnQ7XG4gIGtpbmQ6IFVuaXRLaW5kO1xuICBzZWdtZW50czogc3RyaW5nW107XG4gIGZvbnRTaXplOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRXh0cmFjdFJlc3VsdCB7XG4gIHVuaXRzOiBVbml0W107XG4gIHRydW5jYXRlZDogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBFeHRyYWN0T3B0aW9ucyB7XG4gIG1heFVuaXRzPzogbnVtYmVyO1xuICBtYXhTZWdtZW50Q2hhcnM/OiBudW1iZXI7XG4gIGlkU3RhcnQ/OiBudW1iZXI7XG4gIGlnbm9yZU1hcmtzPzogYm9vbGVhbjtcbn1cblxuY29uc3QgRUxFTUVOVF9OT0RFID0gMTtcbmNvbnN0IFRFWFRfTk9ERSA9IDM7XG5jb25zdCBTSE9XX0VMRU1FTlQgPSAxO1xuY29uc3QgU0hPV19URVhUID0gNDtcblxuY29uc3QgU0tJUF9UQUdTID0gbmV3IFNldChbXG4gICdTQ1JJUFQnLCAnU1RZTEUnLCAnTk9TQ1JJUFQnLCAnVEVNUExBVEUnLCAnQ09ERScsICdQUkUnLCAnS0JEJywgJ1NBTVAnLCAnVkFSJyxcbiAgJ1RFWFRBUkVBJywgJ0lOUFVUJywgJ1NFTEVDVCcsICdPUFRJT04nLCAnU1ZHJywgJ01BVEgnLCAnQ0FOVkFTJywgJ0lGUkFNRScsICdBVURJTycsICdWSURFTycsXG5dKTtcbmNvbnN0IEJMT0NLX0RJU1BMQVlTID0gbmV3IFNldChbJ2Jsb2NrJywgJ2xpc3QtaXRlbScsICd0YWJsZS1jZWxsJywgJ3RhYmxlLWNhcHRpb24nLCAnZmxvdy1yb290JywgJ2ZsZXgnLCAnZ3JpZCddKTtcbmNvbnN0IEJMT0NLX1RBR1MgPSBuZXcgU2V0KFtcbiAgJ1AnLCAnRElWJywgJ0gxJywgJ0gyJywgJ0gzJywgJ0g0JywgJ0g1JywgJ0g2JywgJ0xJJywgJ1REJywgJ1RIJywgJ0JMT0NLUVVPVEUnLCAnRklHQ0FQVElPTicsXG4gICdDQVBUSU9OJywgJ0RUJywgJ0REJywgJ1NFQ1RJT04nLCAnQVJUSUNMRScsICdNQUlOJywgJ0hFQURFUicsICdGT09URVInLCAnQVNJREUnLCAnVUwnLCAnT0wnLFxuICAnVEFCTEUnLCAnVFInLCAnQUREUkVTUycsICdERVRBSUxTJywgJ1NVTU1BUlknLCAnRklFTERTRVQnLCAnRk9STScsICdIUicsXG5dKTtcbmNvbnN0IE9XTl9DTEFTU0VTID0gWydidC10cmFucycsICdidC13cmFwJywgJ2J0LW9yaWcnXTtcblxuaW50ZXJmYWNlIEN0eCB7XG4gIHJvb3RFbDogRWxlbWVudDtcbiAgZG9jOiBEb2N1bWVudDtcbiAgd2luOiBXaW5kb3c7XG4gIGRpc3BsYXk6IFdlYWtNYXA8RWxlbWVudCwgc3RyaW5nPjtcbiAgaGlkZGVuOiBXZWFrTWFwPEVsZW1lbnQsIGJvb2xlYW4+O1xuICBoYXNCbG9jazogV2Vha01hcDxFbGVtZW50LCBib29sZWFuPjtcbiAgbWF4U2VnOiBudW1iZXI7XG4gIG93bkNsYXNzZXM6IHN0cmluZ1tdO1xufVxuXG5mdW5jdGlvbiBkaXNwbGF5T2YoZWw6IEVsZW1lbnQsIGN0eDogQ3R4KTogc3RyaW5nIHtcbiAgY29uc3QgaGl0ID0gY3R4LmRpc3BsYXkuZ2V0KGVsKTtcbiAgaWYgKGhpdCAhPT0gdW5kZWZpbmVkKSByZXR1cm4gaGl0O1xuICBjb25zdCBjb21wdXRlZCA9IGN0eC53aW4uZ2V0Q29tcHV0ZWRTdHlsZShlbCkuZGlzcGxheTtcbiAgY29uc3QgdmFsdWUgPSBjb21wdXRlZCA/IGNvbXB1dGVkIDogQkxPQ0tfVEFHUy5oYXMoZWwudGFnTmFtZSkgPyAnYmxvY2snIDogJ2lubGluZSc7XG4gIGN0eC5kaXNwbGF5LnNldChlbCwgdmFsdWUpO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbmZ1bmN0aW9uIGlzQmxvY2tMaWtlKGVsOiBFbGVtZW50LCBjdHg6IEN0eCk6IGJvb2xlYW4ge1xuICByZXR1cm4gQkxPQ0tfRElTUExBWVMuaGFzKGRpc3BsYXlPZihlbCwgY3R4KSk7XG59XG5cbmZ1bmN0aW9uIGlzSGlkZGVuKGVsOiBFbGVtZW50LCBjdHg6IEN0eCk6IGJvb2xlYW4ge1xuICBjb25zdCBoaXQgPSBjdHguaGlkZGVuLmdldChlbCk7XG4gIGlmIChoaXQgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGhpdDtcbiAgbGV0IGN1cjogRWxlbWVudCB8IG51bGwgPSBlbDtcbiAgbGV0IGhpZGRlbiA9IGZhbHNlO1xuICB3aGlsZSAoY3VyICYmIGN1ciAhPT0gY3R4LnJvb3RFbC5wYXJlbnRFbGVtZW50KSB7XG4gICAgY29uc3QgY3MgPSBjdHgud2luLmdldENvbXB1dGVkU3R5bGUoY3VyKTtcbiAgICBpZiAoY3MuZGlzcGxheSA9PT0gJ25vbmUnIHx8IGNzLnZpc2liaWxpdHkgPT09ICdoaWRkZW4nIHx8IChjdXIgYXMgSFRNTEVsZW1lbnQpLmhpZGRlbikge1xuICAgICAgaGlkZGVuID0gdHJ1ZTtcbiAgICAgIGJyZWFrO1xuICAgIH1cbiAgICBjdXIgPSBjdXIucGFyZW50RWxlbWVudDtcbiAgfVxuICBjdHguaGlkZGVuLnNldChlbCwgaGlkZGVuKTtcbiAgcmV0dXJuIGhpZGRlbjtcbn1cblxuZnVuY3Rpb24gaGFzQmxvY2tEZXNjZW5kYW50KGVsOiBFbGVtZW50LCBjdHg6IEN0eCk6IGJvb2xlYW4ge1xuICBjb25zdCBoaXQgPSBjdHguaGFzQmxvY2suZ2V0KGVsKTtcbiAgaWYgKGhpdCAhPT0gdW5kZWZpbmVkKSByZXR1cm4gaGl0O1xuICBsZXQgZm91bmQgPSBmYWxzZTtcbiAgZm9yIChjb25zdCBjaGlsZCBvZiBBcnJheS5mcm9tKGVsLnF1ZXJ5U2VsZWN0b3JBbGwoJyonKSkpIHtcbiAgICBpZiAoU0tJUF9UQUdTLmhhcyhjaGlsZC50YWdOYW1lKSkgY29udGludWU7XG4gICAgaWYgKGlzQmxvY2tMaWtlKGNoaWxkLCBjdHgpKSB7XG4gICAgICBmb3VuZCA9IHRydWU7XG4gICAgICBicmVhaztcbiAgICB9XG4gIH1cbiAgY3R4Lmhhc0Jsb2NrLnNldChlbCwgZm91bmQpO1xuICByZXR1cm4gZm91bmQ7XG59XG5cbmZ1bmN0aW9uIHNob3VsZFNraXBUZXh0KG5vZGU6IFRleHQsIGN0eDogQ3R4LCBob3N0OiBFbGVtZW50IHwgbnVsbCA9IG51bGwpOiBib29sZWFuIHtcbiAgbGV0IGVsOiBFbGVtZW50IHwgbnVsbCA9IG5vZGUucGFyZW50RWxlbWVudDtcbiAgaWYgKCFlbCkgcmV0dXJuIHRydWU7XG4gIHdoaWxlIChlbCAmJiBlbCAhPT0gY3R4LnJvb3RFbC5wYXJlbnRFbGVtZW50KSB7XG4gICAgY29uc3QgY3VyOiBFbGVtZW50ID0gZWw7XG4gICAgaWYgKFNLSVBfVEFHUy5oYXMoY3VyLnRhZ05hbWUpKSByZXR1cm4gdHJ1ZTtcbiAgICBpZiAoY3VyLmhhc0F0dHJpYnV0ZSgnY29udGVudGVkaXRhYmxlJykgJiYgY3VyLmdldEF0dHJpYnV0ZSgnY29udGVudGVkaXRhYmxlJykgIT09ICdmYWxzZScpIHJldHVybiB0cnVlO1xuICAgIGlmIChjdXIuZ2V0QXR0cmlidXRlKCd0cmFuc2xhdGUnKSA9PT0gJ25vJykgcmV0dXJuIHRydWU7XG4gICAgaWYgKGN1ci5nZXRBdHRyaWJ1dGUoJ2FyaWEtaGlkZGVuJykgPT09ICd0cnVlJykgcmV0dXJuIHRydWU7XG4gICAgaWYgKGN1ciAhPT0gaG9zdCAmJiBjdHgub3duQ2xhc3Nlcy5zb21lKChjKSA9PiBjdXIuY2xhc3NMaXN0LmNvbnRhaW5zKGMpKSkgcmV0dXJuIHRydWU7XG4gICAgZWwgPSBjdXIucGFyZW50RWxlbWVudDtcbiAgfVxuICBpZiAoIW5vZGUuZGF0YS50cmltKCkpIHJldHVybiB0cnVlO1xuICBjb25zdCBwYXJlbnQgPSBub2RlLnBhcmVudEVsZW1lbnQ7XG4gIHJldHVybiBwYXJlbnQgPyBpc0hpZGRlbihwYXJlbnQsIGN0eCkgOiB0cnVlO1xufVxuXG5mdW5jdGlvbiBmaW5kSG9zdChub2RlOiBUZXh0LCBjdHg6IEN0eCk6IEhUTUxFbGVtZW50IHwgbnVsbCB7XG4gIGxldCBlbCA9IG5vZGUucGFyZW50RWxlbWVudDtcbiAgd2hpbGUgKGVsICYmIGVsICE9PSBjdHgucm9vdEVsLnBhcmVudEVsZW1lbnQpIHtcbiAgICBpZiAoaXNCbG9ja0xpa2UoZWwsIGN0eCkpIHtcbiAgICAgIGlmIChoYXNCbG9ja0Rlc2NlbmRhbnQoZWwsIGN0eCkpIHtcbiAgICAgICAgY29uc3Qgd3JhcCA9IGN0eC5kb2MuY3JlYXRlRWxlbWVudCgnc3BhbicpO1xuICAgICAgICB3cmFwLmNsYXNzTmFtZSA9ICdidC13cmFwJztcbiAgICAgICAgbm9kZS5wYXJlbnROb2RlPy5pbnNlcnRCZWZvcmUod3JhcCwgbm9kZSk7XG4gICAgICAgIHdyYXAuYXBwZW5kQ2hpbGQobm9kZSk7XG4gICAgICAgIHJldHVybiB3cmFwO1xuICAgICAgfVxuICAgICAgcmV0dXJuIGVsIGFzIEhUTUxFbGVtZW50O1xuICAgIH1cbiAgICBlbCA9IGVsLnBhcmVudEVsZW1lbnQ7XG4gIH1cbiAgcmV0dXJuIG51bGw7XG59XG5cbmZ1bmN0aW9uIG5vcm1hbGl6ZSh0ZXh0OiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gdGV4dC5yZXBsYWNlKC9cXHMrL2csICcgJykudHJpbSgpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc3BsaXRMb25nU2VnbWVudCh0ZXh0OiBzdHJpbmcsIG1heENoYXJzOiBudW1iZXIpOiBzdHJpbmdbXSB7XG4gIGlmICh0ZXh0Lmxlbmd0aCA8PSBtYXhDaGFycykgcmV0dXJuIFt0ZXh0XTtcbiAgY29uc3Qgc2VudGVuY2VzID0gdGV4dC5zcGxpdCgvKD88PVsuIT9cdTMwMDJcdUZGMDFcdUZGMUZdKVxccysvKTtcbiAgY29uc3Qgb3V0OiBzdHJpbmdbXSA9IFtdO1xuICBsZXQgY3VyID0gJyc7XG4gIGZvciAoY29uc3QgcyBvZiBzZW50ZW5jZXMpIHtcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBjdXIgPyBgJHtjdXJ9ICR7c31gIDogcztcbiAgICBpZiAoY3VyICYmIGNhbmRpZGF0ZS5sZW5ndGggPiBtYXhDaGFycykge1xuICAgICAgb3V0LnB1c2goY3VyKTtcbiAgICAgIGN1ciA9IHM7XG4gICAgfSBlbHNlIHtcbiAgICAgIGN1ciA9IGNhbmRpZGF0ZTtcbiAgICB9XG4gICAgd2hpbGUgKGN1ci5sZW5ndGggPiBtYXhDaGFycykge1xuICAgICAgb3V0LnB1c2goY3VyLnNsaWNlKDAsIG1heENoYXJzKSk7XG4gICAgICBjdXIgPSBjdXIuc2xpY2UobWF4Q2hhcnMpO1xuICAgIH1cbiAgfVxuICBpZiAoY3VyKSBvdXQucHVzaChjdXIpO1xuICByZXR1cm4gb3V0O1xufVxuXG5mdW5jdGlvbiBjb2xsZWN0U2VnbWVudHMoaG9zdDogSFRNTEVsZW1lbnQsIGN0eDogQ3R4KTogc3RyaW5nW10ge1xuICBjb25zdCB3YWxrZXIgPSBjdHguZG9jLmNyZWF0ZVRyZWVXYWxrZXIoaG9zdCwgU0hPV19FTEVNRU5UIHwgU0hPV19URVhUKTtcbiAgY29uc3Qgc2Vnczogc3RyaW5nW10gPSBbXTtcbiAgbGV0IGJ1ZiA9ICcnO1xuICBjb25zdCBmbHVzaCA9ICgpID0+IHtcbiAgICBjb25zdCB0ID0gbm9ybWFsaXplKGJ1Zik7XG4gICAgaWYgKHQgJiYgL1tcXHB7TH1cXHB7Tn1dL3UudGVzdCh0KSkgc2Vncy5wdXNoKHQpO1xuICAgIGJ1ZiA9ICcnO1xuICB9O1xuICBsZXQgbm9kZSA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB3aGlsZSAobm9kZSkge1xuICAgIGlmIChub2RlLm5vZGVUeXBlID09PSBFTEVNRU5UX05PREUgJiYgKG5vZGUgYXMgRWxlbWVudCkudGFnTmFtZSA9PT0gJ0JSJykgZmx1c2goKTtcbiAgICBlbHNlIGlmIChub2RlLm5vZGVUeXBlID09PSBURVhUX05PREUgJiYgIXNob3VsZFNraXBUZXh0KG5vZGUgYXMgVGV4dCwgY3R4LCBob3N0KSkgYnVmICs9IChub2RlIGFzIFRleHQpLmRhdGE7XG4gICAgbm9kZSA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB9XG4gIGZsdXNoKCk7XG4gIHJldHVybiBzZWdzLmZsYXRNYXAoKHMpID0+IHNwbGl0TG9uZ1NlZ21lbnQocywgY3R4Lm1heFNlZykpO1xufVxuXG5mdW5jdGlvbiBraW5kT2YoZWw6IEhUTUxFbGVtZW50KTogVW5pdEtpbmQge1xuICBjb25zdCB0YWcgPSBlbC50YWdOYW1lO1xuICBpZiAoL15IWzEtNl0kLy50ZXN0KHRhZykpIHJldHVybiAnaGVhZGluZyc7XG4gIGlmICh0YWcgPT09ICdMSScpIHJldHVybiAnbGlzdC1pdGVtJztcbiAgaWYgKHRhZyA9PT0gJ0JMT0NLUVVPVEUnKSByZXR1cm4gJ3F1b3RlJztcbiAgaWYgKHRhZyA9PT0gJ1REJyB8fCB0YWcgPT09ICdUSCcpIHJldHVybiAnY2VsbCc7XG4gIGlmICh0YWcgPT09ICdGSUdDQVBUSU9OJyB8fCB0YWcgPT09ICdDQVBUSU9OJykgcmV0dXJuICdjYXB0aW9uJztcbiAgaWYgKHRhZyA9PT0gJ1AnKSByZXR1cm4gJ3BhcmFncmFwaCc7XG4gIGlmIChlbC5jbGFzc0xpc3QuY29udGFpbnMoJ2J0LXdyYXAnKSkge1xuICAgIHJldHVybiBlbC5wYXJlbnRFbGVtZW50Py50YWdOYW1lID09PSAnTEknID8gJ2xpc3QtaXRlbScgOiAncGFyYWdyYXBoJztcbiAgfVxuICByZXR1cm4gJ290aGVyJztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGV4dHJhY3RVbml0cyhyb290OiBFbGVtZW50LCBvcHRzOiBFeHRyYWN0T3B0aW9ucyA9IHt9KTogRXh0cmFjdFJlc3VsdCB7XG4gIGNvbnN0IGRvYyA9IHJvb3Qub3duZXJEb2N1bWVudDtcbiAgY29uc3Qgd2luID0gZG9jLmRlZmF1bHRWaWV3O1xuICBpZiAoIXdpbikgcmV0dXJuIHsgdW5pdHM6IFtdLCB0cnVuY2F0ZWQ6IGZhbHNlIH07XG4gIGNvbnN0IGN0eDogQ3R4ID0ge1xuICAgIHJvb3RFbDogcm9vdCxcbiAgICBkb2MsXG4gICAgd2luLFxuICAgIGRpc3BsYXk6IG5ldyBXZWFrTWFwKCksXG4gICAgaGlkZGVuOiBuZXcgV2Vha01hcCgpLFxuICAgIGhhc0Jsb2NrOiBuZXcgV2Vha01hcCgpLFxuICAgIG1heFNlZzogb3B0cy5tYXhTZWdtZW50Q2hhcnMgPz8gTElNSVRTLm1heFNlZ21lbnRDaGFycyxcbiAgICBvd25DbGFzc2VzOiBvcHRzLmlnbm9yZU1hcmtzID8gWydidC10cmFucyddIDogT1dOX0NMQVNTRVMsXG4gIH07XG4gIGNvbnN0IG1heFVuaXRzID0gb3B0cy5tYXhVbml0cyA/PyBMSU1JVFMubWF4VW5pdHNQZXJQYWdlO1xuICBjb25zdCBpZFN0YXJ0ID0gb3B0cy5pZFN0YXJ0ID8/IDE7XG5cbiAgY29uc3Qgd2Fsa2VyID0gZG9jLmNyZWF0ZVRyZWVXYWxrZXIocm9vdCwgU0hPV19URVhUKTtcbiAgY29uc3QgdGV4dHM6IFRleHRbXSA9IFtdO1xuICBsZXQgbiA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB3aGlsZSAobikge1xuICAgIGNvbnN0IHRleHQgPSAobiBhcyBUZXh0KS5kYXRhO1xuICAgIGlmICghc2hvdWxkU2tpcFRleHQobiBhcyBUZXh0LCBjdHgpICYmIGhhc0xldHRlcih0ZXh0KSAmJiAhbG9va3NDaGluZXNlKHRleHQpKSB0ZXh0cy5wdXNoKG4gYXMgVGV4dCk7XG4gICAgbiA9IHdhbGtlci5uZXh0Tm9kZSgpO1xuICB9XG5cbiAgY29uc3Qgc2VlbiA9IG5ldyBXZWFrU2V0PEVsZW1lbnQ+KCk7XG4gIGNvbnN0IHVuaXRzOiBVbml0W10gPSBbXTtcbiAgbGV0IHRydW5jYXRlZCA9IGZhbHNlO1xuICBmb3IgKGNvbnN0IG5vZGUgb2YgdGV4dHMpIHtcbiAgICBpZiAoIW5vZGUucGFyZW50RWxlbWVudCkgY29udGludWU7XG4gICAgY29uc3QgaG9zdCA9IGZpbmRIb3N0KG5vZGUsIGN0eCk7XG4gICAgaWYgKCFob3N0IHx8IHNlZW4uaGFzKGhvc3QpKSBjb250aW51ZTtcbiAgICBzZWVuLmFkZChob3N0KTtcbiAgICBjb25zdCBzZWdtZW50cyA9IGNvbGxlY3RTZWdtZW50cyhob3N0LCBjdHgpO1xuICAgIGlmICghc2VnbWVudHMubGVuZ3RoKSBjb250aW51ZTtcbiAgICBpZiAodW5pdHMubGVuZ3RoID49IG1heFVuaXRzKSB7XG4gICAgICB0cnVuY2F0ZWQgPSB0cnVlO1xuICAgICAgYnJlYWs7XG4gICAgfVxuICAgIGNvbnN0IGZvbnRTaXplID0gcGFyc2VGbG9hdCh3aW4uZ2V0Q29tcHV0ZWRTdHlsZShob3N0KS5mb250U2l6ZSkgfHwgMTY7XG4gICAgdW5pdHMucHVzaCh7IGlkOiBgdSR7aWRTdGFydCArIHVuaXRzLmxlbmd0aH1gLCBlbDogaG9zdCwga2luZDoga2luZE9mKGhvc3QpLCBzZWdtZW50cywgZm9udFNpemUgfSk7XG4gIH1cbiAgcmV0dXJuIHsgdW5pdHMsIHRydW5jYXRlZCB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcHJpb3JpdGl6ZVVuaXRzKHVuaXRzOiBVbml0W10sIHZpZXdIZWlnaHQ6IG51bWJlcik6IFVuaXRbXSB7XG4gIGNvbnN0IGluVmlldzogVW5pdFtdID0gW107XG4gIGNvbnN0IHJlc3Q6IFVuaXRbXSA9IFtdO1xuICBmb3IgKGNvbnN0IHUgb2YgdW5pdHMpIHtcbiAgICBjb25zdCByZWN0ID0gdS5lbC5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICAocmVjdC50b3AgPCB2aWV3SGVpZ2h0ICYmIHJlY3QuYm90dG9tID4gMCA/IGluVmlldyA6IHJlc3QpLnB1c2godSk7XG4gIH1cbiAgcmV0dXJuIFsuLi5pblZpZXcsIC4uLnJlc3RdO1xufVxuIiwgImltcG9ydCB0eXBlIHsgRGlzcGxheU1vZGUgfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuaW1wb3J0IHR5cGUgeyBVbml0IH0gZnJvbSAnLi9leHRyYWN0LnRzJztcblxuaW50ZXJmYWNlIEJsb2NrUmVjb3JkIHtcbiAgYmxvY2s6IEhUTUxEaXZFbGVtZW50O1xuICB1bml0OiBVbml0O1xufVxuXG5jb25zdCBTSVpFX0ZBQ1RPUjogUmVjb3JkPFVuaXRbJ2tpbmQnXSwgbnVtYmVyPiA9IHtcbiAgaGVhZGluZzogMC45LFxuICBwYXJhZ3JhcGg6IDAuOTUsXG4gICdsaXN0LWl0ZW0nOiAwLjk1LFxuICBxdW90ZTogMC45MixcbiAgY2VsbDogMC45NSxcbiAgY2FwdGlvbjogMC45LFxuICBvdGhlcjogMC45NSxcbn07XG5cbmV4cG9ydCBjbGFzcyBJbmplY3RvciB7XG4gIHByaXZhdGUgcmVjb3JkcyA9IG5ldyBNYXA8c3RyaW5nLCBCbG9ja1JlY29yZD4oKTtcbiAgcHJpdmF0ZSBtYXJrZWQgPSBuZXcgTWFwPEhUTUxFbGVtZW50LCBib29sZWFuPigpO1xuICBwcml2YXRlIGRvYzogRG9jdW1lbnQ7XG5cbiAgY29uc3RydWN0b3IoZG9jOiBEb2N1bWVudCkge1xuICAgIHRoaXMuZG9jID0gZG9jO1xuICB9XG5cbiAgYWRkUGxhY2Vob2xkZXIodW5pdDogVW5pdCk6IHZvaWQge1xuICAgIGlmICh0aGlzLnJlY29yZHMuaGFzKHVuaXQuaWQpKSByZXR1cm47XG4gICAgY29uc3QgYmxvY2sgPSB0aGlzLmRvYy5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBibG9jay5jbGFzc05hbWUgPSAnYnQtdHJhbnMnO1xuICAgIGJsb2NrLmxhbmcgPSAnemgtQ04nO1xuICAgIGJsb2NrLmRhdGFzZXQuYnRGb3IgPSB1bml0LmlkO1xuICAgIGJsb2NrLmRhdGFzZXQuYnRLaW5kID0gdW5pdC5raW5kO1xuICAgIGJsb2NrLmRhdGFzZXQuYnRMZXZlbCA9IHVuaXQuZWwudGFnTmFtZTtcbiAgICBibG9jay5kYXRhc2V0LmJ0VGhlbWUgPSB0aGlzLnRoZW1lRm9yKHVuaXQuZWwpO1xuICAgIGJsb2NrLnN0eWxlLnNldFByb3BlcnR5KCctLWJ0LXNpemUnLCBgJHt1bml0LmZvbnRTaXplICogU0laRV9GQUNUT1JbdW5pdC5raW5kXX1weGApO1xuICAgIHRoaXMuc2hvd1NrZWxldG9uKGJsb2NrKTtcblxuICAgIGNvbnN0IGhvc3QgPSB1bml0LmVsO1xuICAgIGlmICh0aGlzLnVzZUNoaWxkTW9kZShob3N0KSkge1xuICAgICAgY29uc3Qgd3JhcCA9IHRoaXMuZG9jLmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICAgIHdyYXAuY2xhc3NOYW1lID0gJ2J0LW9yaWcnO1xuICAgICAgd3JhcC5zZXRBdHRyaWJ1dGUoJ2RhdGEtYnQtd3JhcCcsICcxJyk7XG4gICAgICB3aGlsZSAoaG9zdC5maXJzdENoaWxkKSB3cmFwLmFwcGVuZENoaWxkKGhvc3QuZmlyc3RDaGlsZCk7XG4gICAgICBob3N0LmFwcGVuZENoaWxkKHdyYXApO1xuICAgICAgaG9zdC5hcHBlbmRDaGlsZChibG9jayk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMubWFya2VkLnNldChob3N0LCBob3N0Lmhhc0F0dHJpYnV0ZSgnY2xhc3MnKSk7XG4gICAgICBob3N0LmNsYXNzTGlzdC5hZGQoJ2J0LW9yaWcnKTtcbiAgICAgIGhvc3QuaW5zZXJ0QWRqYWNlbnRFbGVtZW50KCdhZnRlcmVuZCcsIGJsb2NrKTtcbiAgICB9XG4gICAgdGhpcy5yZWNvcmRzLnNldCh1bml0LmlkLCB7IGJsb2NrLCB1bml0IH0pO1xuICB9XG5cbiAgc2V0VHJhbnNsYXRpb24odW5pdElkOiBzdHJpbmcsIHRleHQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHJlYyA9IHRoaXMucmVjb3Jkcy5nZXQodW5pdElkKTtcbiAgICBpZiAoIXJlYykgcmV0dXJuO1xuICAgIHJlYy5ibG9jay5kYXRhc2V0LmJ0U3RhdGUgPSAnZG9uZSc7XG4gICAgcmVjLmJsb2NrLnRleHRDb250ZW50ID0gdGV4dDtcbiAgfVxuXG4gIHNldEVycm9yKHVuaXRJZDogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCByZWMgPSB0aGlzLnJlY29yZHMuZ2V0KHVuaXRJZCk7XG4gICAgaWYgKCFyZWMpIHJldHVybjtcbiAgICByZWMuYmxvY2suZGF0YXNldC5idFN0YXRlID0gJ2Vycm9yJztcbiAgICByZWMuYmxvY2sudGV4dENvbnRlbnQgPSBtZXNzYWdlO1xuICB9XG5cbiAgc2V0UGVuZGluZyh1bml0SWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHJlYyA9IHRoaXMucmVjb3Jkcy5nZXQodW5pdElkKTtcbiAgICBpZiAoIXJlYykgcmV0dXJuO1xuICAgIHRoaXMuc2hvd1NrZWxldG9uKHJlYy5ibG9jayk7XG4gIH1cblxuICBhcHBseURpc3BsYXlNb2RlKG1vZGU6IERpc3BsYXlNb2RlKTogdm9pZCB7XG4gICAgdGhpcy5kb2MuZG9jdW1lbnRFbGVtZW50LmNsYXNzTGlzdC50b2dnbGUoJ2J0LXRyYW5zbGF0aW9uLW9ubHknLCBtb2RlID09PSAndHJhbnNsYXRpb24tb25seScpO1xuICB9XG5cbiAgcmVtb3ZlQWxsKCk6IHZvaWQge1xuICAgIGZvciAoY29uc3QgeyBibG9jayB9IG9mIHRoaXMucmVjb3Jkcy52YWx1ZXMoKSkgYmxvY2sucmVtb3ZlKCk7XG4gICAgdGhpcy5yZWNvcmRzLmNsZWFyKCk7XG4gICAgY29uc3Qgcm9vdCA9IHRoaXMuZG9jLmJvZHk7XG4gICAgZm9yIChjb25zdCBzZWwgb2YgWydbZGF0YS1idC13cmFwXScsICcuYnQtd3JhcCddKSB7XG4gICAgICBmb3IgKGNvbnN0IGVsIG9mIEFycmF5LmZyb20ocm9vdC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxFbGVtZW50PihzZWwpKSkge1xuICAgICAgICBjb25zdCBwYXJlbnQgPSBlbC5wYXJlbnROb2RlO1xuICAgICAgICBpZiAoIXBhcmVudCkgY29udGludWU7XG4gICAgICAgIHdoaWxlIChlbC5maXJzdENoaWxkKSBwYXJlbnQuaW5zZXJ0QmVmb3JlKGVsLmZpcnN0Q2hpbGQsIGVsKTtcbiAgICAgICAgZWwucmVtb3ZlKCk7XG4gICAgICB9XG4gICAgfVxuICAgIGZvciAoY29uc3QgW2VsLCBoYWRDbGFzc10gb2YgdGhpcy5tYXJrZWQpIHtcbiAgICAgIGVsLmNsYXNzTGlzdC5yZW1vdmUoJ2J0LW9yaWcnKTtcbiAgICAgIGlmICghaGFkQ2xhc3MpIGVsLnJlbW92ZUF0dHJpYnV0ZSgnY2xhc3MnKTtcbiAgICB9XG4gICAgdGhpcy5tYXJrZWQuY2xlYXIoKTtcbiAgICB0aGlzLmRvYy5kb2N1bWVudEVsZW1lbnQuY2xhc3NMaXN0LnJlbW92ZSgnYnQtdHJhbnNsYXRpb24tb25seScpO1xuICB9XG5cbiAgcHJpdmF0ZSBzaG93U2tlbGV0b24oYmxvY2s6IEhUTUxEaXZFbGVtZW50KTogdm9pZCB7XG4gICAgYmxvY2suZGF0YXNldC5idFN0YXRlID0gJ3BlbmRpbmcnO1xuICAgIGJsb2NrLnRleHRDb250ZW50ID0gJyc7XG4gICAgY29uc3Qgc2tlbCA9IHRoaXMuZG9jLmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICBza2VsLmNsYXNzTmFtZSA9ICdidC1za2VsJztcbiAgICBza2VsLmFwcGVuZENoaWxkKHRoaXMuZG9jLmNyZWF0ZUVsZW1lbnQoJ2knKSk7XG4gICAgc2tlbC5hcHBlbmRDaGlsZCh0aGlzLmRvYy5jcmVhdGVFbGVtZW50KCdpJykpO1xuICAgIGJsb2NrLmFwcGVuZENoaWxkKHNrZWwpO1xuICB9XG5cbiAgcHJpdmF0ZSB0aGVtZUZvcihob3N0OiBIVE1MRWxlbWVudCk6ICdsaWdodCcgfCAnZGFyaycge1xuICAgIGNvbnN0IHdpbiA9IHRoaXMuZG9jLmRlZmF1bHRWaWV3O1xuICAgIGlmICghd2luKSByZXR1cm4gJ2xpZ2h0JztcbiAgICBsZXQgZWw6IEhUTUxFbGVtZW50IHwgbnVsbCA9IGhvc3Q7XG4gICAgd2hpbGUgKGVsKSB7XG4gICAgICBjb25zdCBtYXRjaCA9IHdpbi5nZXRDb21wdXRlZFN0eWxlKGVsKS5iYWNrZ3JvdW5kQ29sb3IubWF0Y2goL3JnYmE/XFwoKFteKV0rKVxcKS8pO1xuICAgICAgaWYgKG1hdGNoKSB7XG4gICAgICAgIGNvbnN0IHBhcnRzID0gbWF0Y2hbMV0hLnNwbGl0KCcsJykubWFwKChzKSA9PiBwYXJzZUZsb2F0KHMpKTtcbiAgICAgICAgY29uc3QgYWxwaGEgPSBwYXJ0cy5sZW5ndGggPiAzID8gcGFydHNbM10hIDogMTtcbiAgICAgICAgaWYgKGFscGhhID4gMC41KSB7XG4gICAgICAgICAgY29uc3QgbHVtaW5hbmNlID0gKDAuMjEyNiAqIHBhcnRzWzBdISArIDAuNzE1MiAqIHBhcnRzWzFdISArIDAuMDcyMiAqIHBhcnRzWzJdISkgLyAyNTU7XG4gICAgICAgICAgcmV0dXJuIGx1bWluYW5jZSA8IDAuNCA/ICdkYXJrJyA6ICdsaWdodCc7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGVsID0gZWwucGFyZW50RWxlbWVudDtcbiAgICB9XG4gICAgcmV0dXJuICdsaWdodCc7XG4gIH1cblxuICBwcml2YXRlIHVzZUNoaWxkTW9kZShob3N0OiBIVE1MRWxlbWVudCk6IGJvb2xlYW4ge1xuICAgIGNvbnN0IHRhZyA9IGhvc3QudGFnTmFtZTtcbiAgICBpZiAodGFnICE9PSAnTEknICYmIHRhZyAhPT0gJ1REJyAmJiB0YWcgIT09ICdUSCcpIHJldHVybiBmYWxzZTtcbiAgICBjb25zdCBkaXNwbGF5ID0gdGhpcy5kb2MuZGVmYXVsdFZpZXc/LmdldENvbXB1dGVkU3R5bGUoaG9zdCkuZGlzcGxheSA/PyAnJztcbiAgICByZXR1cm4gZGlzcGxheSA9PT0gJycgfHwgZGlzcGxheSA9PT0gJ2xpc3QtaXRlbScgfHwgZGlzcGxheSA9PT0gJ3RhYmxlLWNlbGwnIHx8IGRpc3BsYXkgPT09ICdibG9jaycgfHwgZGlzcGxheSA9PT0gJ2Zsb3ctcm9vdCc7XG4gIH1cbn1cbiIsICJleHBvcnQgaW50ZXJmYWNlIE9ic2VydmVySGFuZGxlcnMge1xuICBvbkFkZGVkKG5vZGVzOiBOb2RlW10pOiB2b2lkO1xuICBvblRleHRDaGFuZ2VkKG5vZGU6IFRleHQpOiB2b2lkO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIERvbU9ic2VydmVyIHtcbiAgZGlzY29ubmVjdCgpOiB2b2lkO1xufVxuXG5jb25zdCBURVhUX05PREUgPSAzO1xuXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlRG9tT2JzZXJ2ZXIoXG4gIHJvb3Q6IEVsZW1lbnQsXG4gIGhhbmRsZXJzOiBPYnNlcnZlckhhbmRsZXJzLFxuICBpc093bk5vZGU6IChub2RlOiBOb2RlKSA9PiBib29sZWFuLFxuICBkZWJvdW5jZU1zID0gNDAwLFxuKTogRG9tT2JzZXJ2ZXIge1xuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGw7XG4gIGNvbnN0IGFkZGVkOiBOb2RlW10gPSBbXTtcbiAgY29uc3QgY2hhbmdlZDogVGV4dFtdID0gW107XG4gIGNvbnN0IGZsdXNoID0gKCkgPT4ge1xuICAgIHRpbWVyID0gbnVsbDtcbiAgICBjb25zdCBub2RlcyA9IGFkZGVkLnNwbGljZSgwKTtcbiAgICBjb25zdCB0ZXh0cyA9IGNoYW5nZWQuc3BsaWNlKDApO1xuICAgIGlmIChub2Rlcy5sZW5ndGgpIGhhbmRsZXJzLm9uQWRkZWQobm9kZXMpO1xuICAgIGZvciAoY29uc3Qgbm9kZSBvZiB0ZXh0cykgaGFuZGxlcnMub25UZXh0Q2hhbmdlZChub2RlKTtcbiAgfTtcbiAgY29uc3Qgd2luID0gcm9vdC5vd25lckRvY3VtZW50LmRlZmF1bHRWaWV3O1xuICBpZiAoIXdpbikgdGhyb3cgbmV3IEVycm9yKCdubyB3aW5kb3cnKTtcbiAgY29uc3Qgb2JzZXJ2ZXIgPSBuZXcgd2luLk11dGF0aW9uT2JzZXJ2ZXIoKHJlY29yZHMpID0+IHtcbiAgICBmb3IgKGNvbnN0IHJlY29yZCBvZiByZWNvcmRzKSB7XG4gICAgICBpZiAoaXNPd25Ob2RlKHJlY29yZC50YXJnZXQpKSBjb250aW51ZTtcbiAgICAgIGlmIChyZWNvcmQudHlwZSA9PT0gJ2NoaWxkTGlzdCcpIHtcbiAgICAgICAgZm9yIChjb25zdCBub2RlIG9mIEFycmF5LmZyb20ocmVjb3JkLmFkZGVkTm9kZXMpKSBpZiAoIWlzT3duTm9kZShub2RlKSkgYWRkZWQucHVzaChub2RlKTtcbiAgICAgIH0gZWxzZSBpZiAocmVjb3JkLnR5cGUgPT09ICdjaGFyYWN0ZXJEYXRhJyAmJiByZWNvcmQudGFyZ2V0Lm5vZGVUeXBlID09PSBURVhUX05PREUpIHtcbiAgICAgICAgY2hhbmdlZC5wdXNoKHJlY29yZC50YXJnZXQgYXMgVGV4dCk7XG4gICAgICB9XG4gICAgfVxuICAgIGlmICh0aW1lcikgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgICB0aW1lciA9IHNldFRpbWVvdXQoZmx1c2gsIGRlYm91bmNlTXMpO1xuICB9KTtcbiAgb2JzZXJ2ZXIub2JzZXJ2ZShyb290LCB7IGNoaWxkTGlzdDogdHJ1ZSwgc3VidHJlZTogdHJ1ZSwgY2hhcmFjdGVyRGF0YTogdHJ1ZSB9KTtcbiAgcmV0dXJuIHtcbiAgICBkaXNjb25uZWN0KCkge1xuICAgICAgaWYgKHRpbWVyKSBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgb2JzZXJ2ZXIuZGlzY29ubmVjdCgpO1xuICAgIH0sXG4gIH07XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBEaXNwbGF5TW9kZSwgV2lkZ2V0UG9zaXRpb24gfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuXG5leHBvcnQgdHlwZSBXaWRnZXRTdGF0dXMgPSAnaWRsZScgfCAndHJhbnNsYXRpbmcnIHwgJ2RvbmUnIHwgJ2Vycm9yJztcblxuZXhwb3J0IGludGVyZmFjZSBXaWRnZXRTdGF0ZSB7XG4gIHN0YXR1czogV2lkZ2V0U3RhdHVzO1xuICBkb25lOiBudW1iZXI7XG4gIHRvdGFsOiBudW1iZXI7XG4gIG1vZGU6IERpc3BsYXlNb2RlO1xuICBhbHdheXNUcmFuc2xhdGU6IGJvb2xlYW47XG4gIHBvc2l0aW9uOiBXaWRnZXRQb3NpdGlvbjtcbiAgbWVzc2FnZTogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFdpZGdldENhbGxiYWNrcyB7XG4gIG9uVG9nZ2xlKCk6IHZvaWQ7XG4gIG9uTW9kZUNoYW5nZShtb2RlOiBEaXNwbGF5TW9kZSk6IHZvaWQ7XG4gIG9uQWx3YXlzVHJhbnNsYXRlQ2hhbmdlKG9uOiBib29sZWFuKTogdm9pZDtcbiAgb25PcGVuU2V0dGluZ3MoKTogdm9pZDtcbn1cblxuY29uc3QgU1ZHX05TID0gJ2h0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnJztcbmNvbnN0IFJJTkdfUiA9IDIxO1xuY29uc3QgUklOR19DID0gMiAqIE1hdGguUEkgKiBSSU5HX1I7XG5cbmNvbnN0IENTUyA9IGBcbjpob3N0IHsgYWxsOiBpbml0aWFsOyB9XG4udyB7XG4gIHBvc2l0aW9uOiBmaXhlZDsgei1pbmRleDogMjE0NzQ4MzY0NzsgcmlnaHQ6IDIwcHg7IGJvdHRvbTogMjRweDtcbiAgZGlzcGxheTogZmxleDsgZmxleC1kaXJlY3Rpb246IGNvbHVtbjsgYWxpZ24taXRlbXM6IGZsZXgtZW5kOyBnYXA6IDEwcHg7XG4gIGZvbnQtZmFtaWx5OiAtYXBwbGUtc3lzdGVtLCBCbGlua01hY1N5c3RlbUZvbnQsIFwiUGluZ0ZhbmcgU0NcIiwgXCJNaWNyb3NvZnQgWWFIZWlcIiwgXCJOb3RvIFNhbnMgQ0pLIFNDXCIsIHNhbnMtc2VyaWY7XG4gIGNvbG9yOiAjZjJmNGY3OyBwb2ludGVyLWV2ZW50czogbm9uZTtcbn1cbi53W2RhdGEtcG9zPVwiYm90dG9tLWxlZnRcIl0geyByaWdodDogYXV0bzsgbGVmdDogMjBweDsgYWxpZ24taXRlbXM6IGZsZXgtc3RhcnQ7IH1cbi53W2RhdGEtcG9zPVwicmlnaHQtbWlkZGxlXCJdIHsgYm90dG9tOiBhdXRvOyB0b3A6IDUwJTsgdHJhbnNmb3JtOiB0cmFuc2xhdGVZKC01MCUpOyBmbGV4LWRpcmVjdGlvbjogcm93LXJldmVyc2U7IH1cbi5iYWxsIHtcbiAgcG9pbnRlci1ldmVudHM6IGF1dG87IHBvc2l0aW9uOiByZWxhdGl2ZTsgd2lkdGg6IDQ4cHg7IGhlaWdodDogNDhweDsgYm9yZGVyLXJhZGl1czogNTAlOyBwYWRkaW5nOiAwO1xuICBib3JkZXI6IDFweCBzb2xpZCByZ2JhKDI1NSwgMjU1LCAyNTUsIC4xNCk7IGJhY2tncm91bmQ6IHJnYmEoMjAsIDIyLCAyNiwgLjcyKTtcbiAgLXdlYmtpdC1iYWNrZHJvcC1maWx0ZXI6IGJsdXIoMTJweCk7IGJhY2tkcm9wLWZpbHRlcjogYmx1cigxMnB4KTtcbiAgYm94LXNoYWRvdzogMCA2cHggMjBweCByZ2JhKDAsIDAsIDAsIC4xOCk7IGNvbG9yOiAjZmZmOyBjdXJzb3I6IHBvaW50ZXI7XG4gIG9wYWNpdHk6IC43ODsgZGlzcGxheTogZ3JpZDsgcGxhY2UtaXRlbXM6IGNlbnRlcjtcbiAgdHJhbnNpdGlvbjogb3BhY2l0eSAuMTZzIGVhc2UsIHRyYW5zZm9ybSAuMTZzIGN1YmljLWJlemllciguMiwgLjgsIC4yLCAxKTtcbn1cbi5iYWxsOmhvdmVyLCAuYmFsbDpmb2N1cy12aXNpYmxlIHsgb3BhY2l0eTogMTsgdHJhbnNmb3JtOiBzY2FsZSgxLjA2KTsgb3V0bGluZTogbm9uZTsgfVxuLmdseXBoIHsgZm9udC1zaXplOiAxOHB4OyBmb250LXdlaWdodDogNjAwOyBsaW5lLWhlaWdodDogMTsgfVxuLmNvdW50IHsgcG9zaXRpb246IGFic29sdXRlOyBmb250LXNpemU6IDEwcHg7IGZvbnQtd2VpZ2h0OiA2MDA7IGxldHRlci1zcGFjaW5nOiAtLjAyZW07IGRpc3BsYXk6IG5vbmU7IH1cbi5yaW5nIHsgcG9zaXRpb246IGFic29sdXRlOyBpbnNldDogMDsgd2lkdGg6IDQ4cHg7IGhlaWdodDogNDhweDsgdHJhbnNmb3JtOiByb3RhdGUoLTkwZGVnKTsgfVxuLnJpbmcgY2lyY2xlIHsgZmlsbDogbm9uZTsgc3Ryb2tlLXdpZHRoOiAyLjU7IH1cbi5yaW5nIC50cmFjayB7IHN0cm9rZTogcmdiYSgyNTUsIDI1NSwgMjU1LCAuMTIpOyB9XG4ucmluZyAucHJvZyB7IHN0cm9rZTogIzdhYTJmNzsgc3Ryb2tlLWxpbmVjYXA6IHJvdW5kOyB0cmFuc2l0aW9uOiBzdHJva2UtZGFzaG9mZnNldCAuM3MgZWFzZTsgfVxuLmRvdCB7IHBvc2l0aW9uOiBhYnNvbHV0ZTsgdG9wOiA0cHg7IHJpZ2h0OiA0cHg7IHdpZHRoOiA4cHg7IGhlaWdodDogOHB4OyBib3JkZXItcmFkaXVzOiA1MCU7IGJhY2tncm91bmQ6ICM0Y2MzOGE7IGRpc3BsYXk6IG5vbmU7IH1cbi53W2RhdGEtc3RhdHVzPVwiZG9uZVwiXSAuZG90IHsgZGlzcGxheTogYmxvY2s7IH1cbi53W2RhdGEtc3RhdHVzPVwiZXJyb3JcIl0gLmRvdCB7IGJhY2tncm91bmQ6ICNmZjZiNmI7IGRpc3BsYXk6IGJsb2NrOyB9XG4ud1tkYXRhLXN0YXR1cz1cInRyYW5zbGF0aW5nXCJdIC5nbHlwaCB7IGRpc3BsYXk6IG5vbmU7IH1cbi53W2RhdGEtc3RhdHVzPVwidHJhbnNsYXRpbmdcIl0gLmNvdW50IHsgZGlzcGxheTogYmxvY2s7IH1cbi5jYXJkIHtcbiAgcG9pbnRlci1ldmVudHM6IG5vbmU7IG9wYWNpdHk6IDA7IHRyYW5zZm9ybTogdHJhbnNsYXRlWSg2cHgpO1xuICB0cmFuc2l0aW9uOiBvcGFjaXR5IC4xOHMgZWFzZSwgdHJhbnNmb3JtIC4xOHMgZWFzZTtcbiAgd2lkdGg6IDE5NnB4OyBwYWRkaW5nOiAxMnB4OyBib3JkZXItcmFkaXVzOiAxNHB4O1xuICBiYWNrZ3JvdW5kOiByZ2JhKDIwLCAyMiwgMjYsIC44Nik7IGJvcmRlcjogMXB4IHNvbGlkIHJnYmEoMjU1LCAyNTUsIDI1NSwgLjEpO1xuICAtd2Via2l0LWJhY2tkcm9wLWZpbHRlcjogYmx1cigxNHB4KTsgYmFja2Ryb3AtZmlsdGVyOiBibHVyKDE0cHgpO1xuICBib3gtc2hhZG93OiAwIDEwcHggMzBweCByZ2JhKDAsIDAsIDAsIC4yNCk7XG4gIGRpc3BsYXk6IGZsZXg7IGZsZXgtZGlyZWN0aW9uOiBjb2x1bW47IGdhcDogMTBweDtcbn1cbi53OmhvdmVyIC5jYXJkLCAudzpmb2N1cy13aXRoaW4gLmNhcmQgeyBvcGFjaXR5OiAxOyB0cmFuc2Zvcm06IG5vbmU7IHBvaW50ZXItZXZlbnRzOiBhdXRvOyB9XG4uYnRuIHsgYXBwZWFyYW5jZTogbm9uZTsgYm9yZGVyOiAwOyBib3JkZXItcmFkaXVzOiAxMHB4OyBoZWlnaHQ6IDM2cHg7IGZvbnQtc2l6ZTogMTRweDsgZm9udC13ZWlnaHQ6IDYwMDsgY3Vyc29yOiBwb2ludGVyOyBmb250LWZhbWlseTogaW5oZXJpdDsgfVxuLmJ0bi5wcmltYXJ5IHsgYmFja2dyb3VuZDogIzNiNmZkNDsgY29sb3I6ICNmZmY7IH1cbi5idG4ucHJpbWFyeTpob3ZlciB7IGJhY2tncm91bmQ6ICM0YTdmZTA7IH1cbi5zZWcgeyBkaXNwbGF5OiBncmlkOyBncmlkLXRlbXBsYXRlLWNvbHVtbnM6IDFmciAxZnI7IGdhcDogNHB4OyBwYWRkaW5nOiAzcHg7IGJvcmRlci1yYWRpdXM6IDEwcHg7IGJhY2tncm91bmQ6IHJnYmEoMjU1LCAyNTUsIDI1NSwgLjA4KTsgfVxuLnNlZyBidXR0b24geyBhcHBlYXJhbmNlOiBub25lOyBib3JkZXI6IDA7IGhlaWdodDogMzBweDsgYm9yZGVyLXJhZGl1czogOHB4OyBiYWNrZ3JvdW5kOiB0cmFuc3BhcmVudDsgY29sb3I6ICNjOWNlZDY7IGZvbnQtc2l6ZTogMTNweDsgY3Vyc29yOiBwb2ludGVyOyBmb250LWZhbWlseTogaW5oZXJpdDsgfVxuLnNlZyBidXR0b24ub24geyBiYWNrZ3JvdW5kOiByZ2JhKDI1NSwgMjU1LCAyNTUsIC4xNik7IGNvbG9yOiAjZmZmOyB9XG4uY2hlY2sgeyBkaXNwbGF5OiBmbGV4OyBhbGlnbi1pdGVtczogY2VudGVyOyBnYXA6IDhweDsgZm9udC1zaXplOiAxMnB4OyBjb2xvcjogI2M5Y2VkNjsgY3Vyc29yOiBwb2ludGVyOyB9XG4uY2hlY2sgaW5wdXQgeyBhY2NlbnQtY29sb3I6ICMzYjZmZDQ7IH1cbi5saW5rIHsgYXBwZWFyYW5jZTogbm9uZTsgYm9yZGVyOiAwOyBiYWNrZ3JvdW5kOiBub25lOyBjb2xvcjogIzlkYjdmMDsgZm9udC1zaXplOiAxMnB4OyB0ZXh0LWFsaWduOiBsZWZ0OyBwYWRkaW5nOiAwOyBjdXJzb3I6IHBvaW50ZXI7IGZvbnQtZmFtaWx5OiBpbmhlcml0OyB9XG4ubGluazpob3ZlciB7IHRleHQtZGVjb3JhdGlvbjogdW5kZXJsaW5lOyB9XG4ubXNnIHsgZm9udC1zaXplOiAxMnB4OyBjb2xvcjogI2ZmYjRhYjsgZGlzcGxheTogbm9uZTsgfVxuLndbZGF0YS1zdGF0dXM9XCJlcnJvclwiXSAubXNnIHsgZGlzcGxheTogYmxvY2s7IH1cbkBtZWRpYSAocHJlZmVycy1yZWR1Y2VkLW1vdGlvbjogcmVkdWNlKSB7IC5iYWxsLCAuY2FyZCB7IHRyYW5zaXRpb246IG5vbmU7IH0gfVxuQG1lZGlhIHByaW50IHsgLncgeyBkaXNwbGF5OiBub25lOyB9IH1cbmA7XG5cbmV4cG9ydCBjbGFzcyBXaWRnZXQge1xuICByZWFkb25seSBob3N0OiBIVE1MRGl2RWxlbWVudDtcbiAgcHJpdmF0ZSBzdGF0ZTogV2lkZ2V0U3RhdGUgPSB7XG4gICAgc3RhdHVzOiAnaWRsZScsXG4gICAgZG9uZTogMCxcbiAgICB0b3RhbDogMCxcbiAgICBtb2RlOiAnYmlsaW5ndWFsJyxcbiAgICBhbHdheXNUcmFuc2xhdGU6IGZhbHNlLFxuICAgIHBvc2l0aW9uOiAnYm90dG9tLXJpZ2h0JyxcbiAgICBtZXNzYWdlOiAnJyxcbiAgfTtcbiAgcHJpdmF0ZSB3cmFwOiBIVE1MRGl2RWxlbWVudDtcbiAgcHJpdmF0ZSBiYWxsOiBIVE1MQnV0dG9uRWxlbWVudDtcbiAgcHJpdmF0ZSBnbHlwaDogSFRNTFNwYW5FbGVtZW50O1xuICBwcml2YXRlIGNvdW50OiBIVE1MU3BhbkVsZW1lbnQ7XG4gIHByaXZhdGUgcHJvZzogU1ZHQ2lyY2xlRWxlbWVudDtcbiAgcHJpdmF0ZSBwcmltYXJ5OiBIVE1MQnV0dG9uRWxlbWVudDtcbiAgcHJpdmF0ZSBzZWdCdXR0b25zOiBIVE1MQnV0dG9uRWxlbWVudFtdID0gW107XG4gIHByaXZhdGUgYWx3YXlzOiBIVE1MSW5wdXRFbGVtZW50O1xuICBwcml2YXRlIG1zZzogSFRNTFNwYW5FbGVtZW50O1xuXG4gIHByaXZhdGUgZG9jOiBEb2N1bWVudDtcbiAgcHJpdmF0ZSBjYjogV2lkZ2V0Q2FsbGJhY2tzO1xuXG4gIGNvbnN0cnVjdG9yKGRvYzogRG9jdW1lbnQsIGNiOiBXaWRnZXRDYWxsYmFja3MpIHtcbiAgICB0aGlzLmRvYyA9IGRvYztcbiAgICB0aGlzLmNiID0gY2I7XG4gICAgdGhpcy5ob3N0ID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHRoaXMuaG9zdC5pZCA9ICdidC13aWRnZXQtaG9zdCc7XG4gICAgY29uc3Qgcm9vdCA9IHRoaXMuaG9zdC5hdHRhY2hTaGFkb3coeyBtb2RlOiAnb3BlbicgfSk7XG4gICAgY29uc3Qgc3R5bGUgPSBkb2MuY3JlYXRlRWxlbWVudCgnc3R5bGUnKTtcbiAgICBzdHlsZS50ZXh0Q29udGVudCA9IENTUztcbiAgICByb290LmFwcGVuZENoaWxkKHN0eWxlKTtcblxuICAgIHRoaXMud3JhcCA9IGRvYy5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICB0aGlzLndyYXAuY2xhc3NOYW1lID0gJ3cnO1xuXG4gICAgY29uc3QgY2FyZCA9IGRvYy5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBjYXJkLmNsYXNzTmFtZSA9ICdjYXJkJztcbiAgICB0aGlzLnByaW1hcnkgPSBkb2MuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgdGhpcy5wcmltYXJ5LmNsYXNzTmFtZSA9ICdidG4gcHJpbWFyeSc7XG4gICAgdGhpcy5wcmltYXJ5LnR5cGUgPSAnYnV0dG9uJztcbiAgICB0aGlzLnByaW1hcnkuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uVG9nZ2xlKCkpO1xuXG4gICAgY29uc3Qgc2VnID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHNlZy5jbGFzc05hbWUgPSAnc2VnJztcbiAgICBmb3IgKGNvbnN0IFttb2RlLCBsYWJlbF0gb2YgW1snYmlsaW5ndWFsJywgJ1x1NTNDQ1x1OEJFRCddLCBbJ3RyYW5zbGF0aW9uLW9ubHknLCAnXHU0RUM1XHU4QkQxXHU2NTg3J11dIGFzIGNvbnN0KSB7XG4gICAgICBjb25zdCBiID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYi50eXBlID0gJ2J1dHRvbic7XG4gICAgICBiLmRhdGFzZXQubW9kZSA9IG1vZGU7XG4gICAgICBiLnRleHRDb250ZW50ID0gbGFiZWw7XG4gICAgICBiLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5jYi5vbk1vZGVDaGFuZ2UobW9kZSkpO1xuICAgICAgc2VnLmFwcGVuZENoaWxkKGIpO1xuICAgICAgdGhpcy5zZWdCdXR0b25zLnB1c2goYik7XG4gICAgfVxuXG4gICAgY29uc3QgY2hlY2sgPSBkb2MuY3JlYXRlRWxlbWVudCgnbGFiZWwnKTtcbiAgICBjaGVjay5jbGFzc05hbWUgPSAnY2hlY2snO1xuICAgIHRoaXMuYWx3YXlzID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2lucHV0Jyk7XG4gICAgdGhpcy5hbHdheXMudHlwZSA9ICdjaGVja2JveCc7XG4gICAgdGhpcy5hbHdheXMuYWRkRXZlbnRMaXN0ZW5lcignY2hhbmdlJywgKCkgPT4gdGhpcy5jYi5vbkFsd2F5c1RyYW5zbGF0ZUNoYW5nZSh0aGlzLmFsd2F5cy5jaGVja2VkKSk7XG4gICAgY29uc3QgY2hlY2tUZXh0ID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICBjaGVja1RleHQudGV4dENvbnRlbnQgPSAnXHU2MDNCXHU2NjJGXHU3RkZCXHU4QkQxXHU2QjY0XHU3RjUxXHU3QUQ5JztcbiAgICBjaGVjay5hcHBlbmQodGhpcy5hbHdheXMsIGNoZWNrVGV4dCk7XG5cbiAgICBjb25zdCBsaW5rID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgIGxpbmsuY2xhc3NOYW1lID0gJ2xpbmsnO1xuICAgIGxpbmsudHlwZSA9ICdidXR0b24nO1xuICAgIGxpbmsudGV4dENvbnRlbnQgPSAnXHU4QkJFXHU3RjZFXHUyMDI2JztcbiAgICBsaW5rLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5jYi5vbk9wZW5TZXR0aW5ncygpKTtcblxuICAgIHRoaXMubXNnID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICB0aGlzLm1zZy5jbGFzc05hbWUgPSAnbXNnJztcblxuICAgIGNhcmQuYXBwZW5kKHRoaXMucHJpbWFyeSwgc2VnLCBjaGVjaywgbGluaywgdGhpcy5tc2cpO1xuXG4gICAgdGhpcy5iYWxsID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgIHRoaXMuYmFsbC5jbGFzc05hbWUgPSAnYmFsbCc7XG4gICAgdGhpcy5iYWxsLnR5cGUgPSAnYnV0dG9uJztcbiAgICB0aGlzLmJhbGwuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uVG9nZ2xlKCkpO1xuXG4gICAgY29uc3QgcmluZyA9IGRvYy5jcmVhdGVFbGVtZW50TlMoU1ZHX05TLCAnc3ZnJyk7XG4gICAgcmluZy5zZXRBdHRyaWJ1dGUoJ2NsYXNzJywgJ3JpbmcnKTtcbiAgICByaW5nLnNldEF0dHJpYnV0ZSgndmlld0JveCcsICcwIDAgNDggNDgnKTtcbiAgICBjb25zdCB0cmFjayA9IGRvYy5jcmVhdGVFbGVtZW50TlMoU1ZHX05TLCAnY2lyY2xlJyk7XG4gICAgdHJhY2suc2V0QXR0cmlidXRlKCdjbGFzcycsICd0cmFjaycpO1xuICAgIHRyYWNrLnNldEF0dHJpYnV0ZSgnY3gnLCAnMjQnKTtcbiAgICB0cmFjay5zZXRBdHRyaWJ1dGUoJ2N5JywgJzI0Jyk7XG4gICAgdHJhY2suc2V0QXR0cmlidXRlKCdyJywgU3RyaW5nKFJJTkdfUikpO1xuICAgIHRoaXMucHJvZyA9IGRvYy5jcmVhdGVFbGVtZW50TlMoU1ZHX05TLCAnY2lyY2xlJyk7XG4gICAgdGhpcy5wcm9nLnNldEF0dHJpYnV0ZSgnY2xhc3MnLCAncHJvZycpO1xuICAgIHRoaXMucHJvZy5zZXRBdHRyaWJ1dGUoJ2N4JywgJzI0Jyk7XG4gICAgdGhpcy5wcm9nLnNldEF0dHJpYnV0ZSgnY3knLCAnMjQnKTtcbiAgICB0aGlzLnByb2cuc2V0QXR0cmlidXRlKCdyJywgU3RyaW5nKFJJTkdfUikpO1xuICAgIHJpbmcuYXBwZW5kKHRyYWNrLCB0aGlzLnByb2cpO1xuXG4gICAgdGhpcy5nbHlwaCA9IGRvYy5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgdGhpcy5nbHlwaC5jbGFzc05hbWUgPSAnZ2x5cGgnO1xuICAgIHRoaXMuY291bnQgPSBkb2MuY3JlYXRlRWxlbWVudCgnc3BhbicpO1xuICAgIHRoaXMuY291bnQuY2xhc3NOYW1lID0gJ2NvdW50JztcbiAgICBjb25zdCBkb3QgPSBkb2MuY3JlYXRlRWxlbWVudCgnc3BhbicpO1xuICAgIGRvdC5jbGFzc05hbWUgPSAnZG90JztcbiAgICB0aGlzLmJhbGwuYXBwZW5kKHJpbmcsIHRoaXMuZ2x5cGgsIHRoaXMuY291bnQsIGRvdCk7XG5cbiAgICB0aGlzLndyYXAuYXBwZW5kKGNhcmQsIHRoaXMuYmFsbCk7XG4gICAgcm9vdC5hcHBlbmRDaGlsZCh0aGlzLndyYXApO1xuICAgIGRvYy5kb2N1bWVudEVsZW1lbnQuYXBwZW5kQ2hpbGQodGhpcy5ob3N0KTtcbiAgICB0aGlzLnJlbmRlcigpO1xuICB9XG5cbiAgdXBkYXRlKHBhdGNoOiBQYXJ0aWFsPFdpZGdldFN0YXRlPik6IHZvaWQge1xuICAgIHRoaXMuc3RhdGUgPSB7IC4uLnRoaXMuc3RhdGUsIC4uLnBhdGNoIH07XG4gICAgdGhpcy5yZW5kZXIoKTtcbiAgfVxuXG4gIGRlc3Ryb3koKTogdm9pZCB7XG4gICAgdGhpcy5ob3N0LnJlbW92ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXIoKTogdm9pZCB7XG4gICAgY29uc3QgcyA9IHRoaXMuc3RhdGU7XG4gICAgY29uc3QgdHJhbnNsYXRlZCA9IHMuc3RhdHVzID09PSAndHJhbnNsYXRpbmcnIHx8IHMuc3RhdHVzID09PSAnZG9uZSc7XG4gICAgdGhpcy53cmFwLmRhdGFzZXQuc3RhdHVzID0gcy5zdGF0dXM7XG4gICAgdGhpcy53cmFwLmRhdGFzZXQucG9zID0gcy5wb3NpdGlvbjtcbiAgICB0aGlzLnByaW1hcnkudGV4dENvbnRlbnQgPSB0cmFuc2xhdGVkID8gJ1x1NjYzRVx1NzkzQVx1NTM5Rlx1NjU4NycgOiAnXHU3RkZCXHU4QkQxXHU2NzJDXHU5ODc1JztcbiAgICB0aGlzLmJhbGwuc2V0QXR0cmlidXRlKCdhcmlhLWxhYmVsJywgdHJhbnNsYXRlZCA/ICdcdTY2M0VcdTc5M0FcdTUzOUZcdTY1ODcnIDogJ1x1N0ZGQlx1OEJEMVx1NjcyQ1x1OTg3NScpO1xuICAgIHRoaXMuZ2x5cGgudGV4dENvbnRlbnQgPSBzLnN0YXR1cyA9PT0gJ2RvbmUnID8gJ1x1MjcxMycgOiAnXHU4QkQxJztcbiAgICB0aGlzLmNvdW50LnRleHRDb250ZW50ID0gYCR7cy5kb25lfS8ke3MudG90YWx9YDtcbiAgICBjb25zdCBwcm9ncmVzcyA9IHMudG90YWwgPiAwID8gTWF0aC5taW4oMSwgcy5kb25lIC8gcy50b3RhbCkgOiAwO1xuICAgIHRoaXMucHJvZy5zdHlsZS5zdHJva2VEYXNoYXJyYXkgPSBTdHJpbmcoUklOR19DKTtcbiAgICB0aGlzLnByb2cuc3R5bGUuc3Ryb2tlRGFzaG9mZnNldCA9IFN0cmluZyhSSU5HX0MgKiAoMSAtIHByb2dyZXNzKSk7XG4gICAgZm9yIChjb25zdCBiIG9mIHRoaXMuc2VnQnV0dG9ucykgYi5jbGFzc0xpc3QudG9nZ2xlKCdvbicsIGIuZGF0YXNldC5tb2RlID09PSBzLm1vZGUpO1xuICAgIHRoaXMuYWx3YXlzLmNoZWNrZWQgPSBzLmFsd2F5c1RyYW5zbGF0ZTtcbiAgICB0aGlzLm1zZy50ZXh0Q29udGVudCA9IHMubWVzc2FnZTtcbiAgfVxufVxuIiwgImltcG9ydCB0eXBlIHsgRGlzcGxheU1vZGUsIFB1YmxpY1NldHRpbmdzLCBUcmFuc2xhdGVJdGVtLCBUcmFuc2xhdGVSZXNwb25zZSB9IGZyb20gJy4uL3NoYXJlZC90eXBlcy50cyc7XG5pbXBvcnQgeyBwbGFuQmF0Y2hlcyB9IGZyb20gJy4vYmF0Y2hlci50cyc7XG5pbXBvcnQgeyBleHRyYWN0VW5pdHMsIHByaW9yaXRpemVVbml0cywgdHlwZSBVbml0IH0gZnJvbSAnLi9leHRyYWN0LnRzJztcbmltcG9ydCB7IEluamVjdG9yIH0gZnJvbSAnLi9pbmplY3QudHMnO1xuaW1wb3J0IHsgY3JlYXRlRG9tT2JzZXJ2ZXIsIHR5cGUgRG9tT2JzZXJ2ZXIgfSBmcm9tICcuL29ic2VydmVyLnRzJztcbmltcG9ydCB7IFdpZGdldCwgdHlwZSBXaWRnZXRTdGF0dXMgfSBmcm9tICcuL3dpZGdldC50cyc7XG5cbnR5cGUgUGFnZVN0YXR1cyA9IFdpZGdldFN0YXR1cztcblxuY29uc3QgREVGQVVMVF9QVUJMSUM6IFB1YmxpY1NldHRpbmdzID0ge1xuICBtb2RlbDogJycsXG4gIHJlYXNvbmluZ0VmZm9ydDogJ21heCcsXG4gIGRpc3BsYXlNb2RlOiAnYmlsaW5ndWFsJyxcbiAgYWx3YXlzVHJhbnNsYXRlSG9zdHM6IFtdLFxuICBkaXNhYmxlZEhvc3RzOiBbXSxcbiAgd2lkZ2V0UG9zaXRpb246ICdib3R0b20tcmlnaHQnLFxuICBoYXNBcGlLZXk6IGZhbHNlLFxufTtcblxuY2xhc3MgUGFnZVRyYW5zbGF0b3Ige1xuICBwcml2YXRlIHNldHRpbmdzOiBQdWJsaWNTZXR0aW5ncyA9IERFRkFVTFRfUFVCTElDO1xuICBwcml2YXRlIHN0YXR1czogUGFnZVN0YXR1cyA9ICdpZGxlJztcbiAgcHJpdmF0ZSBtZXNzYWdlID0gJyc7XG4gIHByaXZhdGUgaW5qZWN0b3I6IEluamVjdG9yO1xuICBwcml2YXRlIHdpZGdldDogV2lkZ2V0IHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgb2JzZXJ2ZXI6IERvbU9ic2VydmVyIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgdW5pdHMgPSBuZXcgTWFwPHN0cmluZywgVW5pdD4oKTtcbiAgcHJpdmF0ZSBkb25lSWRzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIHByaXZhdGUgbmV4dElkID0gMTtcbiAgcHJpdmF0ZSB1cmwgPSBsb2NhdGlvbi5ocmVmO1xuXG4gIHByaXZhdGUgZG9jOiBEb2N1bWVudDtcblxuICBjb25zdHJ1Y3Rvcihkb2M6IERvY3VtZW50KSB7XG4gICAgdGhpcy5kb2MgPSBkb2M7XG4gICAgdGhpcy5pbmplY3RvciA9IG5ldyBJbmplY3Rvcihkb2MpO1xuICB9XG5cbiAgYXN5bmMgaW5pdCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB0aGlzLnNldHRpbmdzID0gYXdhaXQgdGhpcy5yZWFkU2V0dGluZ3MoKTtcbiAgICBjb25zdCBob3N0ID0gbG9jYXRpb24uaG9zdG5hbWU7XG4gICAgaWYgKHRoaXMuc2V0dGluZ3MuZGlzYWJsZWRIb3N0cy5pbmNsdWRlcyhob3N0KSkgcmV0dXJuO1xuXG4gICAgdGhpcy53aWRnZXQgPSBuZXcgV2lkZ2V0KHRoaXMuZG9jLCB7XG4gICAgICBvblRvZ2dsZTogKCkgPT4gdm9pZCB0aGlzLnRvZ2dsZSgpLFxuICAgICAgb25Nb2RlQ2hhbmdlOiAobW9kZSkgPT4gdm9pZCB0aGlzLnNldE1vZGUobW9kZSksXG4gICAgICBvbkFsd2F5c1RyYW5zbGF0ZUNoYW5nZTogKG9uKSA9PiB2b2lkIHRoaXMuc2V0QWx3YXlzVHJhbnNsYXRlKG9uKSxcbiAgICAgIG9uT3BlblNldHRpbmdzOiAoKSA9PiB2b2lkIHRoaXMuc2VuZCh7IHR5cGU6ICdvcGVuLW9wdGlvbnMnIH0pLFxuICAgIH0pO1xuICAgIHRoaXMuaW5qZWN0b3IuYXBwbHlEaXNwbGF5TW9kZSh0aGlzLnNldHRpbmdzLmRpc3BsYXlNb2RlKTtcbiAgICB0aGlzLnN5bmNXaWRnZXQoKTtcblxuICAgIGNocm9tZS5ydW50aW1lLm9uTWVzc2FnZS5hZGRMaXN0ZW5lcigobXNnOiB7IHR5cGU/OiBzdHJpbmcgfSkgPT4ge1xuICAgICAgaWYgKG1zZz8udHlwZSA9PT0gJ3RvZ2dsZScpIHZvaWQgdGhpcy50b2dnbGUoKTtcbiAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgfSk7XG4gICAgdGhpcy5kb2MuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoZSkgPT4gdGhpcy5vbkNsaWNrKGUpLCB0cnVlKTtcbiAgICB0aGlzLndhdGNoTmF2aWdhdGlvbigpO1xuXG4gICAgaWYgKHRoaXMuc2V0dGluZ3MuYWx3YXlzVHJhbnNsYXRlSG9zdHMuaW5jbHVkZXMoaG9zdCkpIHZvaWQgdGhpcy5zdGFydCgpO1xuICB9XG5cbiAgYXN5bmMgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKHRoaXMuc3RhdHVzID09PSAndHJhbnNsYXRpbmcnKSByZXR1cm47XG4gICAgY29uc3QgeyB1bml0cywgdHJ1bmNhdGVkIH0gPSBleHRyYWN0VW5pdHModGhpcy5kb2MuYm9keSk7XG4gICAgaWYgKCF1bml0cy5sZW5ndGgpIHtcbiAgICAgIHRoaXMuc3RhdHVzID0gJ2Vycm9yJztcbiAgICAgIHRoaXMubWVzc2FnZSA9ICdcdTZCNjRcdTk4NzVcdTk3NjJcdTZDQTFcdTY3MDlcdTUzRUZcdTdGRkJcdThCRDFcdTc2ODRcdTU5MTZcdTY1ODdcdTUxODVcdTVCQjknO1xuICAgICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRoaXMudW5pdHMgPSBuZXcgTWFwKHVuaXRzLm1hcCgodSkgPT4gW3UuaWQsIHVdKSk7XG4gICAgdGhpcy5kb25lSWRzLmNsZWFyKCk7XG4gICAgdGhpcy5uZXh0SWQgPSB1bml0cy5sZW5ndGggKyAxO1xuICAgIHRoaXMuc3RhdHVzID0gJ3RyYW5zbGF0aW5nJztcbiAgICB0aGlzLm1lc3NhZ2UgPSB0cnVuY2F0ZWQgPyBgXHU2NzJDXHU5ODc1XHU1MTg1XHU1QkI5XHU4RkM3XHU1OTFBXHVGRjBDXHU0RUM1XHU3RkZCXHU4QkQxXHU1MjREICR7dW5pdHMubGVuZ3RofSBcdTZCQjVgIDogJyc7XG4gICAgZm9yIChjb25zdCB1bml0IG9mIHVuaXRzKSB0aGlzLmluamVjdG9yLmFkZFBsYWNlaG9sZGVyKHVuaXQpO1xuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuICAgIHRoaXMuc3RhcnRPYnNlcnZlcigpO1xuICAgIGF3YWl0IHRoaXMudHJhbnNsYXRlVW5pdHMocHJpb3JpdGl6ZVVuaXRzKHVuaXRzLCB3aW5kb3cuaW5uZXJIZWlnaHQpKTtcbiAgICBpZiAodGhpcy5zdGF0dXMgPT09ICd0cmFuc2xhdGluZycpIHRoaXMuc3RhdHVzID0gJ2RvbmUnO1xuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuICB9XG5cbiAgc3RvcCgpOiB2b2lkIHtcbiAgICB0aGlzLm9ic2VydmVyPy5kaXNjb25uZWN0KCk7XG4gICAgdGhpcy5vYnNlcnZlciA9IG51bGw7XG4gICAgdGhpcy5pbmplY3Rvci5yZW1vdmVBbGwoKTtcbiAgICB0aGlzLnVuaXRzLmNsZWFyKCk7XG4gICAgdGhpcy5kb25lSWRzLmNsZWFyKCk7XG4gICAgdGhpcy5zdGF0dXMgPSAnaWRsZSc7XG4gICAgdGhpcy5tZXNzYWdlID0gJyc7XG4gICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gIH1cblxuICBhc3luYyB0b2dnbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKHRoaXMuc3RhdHVzID09PSAndHJhbnNsYXRpbmcnIHx8IHRoaXMuc3RhdHVzID09PSAnZG9uZScpIHRoaXMuc3RvcCgpO1xuICAgIGVsc2UgYXdhaXQgdGhpcy5zdGFydCgpO1xuICB9XG5cbiAgYXN5bmMgc2V0TW9kZShtb2RlOiBEaXNwbGF5TW9kZSk6IFByb21pc2U8dm9pZD4ge1xuICAgIHRoaXMuc2V0dGluZ3MuZGlzcGxheU1vZGUgPSBtb2RlO1xuICAgIHRoaXMuaW5qZWN0b3IuYXBwbHlEaXNwbGF5TW9kZShtb2RlKTtcbiAgICB0aGlzLnN5bmNXaWRnZXQoKTtcbiAgICBhd2FpdCB0aGlzLnNlbmQoeyB0eXBlOiAnc2V0LWRpc3BsYXktbW9kZScsIG1vZGUgfSk7XG4gIH1cblxuICBhc3luYyBzZXRBbHdheXNUcmFuc2xhdGUob246IGJvb2xlYW4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBob3N0ID0gbG9jYXRpb24uaG9zdG5hbWU7XG4gICAgY29uc3Qgc2V0ID0gbmV3IFNldCh0aGlzLnNldHRpbmdzLmFsd2F5c1RyYW5zbGF0ZUhvc3RzKTtcbiAgICBpZiAob24pIHNldC5hZGQoaG9zdCk7XG4gICAgZWxzZSBzZXQuZGVsZXRlKGhvc3QpO1xuICAgIHRoaXMuc2V0dGluZ3MuYWx3YXlzVHJhbnNsYXRlSG9zdHMgPSBbLi4uc2V0XTtcbiAgICB0aGlzLnN5bmNXaWRnZXQoKTtcbiAgICBhd2FpdCB0aGlzLnNlbmQoeyB0eXBlOiAnc2V0LWFsd2F5cy10cmFuc2xhdGUnLCBob3N0LCBvbiB9KTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgdHJhbnNsYXRlVW5pdHModW5pdHM6IFVuaXRbXSk6IFByb21pc2U8dm9pZD4ge1xuICAgIGNvbnN0IGl0ZW1zOiBUcmFuc2xhdGVJdGVtW10gPSBbXTtcbiAgICBmb3IgKGNvbnN0IHVuaXQgb2YgdW5pdHMpIHVuaXQuc2VnbWVudHMuZm9yRWFjaCgodGV4dCwgaSkgPT4gaXRlbXMucHVzaCh7IGlkOiBgJHt1bml0LmlkfToke2l9YCwgdGV4dCB9KSk7XG4gICAgY29uc3QgYmF0Y2hlcyA9IHBsYW5CYXRjaGVzKGl0ZW1zKTtcbiAgICBjb25zdCBjb2xsZWN0ZWQgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KCk7XG4gICAgY29uc3QgZXJyb3JzID0gbmV3IE1hcDxzdHJpbmcsIHN0cmluZz4oKTtcbiAgICBjb25zdCBmYXRhbHM6IHN0cmluZ1tdID0gW107XG5cbiAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgIGJhdGNoZXMubWFwKGFzeW5jIChiYXRjaCkgPT4ge1xuICAgICAgICBjb25zdCByZXMgPSBhd2FpdCB0aGlzLnJlcXVlc3QoYmF0Y2gpO1xuICAgICAgICBpZiAoIXJlcy5vaykge1xuICAgICAgICAgIGZhdGFscy5wdXNoKHJlcy5lcnJvci5tZXNzYWdlKTtcbiAgICAgICAgICByZXR1cm47XG4gICAgICAgIH1cbiAgICAgICAgZm9yIChjb25zdCByIG9mIHJlcy5yZXN1bHRzKSB7XG4gICAgICAgICAgY29uc3QgW3VpZCwgaWR4XSA9IHIuaWQuc3BsaXQoJzonKTtcbiAgICAgICAgICBjb25zdCBhcnIgPSBjb2xsZWN0ZWQuZ2V0KHVpZCEpID8/IFtdO1xuICAgICAgICAgIGFycltOdW1iZXIoaWR4KV0gPSByLnRleHQ7XG4gICAgICAgICAgY29sbGVjdGVkLnNldCh1aWQhLCBhcnIpO1xuICAgICAgICB9XG4gICAgICAgIGZvciAoY29uc3QgZiBvZiByZXMuZmFpbGVkKSB7XG4gICAgICAgICAgY29uc3QgdWlkID0gZi5pZC5zcGxpdCgnOicpWzBdITtcbiAgICAgICAgICBpZiAoIWVycm9ycy5oYXModWlkKSkgZXJyb3JzLnNldCh1aWQsIGYuZXJyb3IubWVzc2FnZSk7XG4gICAgICAgIH1cbiAgICAgIH0pLFxuICAgICk7XG5cbiAgICBmb3IgKGNvbnN0IHVuaXQgb2YgdW5pdHMpIHtcbiAgICAgIGNvbnN0IHBhcnRzID0gY29sbGVjdGVkLmdldCh1bml0LmlkKTtcbiAgICAgIGlmIChmYXRhbHMubGVuZ3RoKSB7XG4gICAgICAgIHRoaXMuaW5qZWN0b3Iuc2V0RXJyb3IodW5pdC5pZCwgYCR7ZmF0YWxzWzBdfSBcdTAwQjcgXHU3MEI5XHU1MUZCXHU5MUNEXHU4QkQ1YCk7XG4gICAgICB9IGVsc2UgaWYgKGVycm9ycy5oYXModW5pdC5pZCkgfHwgIXBhcnRzIHx8IHBhcnRzLnNvbWUoKHApID0+IHAgPT09IHVuZGVmaW5lZCkpIHtcbiAgICAgICAgdGhpcy5pbmplY3Rvci5zZXRFcnJvcih1bml0LmlkLCBgJHtlcnJvcnMuZ2V0KHVuaXQuaWQpID8/ICdcdTdGRkJcdThCRDFcdTU5MzFcdThEMjUnfSBcdTAwQjcgXHU3MEI5XHU1MUZCXHU5MUNEXHU4QkQ1YCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLmluamVjdG9yLnNldFRyYW5zbGF0aW9uKHVuaXQuaWQsIHBhcnRzLmpvaW4oJ1xcbicpKTtcbiAgICAgICAgdGhpcy5kb25lSWRzLmFkZCh1bml0LmlkKTtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKGZhdGFscy5sZW5ndGgpIHtcbiAgICAgIHRoaXMuc3RhdHVzID0gJ2Vycm9yJztcbiAgICAgIHRoaXMubWVzc2FnZSA9IGZhdGFsc1swXSE7XG4gICAgfVxuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyByZXF1ZXN0KGl0ZW1zOiBUcmFuc2xhdGVJdGVtW10pOiBQcm9taXNlPFRyYW5zbGF0ZVJlc3BvbnNlPiB7XG4gICAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPCAyOyBhdHRlbXB0KyspIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHJlcyA9IChhd2FpdCBjaHJvbWUucnVudGltZS5zZW5kTWVzc2FnZSh7IHR5cGU6ICd0cmFuc2xhdGUnLCBpdGVtcyB9KSkgYXMgVHJhbnNsYXRlUmVzcG9uc2UgfCB1bmRlZmluZWQ7XG4gICAgICAgIGlmIChyZXMpIHJldHVybiByZXM7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgLy8gXHU1NDBFXHU1M0YwXHU4OEFCXHU1NkRFXHU2NTM2XHU2MjE2XHU2MjY5XHU1QzU1XHU5MUNEXHU4RjdEXHVGRjFBXHU5MUNEXHU4QkQ1XHU0RTAwXHU2QjIxXG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgZXJyb3I6IHsgY29kZTogJ25ldHdvcmsnLCBtZXNzYWdlOiAnXHU2MjY5XHU1QzU1XHU1NDBFXHU1M0YwXHU2NUUwXHU1NENEXHU1RTk0XHVGRjBDXHU4QkY3XHU1MjM3XHU2NUIwXHU5ODc1XHU5NzYyJyB9IH07XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHJlYWRTZXR0aW5ncygpOiBQcm9taXNlPFB1YmxpY1NldHRpbmdzPiB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHJlcyA9IChhd2FpdCBjaHJvbWUucnVudGltZS5zZW5kTWVzc2FnZSh7IHR5cGU6ICdnZXQtcHVibGljLXNldHRpbmdzJyB9KSkgYXMgUHVibGljU2V0dGluZ3MgfCB1bmRlZmluZWQ7XG4gICAgICBpZiAocmVzKSByZXR1cm4geyAuLi5ERUZBVUxUX1BVQkxJQywgLi4ucmVzIH07XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBcdTYyNjlcdTVDNTVcdTRFMEFcdTRFMEJcdTY1ODdcdTU5MzFcdTY1NDhcdUZGMUFcdTc1MjhcdTlFRDhcdThCQTRcdTUwM0NcbiAgICB9XG4gICAgcmV0dXJuIERFRkFVTFRfUFVCTElDO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBzZW5kKG1zZzogeyB0eXBlOiBzdHJpbmc7IFtrZXk6IHN0cmluZ106IHVua25vd24gfSk6IFByb21pc2U8dm9pZD4ge1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCBjaHJvbWUucnVudGltZS5zZW5kTWVzc2FnZShtc2cpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gXHU1RkZEXHU3NTY1XHVGRjFBXHU4QkJFXHU3RjZFXHU0RkREXHU1QjU4XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1RjUzXHU1MjREXHU5ODc1XHU5NzYyXG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGFydE9ic2VydmVyKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLm9ic2VydmVyKSByZXR1cm47XG4gICAgdGhpcy5vYnNlcnZlciA9IGNyZWF0ZURvbU9ic2VydmVyKFxuICAgICAgdGhpcy5kb2MuYm9keSxcbiAgICAgIHsgb25BZGRlZDogKG5vZGVzKSA9PiB0aGlzLm9uTm9kZXNBZGRlZChub2RlcyksIG9uVGV4dENoYW5nZWQ6IChub2RlKSA9PiB0aGlzLm9uVGV4dENoYW5nZWQobm9kZSkgfSxcbiAgICAgIChub2RlKSA9PiB0aGlzLmlzT3duTm9kZShub2RlKSxcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBvbk5vZGVzQWRkZWQobm9kZXM6IE5vZGVbXSk6IHZvaWQge1xuICAgIGlmICh0aGlzLnN0YXR1cyAhPT0gJ3RyYW5zbGF0aW5nJyAmJiB0aGlzLnN0YXR1cyAhPT0gJ2RvbmUnKSByZXR1cm47XG4gICAgY29uc3QgZnJlc2g6IFVuaXRbXSA9IFtdO1xuICAgIGZvciAoY29uc3Qgbm9kZSBvZiBub2Rlcykge1xuICAgICAgY29uc3QgZWwgPSBub2RlLm5vZGVUeXBlID09PSAxID8gKG5vZGUgYXMgRWxlbWVudCkgOiBub2RlLnBhcmVudEVsZW1lbnQ7XG4gICAgICBpZiAoIWVsIHx8IHRoaXMuaXNPd25Ob2RlKGVsKSkgY29udGludWU7XG4gICAgICBjb25zdCB7IHVuaXRzIH0gPSBleHRyYWN0VW5pdHMoZWwsIHsgaWRTdGFydDogdGhpcy5uZXh0SWQgfSk7XG4gICAgICBmb3IgKGNvbnN0IHVuaXQgb2YgdW5pdHMpIHtcbiAgICAgICAgaWYgKHRoaXMudW5pdHMuaGFzKHVuaXQuaWQpKSBjb250aW51ZTtcbiAgICAgICAgdGhpcy51bml0cy5zZXQodW5pdC5pZCwgdW5pdCk7XG4gICAgICAgIGZyZXNoLnB1c2godW5pdCk7XG4gICAgICB9XG4gICAgICB0aGlzLm5leHRJZCArPSB1bml0cy5sZW5ndGg7XG4gICAgfVxuICAgIGlmICghZnJlc2gubGVuZ3RoKSByZXR1cm47XG4gICAgZm9yIChjb25zdCB1bml0IG9mIGZyZXNoKSB0aGlzLmluamVjdG9yLmFkZFBsYWNlaG9sZGVyKHVuaXQpO1xuICAgIHRoaXMuc3luY1dpZGdldCgpO1xuICAgIHZvaWQgdGhpcy50cmFuc2xhdGVVbml0cyhwcmlvcml0aXplVW5pdHMoZnJlc2gsIHdpbmRvdy5pbm5lckhlaWdodCkpO1xuICB9XG5cbiAgcHJpdmF0ZSBvblRleHRDaGFuZ2VkKG5vZGU6IFRleHQpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5zdGF0dXMgIT09ICd0cmFuc2xhdGluZycgJiYgdGhpcy5zdGF0dXMgIT09ICdkb25lJykgcmV0dXJuO1xuICAgIGNvbnN0IG93bmVyID0gWy4uLnRoaXMudW5pdHMudmFsdWVzKCldLmZpbmQoKHUpID0+IHUuZWwuY29udGFpbnMobm9kZSkpO1xuICAgIGlmICghb3duZXIpIHJldHVybjtcbiAgICBjb25zdCB7IHVuaXRzIH0gPSBleHRyYWN0VW5pdHMob3duZXIuZWwsIHsgaWRTdGFydDogMSwgaWdub3JlTWFya3M6IHRydWUgfSk7XG4gICAgY29uc3QgZnJlc2ggPSB1bml0c1swXTtcbiAgICBpZiAoIWZyZXNoIHx8IGZyZXNoLnNlZ21lbnRzLmpvaW4oJ1xcbicpID09PSBvd25lci5zZWdtZW50cy5qb2luKCdcXG4nKSkgcmV0dXJuO1xuICAgIGZyZXNoLmlkID0gb3duZXIuaWQ7XG4gICAgdGhpcy51bml0cy5zZXQob3duZXIuaWQsIGZyZXNoKTtcbiAgICB0aGlzLmluamVjdG9yLnNldFBlbmRpbmcob3duZXIuaWQpO1xuICAgIHZvaWQgdGhpcy50cmFuc2xhdGVVbml0cyhbZnJlc2hdKTtcbiAgfVxuXG4gIHByaXZhdGUgb25DbGljayhlOiBFdmVudCk6IHZvaWQge1xuICAgIGNvbnN0IHRhcmdldCA9IGUudGFyZ2V0IGFzIEVsZW1lbnQgfCBudWxsO1xuICAgIGNvbnN0IGJsb2NrID0gdGFyZ2V0Py5jbG9zZXN0Py4oJy5idC10cmFuc1tkYXRhLWJ0LXN0YXRlPVwiZXJyb3JcIl0nKSBhcyBIVE1MRWxlbWVudCB8IG51bGw7XG4gICAgaWYgKCFibG9jaykgcmV0dXJuO1xuICAgIGNvbnN0IHVpZCA9IGJsb2NrLmRhdGFzZXQuYnRGb3I7XG4gICAgY29uc3QgdW5pdCA9IHVpZCA/IHRoaXMudW5pdHMuZ2V0KHVpZCkgOiB1bmRlZmluZWQ7XG4gICAgaWYgKCF1bml0KSByZXR1cm47XG4gICAgdGhpcy5pbmplY3Rvci5zZXRQZW5kaW5nKHVuaXQuaWQpO1xuICAgIHZvaWQgdGhpcy50cmFuc2xhdGVVbml0cyhbdW5pdF0pO1xuICB9XG5cbiAgcHJpdmF0ZSBpc093bk5vZGUobm9kZTogTm9kZSk6IGJvb2xlYW4ge1xuICAgIGNvbnN0IGVsID0gbm9kZS5ub2RlVHlwZSA9PT0gMSA/IChub2RlIGFzIEVsZW1lbnQpIDogbm9kZS5wYXJlbnRFbGVtZW50O1xuICAgIGlmICghZWwpIHJldHVybiBmYWxzZTtcbiAgICByZXR1cm4gQm9vbGVhbihlbC5jbG9zZXN0KCcuYnQtdHJhbnMsIC5idC13cmFwLCAuYnQtb3JpZywgI2J0LXdpZGdldC1ob3N0JykpO1xuICB9XG5cbiAgcHJpdmF0ZSB3YXRjaE5hdmlnYXRpb24oKTogdm9pZCB7XG4gICAgY29uc3QgbmF2ID0gKHdpbmRvdyBhcyB1bmtub3duIGFzIHsgbmF2aWdhdGlvbj86IHsgYWRkRXZlbnRMaXN0ZW5lcih0eXBlOiBzdHJpbmcsIGNiOiAoKSA9PiB2b2lkKTogdm9pZCB9IH0pLm5hdmlnYXRpb247XG4gICAgaWYgKG5hdj8uYWRkRXZlbnRMaXN0ZW5lcikgbmF2LmFkZEV2ZW50TGlzdGVuZXIoJ25hdmlnYXRlJywgKCkgPT4gdGhpcy5vblVybENoYW5nZSgpKTtcbiAgICBzZXRJbnRlcnZhbCgoKSA9PiB0aGlzLm9uVXJsQ2hhbmdlKCksIDUwMCk7XG4gIH1cblxuICBwcml2YXRlIG9uVXJsQ2hhbmdlKCk6IHZvaWQge1xuICAgIGNvbnN0IGtleSA9IGAke2xvY2F0aW9uLm9yaWdpbn0ke2xvY2F0aW9uLnBhdGhuYW1lfSR7bG9jYXRpb24uc2VhcmNofWA7XG4gICAgaWYgKGtleSA9PT0gdGhpcy51cmwpIHJldHVybjtcbiAgICB0aGlzLnVybCA9IGtleTtcbiAgICBpZiAodGhpcy5zdGF0dXMgPT09ICd0cmFuc2xhdGluZycgfHwgdGhpcy5zdGF0dXMgPT09ICdkb25lJykge1xuICAgICAgdGhpcy5zdG9wKCk7XG4gICAgICB2b2lkIHRoaXMuc3RhcnQoKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5zeW5jV2lkZ2V0KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzeW5jV2lkZ2V0KCk6IHZvaWQge1xuICAgIHRoaXMud2lkZ2V0Py51cGRhdGUoe1xuICAgICAgc3RhdHVzOiB0aGlzLnN0YXR1cyxcbiAgICAgIGRvbmU6IHRoaXMuZG9uZUlkcy5zaXplLFxuICAgICAgdG90YWw6IHRoaXMudW5pdHMuc2l6ZSxcbiAgICAgIG1vZGU6IHRoaXMuc2V0dGluZ3MuZGlzcGxheU1vZGUsXG4gICAgICBhbHdheXNUcmFuc2xhdGU6IHRoaXMuc2V0dGluZ3MuYWx3YXlzVHJhbnNsYXRlSG9zdHMuaW5jbHVkZXMobG9jYXRpb24uaG9zdG5hbWUpLFxuICAgICAgcG9zaXRpb246IHRoaXMuc2V0dGluZ3Mud2lkZ2V0UG9zaXRpb24sXG4gICAgICBtZXNzYWdlOiB0aGlzLm1lc3NhZ2UsXG4gICAgfSk7XG4gIH1cbn1cblxuY29uc3QgZ2xvYmFsUmVmID0gd2luZG93IGFzIHVua25vd24gYXMgeyBfX2J0VHJhbnNsYXRvcj86IFBhZ2VUcmFuc2xhdG9yIH07XG5pZiAoIWdsb2JhbFJlZi5fX2J0VHJhbnNsYXRvcikge1xuICBnbG9iYWxSZWYuX19idFRyYW5zbGF0b3IgPSBuZXcgUGFnZVRyYW5zbGF0b3IoZG9jdW1lbnQpO1xuICB2b2lkIGdsb2JhbFJlZi5fX2J0VHJhbnNsYXRvci5pbml0KCk7XG59XG4iXSwKICAibWFwcGluZ3MiOiAiOzs7QUFnQk8sTUFBTSxTQUFTO0FBQUEsSUFDcEIsaUJBQWlCO0FBQUEsSUFDakIsaUJBQWlCO0FBQUEsSUFDakIsWUFBWTtBQUFBLElBQ1osWUFBWTtBQUFBLElBQ1osaUJBQWlCO0FBQUEsSUFDakIsaUJBQWlCO0FBQUEsSUFDakIsaUJBQWlCO0FBQUEsSUFDakIsa0JBQWtCO0FBQUEsSUFDbEIsYUFBYTtBQUFBLElBQ2IsWUFBWTtBQUFBLElBQ1osV0FBVyxDQUFDLEtBQU0sS0FBTSxHQUFJO0FBQUEsRUFDOUI7OztBQzFCTyxXQUFTLFlBQXdDLE9BQW1CO0FBQ3pFLFVBQU0sTUFBYSxDQUFDO0FBQ3BCLFFBQUksTUFBVyxDQUFDO0FBQ2hCLFFBQUksUUFBUTtBQUNaLFFBQUksV0FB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QUFDO0FBQUEsSUFDbEM7QUFBQSxJQUVRLFFBQVEsR0FBZ0I7QUFDOUIsWUFBTSxTQUFTLEVBQUU7QUFDakIsWUFBTSxRQUFRLFFBQVEsVUFBVSxrQ0FBa0M7QUFDbEUsVUFBSSxDQUFDLE1BQU87QUFDWixZQUFNLE1BQU0sTUFBTSxRQUFRO0FBQzFCLFlBQU0sT0FBTyxNQUFNLEtBQUssTUFBTSxJQUFJLEdBQUcsSUFBSTtBQUN6QyxVQUFJLENBQUMsS0FBTTtBQUNYLFdBQUssU0FBUyxXQUFXLEtBQUssRUFBRTtBQUNoQyxXQUFLLEtBQUssZUFBZSxDQUFDLElBQUksQ0FBQztBQUFBLElBQ2pDO0FBQUEsSUFFUSxVQUFVLE1BQXFCO0FBQ3JDLFlBQU0sS0FBSyxLQUFLLGFBQWEsSUFBSyxPQUFtQixLQUFLO0FBQzFELFVBQUksQ0FBQyxHQUFJLFFBQU87QUFDaEIsYUFBTyxRQUFRLEdBQUcsUUFBUSxnREFBZ0QsQ0FBQztBQUFBLElBQzdFO0FBQUEsSUFFUSxrQkFBd0I7QUFDOUIsWUFBTSxNQUFPLE9BQWdHO0FBQzdHLFVBQUksS0FBSyxpQkFBa0IsS0FBSSxpQkFBaUIsWUFBWSxNQUFNLEtBQUssWUFBWSxDQUFDO0FBQ3BGLGtCQUFZLE1BQU0sS0FBSyxZQUFZLEdBQUcsR0FBRztBQUFBLElBQzNDO0FBQUEsSUFFUSxjQUFvQjtBQUMxQixZQUFNLE1BQU0sR0FBRyxTQUFTLE1BQU0sR0FBRyxTQUFTLFFBQVEsR0FBRyxTQUFTLE1BQU07QUFDcEUsVUFBSSxRQUFRLEtBQUssSUFBSztBQUN0QixXQUFLLE1BQU07QUFDWCxVQUFJLEtBQUssV0FBVyxpQkFBaUIsS0FBSyxXQUFXLFFBQVE7QUFDM0QsYUFBSyxLQUFLO0FBQ1YsYUFBSyxLQUFLLE1BQU07QUFBQSxNQUNsQixPQUFPO0FBQ0wsYUFBSyxXQUFXO0FBQUEsTUFDbEI7QUFBQSxJQUNGO0FBQUEsSUFFUSxhQUFtQjtBQUN6QixXQUFLLFFBQVEsT0FBTztBQUFBLFFBQ2xCLFFBQVEsS0FBSztBQUFBLFFBQ2IsTUFBTSxLQUFLLFFBQVE7QUFBQSxRQUNuQixPQUFPLEtBQUssTUFBTTtBQUFBLFFBQ2xCLE1BQU0sS0FBSyxTQUFTO0FBQUEsUUFDcEIsaUJBQWlCLEtBQUssU0FBUyxxQkFBcUIsU0FBUyxTQUFTLFFBQVE7QUFBQSxRQUM5RSxVQUFVLEtBQUssU0FBUztBQUFBLFFBQ3hCLFNBQVMsS0FBSztBQUFBLE1BQ2hCLENBQUM7QUFBQSxJQUNIO0FBQUEsRUFDRjtBQUVBLE1BQU0sWUFBWTtBQUNsQixNQUFJLENBQUMsVUFBVSxnQkFBZ0I7QUFDN0IsY0FBVSxpQkFBaUIsSUFBSSxlQUFlLFFBQVE7QUFDdEQsU0FBSyxVQUFVLGVBQWUsS0FBSztBQUFBLEVBQ3JDOyIsCiAgIm5hbWVzIjogWyJURVhUX05PREUiXQp9Cg==
