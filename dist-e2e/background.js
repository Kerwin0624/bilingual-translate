// src/shared/constants.ts
var TARGET_LANG = "zh-CN";
var DEFAULT_SETTINGS = {
  apiKey: "",
  baseUrl: "https://api.minimaxi.com/v1",
  model: "MiniMax-M3.1-Flash",
  reasoningEffort: "max",
  displayMode: "bilingual",
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: "bottom-right",
  hasApiKey: false
};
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
var SYSTEM_PROMPT = `\u4F60\u662F\u4E13\u4E1A\u7684\u4E2D\u6587\u8BD1\u8005\u3002\u7528\u6237\u4F1A\u7ED9\u4F60\u4E00\u4E2A JSON \u6570\u7EC4\uFF0C\u6570\u7EC4\u6BCF\u4E2A\u5143\u7D20\u662F\u4E00\u6BB5\u5F85\u7FFB\u8BD1\u7684\u6587\u672C\u3002
\u8BF7\u628A\u6BCF\u4E2A\u5143\u7D20\u7FFB\u8BD1\u6210\u7B80\u4F53\u4E2D\u6587\uFF08zh-CN\uFF09\u3002
\u89C4\u5219\uFF1A
1. \u53EA\u8F93\u51FA\u4E00\u4E2A JSON \u6570\u7EC4\uFF0C\u4E0D\u8981\u8F93\u51FA\u4EFB\u4F55\u89E3\u91CA\u3001\u524D\u540E\u7F00\u6216 Markdown \u4EE3\u7801\u5757\u3002
2. \u8F93\u51FA\u6570\u7EC4\u7684\u5143\u7D20\u6570\u91CF\u548C\u987A\u5E8F\u5FC5\u987B\u4E0E\u8F93\u5165\u5B8C\u5168\u4E00\u81F4\u3002
3. \u4FDD\u7559\u516C\u53F8\u540D\u3001\u4EA7\u54C1\u540D\u3001\u578B\u53F7\u3001\u7F29\u5199\u7684\u539F\u6587\uFF08\u5982 NVIDIA\u3001GPU\u3001SLA\uFF09\uFF1B\u9996\u6B21\u51FA\u73B0\u65F6\u53EF\u5199\u6210\u300C\u539F\u6587\uFF08\u4E2D\u6587\uFF09\u300D\uFF0C\u5176\u540E\u7528\u539F\u6587\u3002
4. \u6570\u5B57\u3001\u65E5\u671F\u3001\u91D1\u989D\u6309\u4E2D\u6587\u4E60\u60EF\u4E66\u5199\uFF08\u5982 2026 \u5E74 11 \u6708 30 \u65E5\uFF09\u3002
5. \u539F\u6587\u5DF2\u662F\u4E2D\u6587\u7684\u5143\u7D20\u539F\u6837\u8FD4\u56DE\u3002`;
var PRICES = {
  "MiniMax-M3.1-Flash": { input: 1, output: 4 },
  "MiniMax-M3": { input: 2.1, output: 8.4 }
};

// src/background/cache.ts
var PREFIX = "c:";
var TranslationCache = class _TranslationCache {
  storage;
  maxEntries;
  now;
  constructor(storage, maxEntries = LIMITS.cacheMaxEntries, now = Date.now) {
    this.storage = storage;
    this.maxEntries = maxEntries;
    this.now = now;
  }
  static key(hash) {
    return `${PREFIX}${hash}`;
  }
  async getMany(hashes) {
    const out = /* @__PURE__ */ new Map();
    if (!hashes.length) return out;
    const keys = hashes.map(_TranslationCache.key);
    const raw = await this.storage.get(keys);
    hashes.forEach((hash, i) => {
      const entry = raw[keys[i]];
      if (entry && typeof entry.t === "string") out.set(hash, entry.t);
    });
    return out;
  }
  async setMany(entries) {
    if (!entries.size) return;
    const keys = [...entries.keys()].map(_TranslationCache.key);
    const existing = await this.storage.get(keys);
    const at = this.now();
    const payload = {};
    let fresh = 0;
    let i = 0;
    for (const [, text] of entries) {
      const key = keys[i++];
      payload[key] = { t: text, at };
      if (!(key in existing)) fresh++;
    }
    await this.storage.set(payload);
    const total = await this.countEntries() + fresh;
    if (total > this.maxEntries) await this.evict();
  }
  async size() {
    return this.countEntries();
  }
  async clear() {
    const all = await this.storage.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(PREFIX));
    if (keys.length) await this.storage.remove(keys);
  }
  async countEntries() {
    const all = await this.storage.get(null);
    return Object.keys(all).filter((k) => k.startsWith(PREFIX)).length;
  }
  async evict() {
    const all = await this.storage.get(null);
    const entries = Object.entries(all).filter(([k]) => k.startsWith(PREFIX)).map(([k, v]) => ({ k, at: v.at ?? 0 })).sort((a, b) => a.at - b.at);
    const drop = Math.ceil(entries.length * 0.2);
    if (drop > 0) await this.storage.remove(entries.slice(0, drop).map((e) => e.k));
  }
};

// src/background/queue.ts
var TaskQueue = class {
  active = 0;
  waiting = [];
  concurrency;
  constructor(concurrency) {
    this.concurrency = concurrency;
  }
  async run(task) {
    if (this.active >= this.concurrency) {
      await new Promise((resolve) => this.waiting.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.waiting.shift();
      if (next) next();
    }
  }
};

// src/background/settings.ts
var KEY = "settings";
async function getSettings() {
  const raw = (await chrome.storage.local.get(KEY))[KEY];
  const merged = { ...DEFAULT_SETTINGS, ...raw ?? {} };
  merged.hasApiKey = merged.apiKey.trim().length > 0;
  return merged;
}
async function getPublicSettings() {
  const { apiKey: _apiKey, baseUrl: _baseUrl, ...pub } = await getSettings();
  return pub;
}
async function saveSettings(patch) {
  const next = { ...await getSettings(), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return getSettings();
}

// src/shared/hash.ts
async function sha256Hex(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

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

// src/background/usage.ts
var KEY2 = "usage";
function monthOf(now) {
  return now.toISOString().slice(0, 7);
}
function empty(month) {
  return { month, requests: 0, promptTokens: 0, completionTokens: 0 };
}
async function recordUsage(promptTokens, completionTokens, now = /* @__PURE__ */ new Date()) {
  const month = monthOf(now);
  const cur = (await chrome.storage.local.get(KEY2))[KEY2];
  const base = cur && cur.month === month ? cur : empty(month);
  const next = {
    month,
    requests: base.requests + 1,
    promptTokens: base.promptTokens + promptTokens,
    completionTokens: base.completionTokens + completionTokens
  };
  await chrome.storage.local.set({ [KEY2]: next });
}
function estimateCost(model, promptTokens, completionTokens) {
  const price = PRICES[model];
  if (!price) return 0;
  return promptTokens / 1e6 * price.input + completionTokens / 1e6 * price.output;
}
async function getUsage(model, now = /* @__PURE__ */ new Date()) {
  const month = monthOf(now);
  const cur = (await chrome.storage.local.get(KEY2))[KEY2];
  const record = cur && cur.month === month ? cur : empty(month);
  return { ...record, estimatedCost: estimateCost(model, record.promptTokens, record.completionTokens) };
}

// src/background/translator.ts
var FatalError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
var RetryableError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
var SplitError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
var unsupportedThinking = /* @__PURE__ */ new Set();
function thinkingParams(model, effort) {
  if (unsupportedThinking.has(model)) return {};
  if (/m3\.1/i.test(model)) return { reasoning_effort: effort === "off" ? "low" : effort };
  if (/(^|[-_])m3$/i.test(model)) return { thinking: { type: effort === "off" ? "disabled" : "adaptive" } };
  return {};
}
function buildRequestBody(texts, settings, thinking) {
  return {
    model: settings.model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(texts) }
    ],
    stream: false,
    max_completion_tokens: 32768,
    ...thinking
  };
}
function parseTranslations(content) {
  if (typeof content !== "string") return null;
  let text = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out = [];
  for (const item of parsed) {
    if (typeof item === "string") out.push(item);
    else if (item && typeof item === "object" && typeof item.text === "string") {
      out.push(item.text);
    } else return null;
  }
  return out;
}
function mapBaseResp(code, msg, hadThinking) {
  const detail = msg || `\u9519\u8BEF\u7801 ${code}`;
  switch (code) {
    case 1002:
    case 2045:
    case 2062:
      return new RetryableError("rate-limit", "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    case 1004:
    case 2049:
      return new FatalError("auth", "API Key \u65E0\u6548");
    case 1008:
    case 2053:
    case 2067:
      return new FatalError("balance", "\u8D26\u6237\u4F59\u989D\u4E0D\u8DB3");
    case 2022:
    case 2061:
    case 2068:
    case 2069:
      return new FatalError("model", "\u6A21\u578B\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u91CC\u66F4\u6362\u6A21\u578B");
    case 1026:
    case 1027:
      return new SplitError("sensitive", "\u5185\u5BB9\u65E0\u6CD5\u7FFB\u8BD1");
    case 2013:
      return hadThinking ? new SplitError("format", detail) : new FatalError("unknown", `\u53C2\u6570\u9519\u8BEF\uFF1A${detail}`);
    case 1e3:
    case 1001:
    case 1024:
    case 1033:
    case 2064:
    case 2066:
      return new RetryableError("network", "\u670D\u52A1\u6682\u65F6\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    default:
      return new RetryableError("network", detail);
  }
}
async function postJson(url, init, deps2) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.requestTimeoutMs);
  try {
    return await deps2.fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
async function callModel(texts, settings, deps2, allowThinking = true, record = true) {
  const thinking = allowThinking ? thinkingParams(settings.model, settings.reasoningEffort) : {};
  const hadThinking = Object.keys(thinking).length > 0;
  const res = await postJson(
    `${settings.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify(buildRequestBody(texts, settings, thinking))
    },
    deps2
  );
  if (res.status === 401 || res.status === 403) throw new FatalError("auth", "API Key \u65E0\u6548");
  if (res.status === 429) throw new RetryableError("rate-limit", "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
  if (!res.ok) throw new RetryableError("network", `\u670D\u52A1\u6682\u65F6\u4E0D\u53EF\u7528\uFF08HTTP ${res.status}\uFF09`);
  const json = await res.json();
  const code = json.base_resp?.status_code ?? 0;
  if (code !== 0) {
    if (code === 2013 && hadThinking) {
      unsupportedThinking.add(settings.model);
      return callModel(texts, settings, deps2, false, record);
    }
    throw mapBaseResp(code, json.base_resp?.status_msg, hadThinking);
  }
  const parsed = parseTranslations(json.choices?.[0]?.message?.content);
  if (!parsed || parsed.length !== texts.length) throw new SplitError("format", "\u6A21\u578B\u8FD4\u56DE\u683C\u5F0F\u4E0D\u6B63\u786E");
  if (record) {
    const record_ = deps2.recordUsage ?? recordUsage;
    await record_(json.usage?.prompt_tokens ?? 0, json.usage?.completion_tokens ?? 0);
  }
  return parsed;
}
async function attemptWithRetries(items, settings, deps2) {
  let attempt = 0;
  for (; ; ) {
    try {
      const texts = await callModel(items.map((i) => i.text), settings, deps2);
      return items.map((item, i) => ({ id: item.id, text: texts[i] }));
    } catch (e) {
      if (e instanceof FatalError) throw e;
      if (e instanceof SplitError) {
        if (e.code === "format" && attempt < 1) {
          attempt++;
          continue;
        }
        throw e;
      }
      if (e instanceof RetryableError && attempt < LIMITS.maxRetries) {
        await deps2.sleep(LIMITS.backoffMs[attempt]);
        attempt++;
        continue;
      }
      throw e;
    }
  }
}
async function translateBatch(items, settings, deps2) {
  try {
    return await attemptWithRetries(items, settings, deps2);
  } catch (e) {
    if (e instanceof SplitError && items.length > 1) {
      const mid = Math.ceil(items.length / 2);
      const left = await translateBatch(items.slice(0, mid), settings, deps2);
      const right = await translateBatch(items.slice(mid), settings, deps2);
      return [...left, ...right];
    }
    throw e;
  }
}
async function translateItems(items, deps2) {
  const settings = await deps2.getSettings();
  if (!settings.apiKey.trim()) return { ok: false, error: { code: "no-key", message: "\u672A\u8BBE\u7F6E API Key" } };
  if (!items.length) return { ok: true, results: [], failed: [] };
  const hashes = await Promise.all(
    items.map((it) => sha256Hex(`${settings.model}\0${settings.reasoningEffort}\0${TARGET_LANG}\0${it.text}`))
  );
  const cached = await deps2.cache.getMany(hashes);
  const results = [];
  const misses = [];
  items.forEach((item, i) => {
    const hit = cached.get(hashes[i]);
    if (hit !== void 0) results.push({ id: item.id, text: hit });
    else misses.push({ item, hash: hashes[i], text: item.text });
  });
  if (!misses.length) return { ok: true, results, failed: [] };
  const batches = planBatches(misses);
  const failed = [];
  const fresh = /* @__PURE__ */ new Map();
  const fatals = [];
  const jobs = batches.map(
    (batch) => deps2.queue.run(async () => {
      if (fatals.length) return;
      try {
        const out = await translateBatch(batch.map((m) => m.item), settings, deps2);
        out.forEach((r, i) => {
          results.push(r);
          fresh.set(batch[i].hash, r.text);
        });
      } catch (e) {
        if (e instanceof FatalError) {
          fatals.push({ code: e.code, message: e.message });
          return;
        }
        const known = e instanceof RetryableError || e instanceof SplitError;
        const code = known ? e.code : "unknown";
        const message = known ? e.message : "\u7FFB\u8BD1\u5931\u8D25";
        if (!known) console.warn("[bilingual-translate] \u672A\u9884\u671F\u9519\u8BEF", e);
        for (const m of batch) failed.push({ id: m.item.id, error: { code, message } });
      }
    })
  );
  await Promise.all(jobs);
  if (fatals.length) return { ok: false, error: fatals[0] };
  if (fresh.size) await deps2.cache.setMany(fresh);
  return { ok: true, results, failed };
}
async function testConnection(deps2) {
  const settings = await deps2.getSettings();
  const now = deps2.now ?? Date.now;
  const t0 = now();
  if (!settings.apiKey.trim()) return { ok: false, message: "\u672A\u8BBE\u7F6E API Key", latencyMs: 0 };
  try {
    await callModel(["Hello"], settings, deps2, true, false);
    return { ok: true, message: `\u8FDE\u63A5\u6210\u529F\uFF08${settings.model}\uFF09`, latencyMs: now() - t0 };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "\u8FDE\u63A5\u5931\u8D25", latencyMs: now() - t0 };
  }
}

// src/background/index.ts
var cache = new TranslationCache(chrome.storage.local);
var queue = new TaskQueue(LIMITS.concurrency);
var deps = {
  fetch: (input, init) => fetch(input, init),
  getSettings,
  cache,
  queue,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};
async function listModels() {
  const settings = await getSettings();
  if (!settings.apiKey.trim()) return { ok: false, models: [], message: "\u672A\u8BBE\u7F6E API Key" };
  try {
    const res = await fetch(`${settings.baseUrl.replace(/\/+$/, "")}/models`, {
      headers: { Authorization: `Bearer ${settings.apiKey}` }
    });
    if (!res.ok) return { ok: false, models: [], message: `\u83B7\u53D6\u6A21\u578B\u5217\u8868\u5931\u8D25\uFF08HTTP ${res.status}\uFF09` };
    const json = await res.json();
    const models = (json.data ?? []).map((m) => m.id ?? "").filter((id) => /^minimax-m\d/i.test(id));
    return { ok: true, models, message: `\u5171 ${models.length} \u4E2A\u6A21\u578B` };
  } catch (e) {
    return { ok: false, models: [], message: e instanceof Error ? e.message : "\u83B7\u53D6\u6A21\u578B\u5217\u8868\u5931\u8D25" };
  }
}
async function handle(msg) {
  switch (msg.type) {
    case "get-public-settings":
      return getPublicSettings();
    case "translate":
      return translateItems(msg.items, deps);
    case "test-connection":
      return testConnection(deps);
    case "list-models":
      return listModels();
    case "get-usage": {
      const settings = await getSettings();
      return getUsage(settings.model);
    }
    case "clear-cache":
      await cache.clear();
      return { ok: true };
    case "open-options":
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case "set-display-mode":
      await saveSettings({ displayMode: msg.mode });
      return { ok: true };
    case "set-always-translate": {
      const settings = await getSettings();
      const set = new Set(settings.alwaysTranslateHosts);
      if (msg.on) set.add(msg.host);
      else set.delete(msg.host);
      await saveSettings({ alwaysTranslateHosts: [...set] });
      return { ok: true };
    }
    default:
      return { ok: false, error: { code: "unknown", message: "\u672A\u77E5\u6D88\u606F" } };
  }
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handle(msg).then(
    sendResponse,
    (e) => sendResponse({ ok: false, error: { code: "unknown", message: e instanceof Error ? e.message : String(e) } })
  );
  return true;
});
chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});
chrome.commands.onCommand.addListener((command) => {
  if (command !== "toggle-translate") return;
  void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.id === void 0) return;
    void chrome.tabs.sendMessage(tab.id, { type: "toggle" }).catch(() => {
    });
  });
});
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL3NoYXJlZC9jb25zdGFudHMudHMiLCAiLi4vc3JjL2JhY2tncm91bmQvY2FjaGUudHMiLCAiLi4vc3JjL2JhY2tncm91bmQvcXVldWUudHMiLCAiLi4vc3JjL2JhY2tncm91bmQvc2V0dGluZ3MudHMiLCAiLi4vc3JjL3NoYXJlZC9oYXNoLnRzIiwgIi4uL3NyYy9jb250ZW50L2JhdGNoZXIudHMiLCAiLi4vc3JjL2JhY2tncm91bmQvdXNhZ2UudHMiLCAiLi4vc3JjL2JhY2tncm91bmQvdHJhbnNsYXRvci50cyIsICIuLi9zcmMvYmFja2dyb3VuZC9pbmRleC50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiaW1wb3J0IHR5cGUgeyBTZXR0aW5ncyB9IGZyb20gJy4vdHlwZXMudHMnO1xuXG5leHBvcnQgY29uc3QgVEFSR0VUX0xBTkcgPSAnemgtQ04nO1xuXG5leHBvcnQgY29uc3QgREVGQVVMVF9TRVRUSU5HUzogU2V0dGluZ3MgPSB7XG4gIGFwaUtleTogJycsXG4gIGJhc2VVcmw6ICdodHRwczovL2FwaS5taW5pbWF4aS5jb20vdjEnLFxuICBtb2RlbDogJ01pbmlNYXgtTTMuMS1GbGFzaCcsXG4gIHJlYXNvbmluZ0VmZm9ydDogJ21heCcsXG4gIGRpc3BsYXlNb2RlOiAnYmlsaW5ndWFsJyxcbiAgYWx3YXlzVHJhbnNsYXRlSG9zdHM6IFtdLFxuICBkaXNhYmxlZEhvc3RzOiBbXSxcbiAgd2lkZ2V0UG9zaXRpb246ICdib3R0b20tcmlnaHQnLFxuICBoYXNBcGlLZXk6IGZhbHNlLFxufTtcblxuZXhwb3J0IGNvbnN0IExJTUlUUyA9IHtcbiAgZmlyc3RCYXRjaEl0ZW1zOiAzLFxuICBmaXJzdEJhdGNoQ2hhcnM6IDMwMCxcbiAgYmF0Y2hJdGVtczogMjAsXG4gIGJhdGNoQ2hhcnM6IDIwMDAsXG4gIG1heFVuaXRzUGVyUGFnZTogMzAwLFxuICBtYXhTZWdtZW50Q2hhcnM6IDEwMDAsXG4gIGNhY2hlTWF4RW50cmllczogNTAwMCxcbiAgcmVxdWVzdFRpbWVvdXRNczogMTgwXzAwMCxcbiAgY29uY3VycmVuY3k6IDIsXG4gIG1heFJldHJpZXM6IDMsXG4gIGJhY2tvZmZNczogWzEwMDAsIDIwMDAsIDQwMDBdLFxufSBhcyBjb25zdDtcblxuZXhwb3J0IGNvbnN0IFNZU1RFTV9QUk9NUFQgPSBgXHU0RjYwXHU2NjJGXHU0RTEzXHU0RTFBXHU3Njg0XHU0RTJEXHU2NTg3XHU4QkQxXHU4MDA1XHUzMDAyXHU3NTI4XHU2MjM3XHU0RjFBXHU3RUQ5XHU0RjYwXHU0RTAwXHU0RTJBIEpTT04gXHU2NTcwXHU3RUM0XHVGRjBDXHU2NTcwXHU3RUM0XHU2QkNGXHU0RTJBXHU1MTQzXHU3RDIwXHU2NjJGXHU0RTAwXHU2QkI1XHU1Rjg1XHU3RkZCXHU4QkQxXHU3Njg0XHU2NTg3XHU2NzJDXHUzMDAyXG5cdThCRjdcdTYyOEFcdTZCQ0ZcdTRFMkFcdTUxNDNcdTdEMjBcdTdGRkJcdThCRDFcdTYyMTBcdTdCODBcdTRGNTNcdTRFMkRcdTY1ODdcdUZGMDh6aC1DTlx1RkYwOVx1MzAwMlxuXHU4OUM0XHU1MjE5XHVGRjFBXG4xLiBcdTUzRUFcdThGOTNcdTUxRkFcdTRFMDBcdTRFMkEgSlNPTiBcdTY1NzBcdTdFQzRcdUZGMENcdTRFMERcdTg5ODFcdThGOTNcdTUxRkFcdTRFRkJcdTRGNTVcdTg5RTNcdTkxQ0FcdTMwMDFcdTUyNERcdTU0MEVcdTdGMDBcdTYyMTYgTWFya2Rvd24gXHU0RUUzXHU3ODAxXHU1NzU3XHUzMDAyXG4yLiBcdThGOTNcdTUxRkFcdTY1NzBcdTdFQzRcdTc2ODRcdTUxNDNcdTdEMjBcdTY1NzBcdTkxQ0ZcdTU0OENcdTk4N0FcdTVFOEZcdTVGQzVcdTk4N0JcdTRFMEVcdThGOTNcdTUxNjVcdTVCOENcdTUxNjhcdTRFMDBcdTgxRjRcdTMwMDJcbjMuIFx1NEZERFx1NzU1OVx1NTE2Q1x1NTNGOFx1NTQwRFx1MzAwMVx1NEVBN1x1NTRDMVx1NTQwRFx1MzAwMVx1NTc4Qlx1NTNGN1x1MzAwMVx1N0YyOVx1NTE5OVx1NzY4NFx1NTM5Rlx1NjU4N1x1RkYwOFx1NTk4MiBOVklESUFcdTMwMDFHUFVcdTMwMDFTTEFcdUZGMDlcdUZGMUJcdTk5OTZcdTZCMjFcdTUxRkFcdTczQjBcdTY1RjZcdTUzRUZcdTUxOTlcdTYyMTBcdTMwMENcdTUzOUZcdTY1ODdcdUZGMDhcdTRFMkRcdTY1ODdcdUZGMDlcdTMwMERcdUZGMENcdTUxNzZcdTU0MEVcdTc1MjhcdTUzOUZcdTY1ODdcdTMwMDJcbjQuIFx1NjU3MFx1NUI1N1x1MzAwMVx1NjVFNVx1NjcxRlx1MzAwMVx1OTFEMVx1OTg5RFx1NjMwOVx1NEUyRFx1NjU4N1x1NEU2MFx1NjBFRlx1NEU2Nlx1NTE5OVx1RkYwOFx1NTk4MiAyMDI2IFx1NUU3NCAxMSBcdTY3MDggMzAgXHU2NUU1XHVGRjA5XHUzMDAyXG41LiBcdTUzOUZcdTY1ODdcdTVERjJcdTY2MkZcdTRFMkRcdTY1ODdcdTc2ODRcdTUxNDNcdTdEMjBcdTUzOUZcdTY4MzdcdThGRDRcdTU2REVcdTMwMDJgO1xuXG5leHBvcnQgY29uc3QgUFJJQ0VTOiBSZWNvcmQ8c3RyaW5nLCB7IGlucHV0OiBudW1iZXI7IG91dHB1dDogbnVtYmVyIH0+ID0ge1xuICAnTWluaU1heC1NMy4xLUZsYXNoJzogeyBpbnB1dDogMS4wLCBvdXRwdXQ6IDQuMCB9LFxuICAnTWluaU1heC1NMyc6IHsgaW5wdXQ6IDIuMSwgb3V0cHV0OiA4LjQgfSxcbn07XG4iLCAiaW1wb3J0IHsgTElNSVRTIH0gZnJvbSAnLi4vc2hhcmVkL2NvbnN0YW50cy50cyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgU3RvcmFnZUxpa2Uge1xuICBnZXQoa2V5cz86IHN0cmluZyB8IHN0cmluZ1tdIHwgbnVsbCk6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+O1xuICBzZXQoaXRlbXM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogUHJvbWlzZTx2b2lkPjtcbiAgcmVtb3ZlKGtleXM6IHN0cmluZyB8IHN0cmluZ1tdKTogUHJvbWlzZTx2b2lkPjtcbn1cblxuaW50ZXJmYWNlIEVudHJ5IHtcbiAgdDogc3RyaW5nO1xuICBhdDogbnVtYmVyO1xufVxuXG5jb25zdCBQUkVGSVggPSAnYzonO1xuXG5leHBvcnQgY2xhc3MgVHJhbnNsYXRpb25DYWNoZSB7XG4gIHByaXZhdGUgc3RvcmFnZTogU3RvcmFnZUxpa2U7XG4gIHByaXZhdGUgbWF4RW50cmllczogbnVtYmVyO1xuICBwcml2YXRlIG5vdzogKCkgPT4gbnVtYmVyO1xuXG4gIGNvbnN0cnVjdG9yKHN0b3JhZ2U6IFN0b3JhZ2VMaWtlLCBtYXhFbnRyaWVzOiBudW1iZXIgPSBMSU1JVFMuY2FjaGVNYXhFbnRyaWVzLCBub3c6ICgpID0+IG51bWJlciA9IERhdGUubm93KSB7XG4gICAgdGhpcy5zdG9yYWdlID0gc3RvcmFnZTtcbiAgICB0aGlzLm1heEVudHJpZXMgPSBtYXhFbnRyaWVzO1xuICAgIHRoaXMubm93ID0gbm93O1xuICB9XG5cbiAgc3RhdGljIGtleShoYXNoOiBzdHJpbmcpOiBzdHJpbmcge1xuICAgIHJldHVybiBgJHtQUkVGSVh9JHtoYXNofWA7XG4gIH1cblxuICBhc3luYyBnZXRNYW55KGhhc2hlczogc3RyaW5nW10pOiBQcm9taXNlPE1hcDxzdHJpbmcsIHN0cmluZz4+IHtcbiAgICBjb25zdCBvdXQgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nPigpO1xuICAgIGlmICghaGFzaGVzLmxlbmd0aCkgcmV0dXJuIG91dDtcbiAgICBjb25zdCBrZXlzID0gaGFzaGVzLm1hcChUcmFuc2xhdGlvbkNhY2hlLmtleSk7XG4gICAgY29uc3QgcmF3ID0gYXdhaXQgdGhpcy5zdG9yYWdlLmdldChrZXlzKTtcbiAgICBoYXNoZXMuZm9yRWFjaCgoaGFzaCwgaSkgPT4ge1xuICAgICAgY29uc3QgZW50cnkgPSByYXdba2V5c1tpXSFdIGFzIEVudHJ5IHwgdW5kZWZpbmVkO1xuICAgICAgaWYgKGVudHJ5ICYmIHR5cGVvZiBlbnRyeS50ID09PSAnc3RyaW5nJykgb3V0LnNldChoYXNoLCBlbnRyeS50KTtcbiAgICB9KTtcbiAgICByZXR1cm4gb3V0O1xuICB9XG5cbiAgYXN5bmMgc2V0TWFueShlbnRyaWVzOiBNYXA8c3RyaW5nLCBzdHJpbmc+KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKCFlbnRyaWVzLnNpemUpIHJldHVybjtcbiAgICBjb25zdCBrZXlzID0gWy4uLmVudHJpZXMua2V5cygpXS5tYXAoVHJhbnNsYXRpb25DYWNoZS5rZXkpO1xuICAgIGNvbnN0IGV4aXN0aW5nID0gYXdhaXQgdGhpcy5zdG9yYWdlLmdldChrZXlzKTtcbiAgICBjb25zdCBhdCA9IHRoaXMubm93KCk7XG4gICAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgRW50cnk+ID0ge307XG4gICAgbGV0IGZyZXNoID0gMDtcbiAgICBsZXQgaSA9IDA7XG4gICAgZm9yIChjb25zdCBbLCB0ZXh0XSBvZiBlbnRyaWVzKSB7XG4gICAgICBjb25zdCBrZXkgPSBrZXlzW2krK10hO1xuICAgICAgcGF5bG9hZFtrZXldID0geyB0OiB0ZXh0LCBhdCB9O1xuICAgICAgaWYgKCEoa2V5IGluIGV4aXN0aW5nKSkgZnJlc2grKztcbiAgICB9XG4gICAgYXdhaXQgdGhpcy5zdG9yYWdlLnNldChwYXlsb2FkKTtcbiAgICBjb25zdCB0b3RhbCA9IChhd2FpdCB0aGlzLmNvdW50RW50cmllcygpKSArIGZyZXNoO1xuICAgIGlmICh0b3RhbCA+IHRoaXMubWF4RW50cmllcykgYXdhaXQgdGhpcy5ldmljdCgpO1xuICB9XG5cbiAgYXN5bmMgc2l6ZSgpOiBQcm9taXNlPG51bWJlcj4ge1xuICAgIHJldHVybiB0aGlzLmNvdW50RW50cmllcygpO1xuICB9XG5cbiAgYXN5bmMgY2xlYXIoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgYWxsID0gYXdhaXQgdGhpcy5zdG9yYWdlLmdldChudWxsKTtcbiAgICBjb25zdCBrZXlzID0gT2JqZWN0LmtleXMoYWxsKS5maWx0ZXIoKGspID0+IGsuc3RhcnRzV2l0aChQUkVGSVgpKTtcbiAgICBpZiAoa2V5cy5sZW5ndGgpIGF3YWl0IHRoaXMuc3RvcmFnZS5yZW1vdmUoa2V5cyk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGNvdW50RW50cmllcygpOiBQcm9taXNlPG51bWJlcj4ge1xuICAgIGNvbnN0IGFsbCA9IGF3YWl0IHRoaXMuc3RvcmFnZS5nZXQobnVsbCk7XG4gICAgcmV0dXJuIE9iamVjdC5rZXlzKGFsbCkuZmlsdGVyKChrKSA9PiBrLnN0YXJ0c1dpdGgoUFJFRklYKSkubGVuZ3RoO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBldmljdCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBhbGwgPSBhd2FpdCB0aGlzLnN0b3JhZ2UuZ2V0KG51bGwpO1xuICAgIGNvbnN0IGVudHJpZXMgPSBPYmplY3QuZW50cmllcyhhbGwpXG4gICAgICAuZmlsdGVyKChba10pID0+IGsuc3RhcnRzV2l0aChQUkVGSVgpKVxuICAgICAgLm1hcCgoW2ssIHZdKSA9PiAoeyBrLCBhdDogKHYgYXMgRW50cnkpLmF0ID8/IDAgfSkpXG4gICAgICAuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpO1xuICAgIGNvbnN0IGRyb3AgPSBNYXRoLmNlaWwoZW50cmllcy5sZW5ndGggKiAwLjIpO1xuICAgIGlmIChkcm9wID4gMCkgYXdhaXQgdGhpcy5zdG9yYWdlLnJlbW92ZShlbnRyaWVzLnNsaWNlKDAsIGRyb3ApLm1hcCgoZSkgPT4gZS5rKSk7XG4gIH1cbn1cbiIsICJleHBvcnQgY2xhc3MgVGFza1F1ZXVlIHtcbiAgcHJpdmF0ZSBhY3RpdmUgPSAwO1xuICBwcml2YXRlIHdhaXRpbmc6IEFycmF5PCgpID0+IHZvaWQ+ID0gW107XG4gIHByaXZhdGUgY29uY3VycmVuY3k6IG51bWJlcjtcblxuICBjb25zdHJ1Y3Rvcihjb25jdXJyZW5jeTogbnVtYmVyKSB7XG4gICAgdGhpcy5jb25jdXJyZW5jeSA9IGNvbmN1cnJlbmN5O1xuICB9XG5cbiAgYXN5bmMgcnVuPFQ+KHRhc2s6ICgpID0+IFByb21pc2U8VD4pOiBQcm9taXNlPFQ+IHtcbiAgICBpZiAodGhpcy5hY3RpdmUgPj0gdGhpcy5jb25jdXJyZW5jeSkge1xuICAgICAgYXdhaXQgbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHRoaXMud2FpdGluZy5wdXNoKHJlc29sdmUpKTtcbiAgICB9XG4gICAgdGhpcy5hY3RpdmUrKztcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIGF3YWl0IHRhc2soKTtcbiAgICB9IGZpbmFsbHkge1xuICAgICAgdGhpcy5hY3RpdmUtLTtcbiAgICAgIGNvbnN0IG5leHQgPSB0aGlzLndhaXRpbmcuc2hpZnQoKTtcbiAgICAgIGlmIChuZXh0KSBuZXh0KCk7XG4gICAgfVxuICB9XG59XG4iLCAiaW1wb3J0IHsgREVGQVVMVF9TRVRUSU5HUyB9IGZyb20gJy4uL3NoYXJlZC9jb25zdGFudHMudHMnO1xuaW1wb3J0IHR5cGUgeyBQdWJsaWNTZXR0aW5ncywgU2V0dGluZ3MgfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuXG5jb25zdCBLRVkgPSAnc2V0dGluZ3MnO1xuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2V0U2V0dGluZ3MoKTogUHJvbWlzZTxTZXR0aW5ncz4ge1xuICBjb25zdCByYXcgPSAoYXdhaXQgY2hyb21lLnN0b3JhZ2UubG9jYWwuZ2V0KEtFWSkpW0tFWV0gYXMgUGFydGlhbDxTZXR0aW5ncz4gfCB1bmRlZmluZWQ7XG4gIGNvbnN0IG1lcmdlZDogU2V0dGluZ3MgPSB7IC4uLkRFRkFVTFRfU0VUVElOR1MsIC4uLihyYXcgPz8ge30pIH07XG4gIG1lcmdlZC5oYXNBcGlLZXkgPSBtZXJnZWQuYXBpS2V5LnRyaW0oKS5sZW5ndGggPiAwO1xuICByZXR1cm4gbWVyZ2VkO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2V0UHVibGljU2V0dGluZ3MoKTogUHJvbWlzZTxQdWJsaWNTZXR0aW5ncz4ge1xuICBjb25zdCB7IGFwaUtleTogX2FwaUtleSwgYmFzZVVybDogX2Jhc2VVcmwsIC4uLnB1YiB9ID0gYXdhaXQgZ2V0U2V0dGluZ3MoKTtcbiAgcmV0dXJuIHB1Yjtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVTZXR0aW5ncyhwYXRjaDogUGFydGlhbDxTZXR0aW5ncz4pOiBQcm9taXNlPFNldHRpbmdzPiB7XG4gIGNvbnN0IG5leHQgPSB7IC4uLihhd2FpdCBnZXRTZXR0aW5ncygpKSwgLi4ucGF0Y2ggfTtcbiAgYXdhaXQgY2hyb21lLnN0b3JhZ2UubG9jYWwuc2V0KHsgW0tFWV06IG5leHQgfSk7XG4gIHJldHVybiBnZXRTZXR0aW5ncygpO1xufVxuIiwgImV4cG9ydCBhc3luYyBmdW5jdGlvbiBzaGEyNTZIZXgoaW5wdXQ6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nPiB7XG4gIGNvbnN0IGRhdGEgPSBuZXcgVGV4dEVuY29kZXIoKS5lbmNvZGUoaW5wdXQpO1xuICBjb25zdCBkaWdlc3QgPSBhd2FpdCBjcnlwdG8uc3VidGxlLmRpZ2VzdCgnU0hBLTI1NicsIGRhdGEpO1xuICByZXR1cm4gQXJyYXkuZnJvbShuZXcgVWludDhBcnJheShkaWdlc3QpKVxuICAgIC5tYXAoKGIpID0+IGIudG9TdHJpbmcoMTYpLnBhZFN0YXJ0KDIsICcwJykpXG4gICAgLmpvaW4oJycpO1xufVxuIiwgImltcG9ydCB7IExJTUlUUyB9IGZyb20gJy4uL3NoYXJlZC9jb25zdGFudHMudHMnO1xuXG5leHBvcnQgZnVuY3Rpb24gcGxhbkJhdGNoZXM8VCBleHRlbmRzIHsgdGV4dDogc3RyaW5nIH0+KGl0ZW1zOiBUW10pOiBUW11bXSB7XG4gIGNvbnN0IG91dDogVFtdW10gPSBbXTtcbiAgbGV0IGN1cjogVFtdID0gW107XG4gIGxldCBjaGFycyA9IDA7XG4gIGxldCBtYXhJdGVtczogbnVtYmVyID0gTElNSVRTLmZpcnN0QmF0Y2hJdGVtcztcbiAgbGV0IG1heENoYXJzOiBudW1iZXIgPSBMSU1JVFMuZmlyc3RCYXRjaENoYXJzO1xuICBjb25zdCBmbHVzaCA9ICgpID0+IHtcbiAgICBpZiAoIWN1ci5sZW5ndGgpIHJldHVybjtcbiAgICBvdXQucHVzaChjdXIpO1xuICAgIGN1ciA9IFtdO1xuICAgIGNoYXJzID0gMDtcbiAgICBtYXhJdGVtcyA9IExJTUlUUy5iYXRjaEl0ZW1zO1xuICAgIG1heENoYXJzID0gTElNSVRTLmJhdGNoQ2hhcnM7XG4gIH07XG4gIGZvciAoY29uc3QgaXRlbSBvZiBpdGVtcykge1xuICAgIGlmIChjdXIubGVuZ3RoICYmIChjdXIubGVuZ3RoID49IG1heEl0ZW1zIHx8IGNoYXJzICsgaXRlbS50ZXh0Lmxlbmd0aCA+IG1heENoYXJzKSkgZmx1c2goKTtcbiAgICBjdXIucHVzaChpdGVtKTtcbiAgICBjaGFycyArPSBpdGVtLnRleHQubGVuZ3RoO1xuICB9XG4gIGZsdXNoKCk7XG4gIHJldHVybiBvdXQ7XG59XG4iLCAiaW1wb3J0IHsgUFJJQ0VTIH0gZnJvbSAnLi4vc2hhcmVkL2NvbnN0YW50cy50cyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgVXNhZ2VSZWNvcmQge1xuICBtb250aDogc3RyaW5nO1xuICByZXF1ZXN0czogbnVtYmVyO1xuICBwcm9tcHRUb2tlbnM6IG51bWJlcjtcbiAgY29tcGxldGlvblRva2VuczogbnVtYmVyO1xufVxuXG5jb25zdCBLRVkgPSAndXNhZ2UnO1xuXG5mdW5jdGlvbiBtb250aE9mKG5vdzogRGF0ZSk6IHN0cmluZyB7XG4gIHJldHVybiBub3cudG9JU09TdHJpbmcoKS5zbGljZSgwLCA3KTtcbn1cblxuZnVuY3Rpb24gZW1wdHkobW9udGg6IHN0cmluZyk6IFVzYWdlUmVjb3JkIHtcbiAgcmV0dXJuIHsgbW9udGgsIHJlcXVlc3RzOiAwLCBwcm9tcHRUb2tlbnM6IDAsIGNvbXBsZXRpb25Ub2tlbnM6IDAgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJlY29yZFVzYWdlKHByb21wdFRva2VuczogbnVtYmVyLCBjb21wbGV0aW9uVG9rZW5zOiBudW1iZXIsIG5vdzogRGF0ZSA9IG5ldyBEYXRlKCkpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgbW9udGggPSBtb250aE9mKG5vdyk7XG4gIGNvbnN0IGN1ciA9IChhd2FpdCBjaHJvbWUuc3RvcmFnZS5sb2NhbC5nZXQoS0VZKSlbS0VZXSBhcyBVc2FnZVJlY29yZCB8IHVuZGVmaW5lZDtcbiAgY29uc3QgYmFzZSA9IGN1ciAmJiBjdXIubW9udGggPT09IG1vbnRoID8gY3VyIDogZW1wdHkobW9udGgpO1xuICBjb25zdCBuZXh0OiBVc2FnZVJlY29yZCA9IHtcbiAgICBtb250aCxcbiAgICByZXF1ZXN0czogYmFzZS5yZXF1ZXN0cyArIDEsXG4gICAgcHJvbXB0VG9rZW5zOiBiYXNlLnByb21wdFRva2VucyArIHByb21wdFRva2VucyxcbiAgICBjb21wbGV0aW9uVG9rZW5zOiBiYXNlLmNvbXBsZXRpb25Ub2tlbnMgKyBjb21wbGV0aW9uVG9rZW5zLFxuICB9O1xuICBhd2FpdCBjaHJvbWUuc3RvcmFnZS5sb2NhbC5zZXQoeyBbS0VZXTogbmV4dCB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGVzdGltYXRlQ29zdChtb2RlbDogc3RyaW5nLCBwcm9tcHRUb2tlbnM6IG51bWJlciwgY29tcGxldGlvblRva2VuczogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgcHJpY2UgPSBQUklDRVNbbW9kZWxdO1xuICBpZiAoIXByaWNlKSByZXR1cm4gMDtcbiAgcmV0dXJuIChwcm9tcHRUb2tlbnMgLyAxZTYpICogcHJpY2UuaW5wdXQgKyAoY29tcGxldGlvblRva2VucyAvIDFlNikgKiBwcmljZS5vdXRwdXQ7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnZXRVc2FnZShtb2RlbDogc3RyaW5nLCBub3c6IERhdGUgPSBuZXcgRGF0ZSgpKTogUHJvbWlzZTxVc2FnZVJlY29yZCAmIHsgZXN0aW1hdGVkQ29zdDogbnVtYmVyIH0+IHtcbiAgY29uc3QgbW9udGggPSBtb250aE9mKG5vdyk7XG4gIGNvbnN0IGN1ciA9IChhd2FpdCBjaHJvbWUuc3RvcmFnZS5sb2NhbC5nZXQoS0VZKSlbS0VZXSBhcyBVc2FnZVJlY29yZCB8IHVuZGVmaW5lZDtcbiAgY29uc3QgcmVjb3JkID0gY3VyICYmIGN1ci5tb250aCA9PT0gbW9udGggPyBjdXIgOiBlbXB0eShtb250aCk7XG4gIHJldHVybiB7IC4uLnJlY29yZCwgZXN0aW1hdGVkQ29zdDogZXN0aW1hdGVDb3N0KG1vZGVsLCByZWNvcmQucHJvbXB0VG9rZW5zLCByZWNvcmQuY29tcGxldGlvblRva2VucykgfTtcbn1cbiIsICJpbXBvcnQgeyBMSU1JVFMsIFNZU1RFTV9QUk9NUFQsIFRBUkdFVF9MQU5HIH0gZnJvbSAnLi4vc2hhcmVkL2NvbnN0YW50cy50cyc7XG5pbXBvcnQgeyBzaGEyNTZIZXggfSBmcm9tICcuLi9zaGFyZWQvaGFzaC50cyc7XG5pbXBvcnQgdHlwZSB7XG4gIEZhaWxlZEl0ZW0sXG4gIFJlYXNvbmluZ0VmZm9ydCxcbiAgU2V0dGluZ3MsXG4gIFRyYW5zbGF0ZUVycm9yQ29kZSxcbiAgVHJhbnNsYXRlSXRlbSxcbiAgVHJhbnNsYXRlUmVzcG9uc2UsXG4gIFRyYW5zbGF0ZVJlc3VsdCxcbn0gZnJvbSAnLi4vc2hhcmVkL3R5cGVzLnRzJztcbmltcG9ydCB7IHBsYW5CYXRjaGVzIH0gZnJvbSAnLi4vY29udGVudC9iYXRjaGVyLnRzJztcbmltcG9ydCB7IFRyYW5zbGF0aW9uQ2FjaGUgfSBmcm9tICcuL2NhY2hlLnRzJztcbmltcG9ydCB7IFRhc2tRdWV1ZSB9IGZyb20gJy4vcXVldWUudHMnO1xuaW1wb3J0IHsgcmVjb3JkVXNhZ2UgYXMgZGVmYXVsdFJlY29yZFVzYWdlIH0gZnJvbSAnLi91c2FnZS50cyc7XG5cbmV4cG9ydCBjbGFzcyBGYXRhbEVycm9yIGV4dGVuZHMgRXJyb3Ige1xuICBjb2RlOiBUcmFuc2xhdGVFcnJvckNvZGU7XG5cbiAgY29uc3RydWN0b3IoY29kZTogVHJhbnNsYXRlRXJyb3JDb2RlLCBtZXNzYWdlOiBzdHJpbmcpIHtcbiAgICBzdXBlcihtZXNzYWdlKTtcbiAgICB0aGlzLmNvZGUgPSBjb2RlO1xuICB9XG59XG5cbmV4cG9ydCBjbGFzcyBSZXRyeWFibGVFcnJvciBleHRlbmRzIEVycm9yIHtcbiAgY29kZTogVHJhbnNsYXRlRXJyb3JDb2RlO1xuXG4gIGNvbnN0cnVjdG9yKGNvZGU6IFRyYW5zbGF0ZUVycm9yQ29kZSwgbWVzc2FnZTogc3RyaW5nKSB7XG4gICAgc3VwZXIobWVzc2FnZSk7XG4gICAgdGhpcy5jb2RlID0gY29kZTtcbiAgfVxufVxuXG5leHBvcnQgY2xhc3MgU3BsaXRFcnJvciBleHRlbmRzIEVycm9yIHtcbiAgY29kZTogVHJhbnNsYXRlRXJyb3JDb2RlO1xuXG4gIGNvbnN0cnVjdG9yKGNvZGU6IFRyYW5zbGF0ZUVycm9yQ29kZSwgbWVzc2FnZTogc3RyaW5nKSB7XG4gICAgc3VwZXIobWVzc2FnZSk7XG4gICAgdGhpcy5jb2RlID0gY29kZTtcbiAgfVxufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRyYW5zbGF0b3JEZXBzIHtcbiAgZmV0Y2g6IHR5cGVvZiBmZXRjaDtcbiAgZ2V0U2V0dGluZ3M6ICgpID0+IFByb21pc2U8U2V0dGluZ3M+O1xuICBjYWNoZTogVHJhbnNsYXRpb25DYWNoZTtcbiAgcXVldWU6IFRhc2tRdWV1ZTtcbiAgc2xlZXA6IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+O1xuICBub3c/OiAoKSA9PiBudW1iZXI7XG4gIHJlY29yZFVzYWdlPzogKHByb21wdFRva2VuczogbnVtYmVyLCBjb21wbGV0aW9uVG9rZW5zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD47XG59XG5cbmNvbnN0IHVuc3VwcG9ydGVkVGhpbmtpbmcgPSBuZXcgU2V0PHN0cmluZz4oKTtcblxuZXhwb3J0IGZ1bmN0aW9uIHJlc2V0VHJhbnNsYXRvclN0YXRlKCk6IHZvaWQge1xuICB1bnN1cHBvcnRlZFRoaW5raW5nLmNsZWFyKCk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB0aGlua2luZ1BhcmFtcyhtb2RlbDogc3RyaW5nLCBlZmZvcnQ6IFJlYXNvbmluZ0VmZm9ydCk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcbiAgaWYgKHVuc3VwcG9ydGVkVGhpbmtpbmcuaGFzKG1vZGVsKSkgcmV0dXJuIHt9O1xuICBpZiAoL20zXFwuMS9pLnRlc3QobW9kZWwpKSByZXR1cm4geyByZWFzb25pbmdfZWZmb3J0OiBlZmZvcnQgPT09ICdvZmYnID8gJ2xvdycgOiBlZmZvcnQgfTtcbiAgaWYgKC8oXnxbLV9dKW0zJC9pLnRlc3QobW9kZWwpKSByZXR1cm4geyB0aGlua2luZzogeyB0eXBlOiBlZmZvcnQgPT09ICdvZmYnID8gJ2Rpc2FibGVkJyA6ICdhZGFwdGl2ZScgfSB9O1xuICByZXR1cm4ge307XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBidWlsZFJlcXVlc3RCb2R5KHRleHRzOiBzdHJpbmdbXSwgc2V0dGluZ3M6IFNldHRpbmdzLCB0aGlua2luZzogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIHJldHVybiB7XG4gICAgbW9kZWw6IHNldHRpbmdzLm1vZGVsLFxuICAgIG1lc3NhZ2VzOiBbXG4gICAgICB7IHJvbGU6ICdzeXN0ZW0nLCBjb250ZW50OiBTWVNURU1fUFJPTVBUIH0sXG4gICAgICB7IHJvbGU6ICd1c2VyJywgY29udGVudDogSlNPTi5zdHJpbmdpZnkodGV4dHMpIH0sXG4gICAgXSxcbiAgICBzdHJlYW06IGZhbHNlLFxuICAgIG1heF9jb21wbGV0aW9uX3Rva2VuczogMzI3NjgsXG4gICAgLi4udGhpbmtpbmcsXG4gIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBwYXJzZVRyYW5zbGF0aW9ucyhjb250ZW50OiB1bmtub3duKTogc3RyaW5nW10gfCBudWxsIHtcbiAgaWYgKHR5cGVvZiBjb250ZW50ICE9PSAnc3RyaW5nJykgcmV0dXJuIG51bGw7XG4gIGxldCB0ZXh0ID0gY29udGVudC50cmltKCkucmVwbGFjZSgvXmBgYCg/Ompzb24pP1xccyovaSwgJycpLnJlcGxhY2UoL1xccypgYGAkLywgJycpO1xuICBjb25zdCBzdGFydCA9IHRleHQuaW5kZXhPZignWycpO1xuICBjb25zdCBlbmQgPSB0ZXh0Lmxhc3RJbmRleE9mKCddJyk7XG4gIGlmIChzdGFydCA8IDAgfHwgZW5kIDw9IHN0YXJ0KSByZXR1cm4gbnVsbDtcbiAgbGV0IHBhcnNlZDogdW5rbm93bjtcbiAgdHJ5IHtcbiAgICBwYXJzZWQgPSBKU09OLnBhcnNlKHRleHQuc2xpY2Uoc3RhcnQsIGVuZCArIDEpKTtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgaWYgKCFBcnJheS5pc0FycmF5KHBhcnNlZCkpIHJldHVybiBudWxsO1xuICBjb25zdCBvdXQ6IHN0cmluZ1tdID0gW107XG4gIGZvciAoY29uc3QgaXRlbSBvZiBwYXJzZWQpIHtcbiAgICBpZiAodHlwZW9mIGl0ZW0gPT09ICdzdHJpbmcnKSBvdXQucHVzaChpdGVtKTtcbiAgICBlbHNlIGlmIChpdGVtICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JyAmJiB0eXBlb2YgKGl0ZW0gYXMgeyB0ZXh0PzogdW5rbm93biB9KS50ZXh0ID09PSAnc3RyaW5nJykge1xuICAgICAgb3V0LnB1c2goKGl0ZW0gYXMgeyB0ZXh0OiBzdHJpbmcgfSkudGV4dCk7XG4gICAgfSBlbHNlIHJldHVybiBudWxsO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBtYXBCYXNlUmVzcChjb2RlOiBudW1iZXIsIG1zZzogc3RyaW5nIHwgdW5kZWZpbmVkLCBoYWRUaGlua2luZzogYm9vbGVhbik6IEVycm9yIHtcbiAgY29uc3QgZGV0YWlsID0gbXNnIHx8IGBcdTk1MTlcdThCRUZcdTc4MDEgJHtjb2RlfWA7XG4gIHN3aXRjaCAoY29kZSkge1xuICAgIGNhc2UgMTAwMjpcbiAgICBjYXNlIDIwNDU6XG4gICAgY2FzZSAyMDYyOlxuICAgICAgcmV0dXJuIG5ldyBSZXRyeWFibGVFcnJvcigncmF0ZS1saW1pdCcsICdcdThCRjdcdTZDNDJcdThGQzdcdTRFOEVcdTk4OTFcdTdFNDFcdUZGMENcdThCRjdcdTdBMERcdTU0MEVcdTkxQ0RcdThCRDUnKTtcbiAgICBjYXNlIDEwMDQ6XG4gICAgY2FzZSAyMDQ5OlxuICAgICAgcmV0dXJuIG5ldyBGYXRhbEVycm9yKCdhdXRoJywgJ0FQSSBLZXkgXHU2NUUwXHU2NTQ4Jyk7XG4gICAgY2FzZSAxMDA4OlxuICAgIGNhc2UgMjA1MzpcbiAgICBjYXNlIDIwNjc6XG4gICAgICByZXR1cm4gbmV3IEZhdGFsRXJyb3IoJ2JhbGFuY2UnLCAnXHU4RDI2XHU2MjM3XHU0RjU5XHU5ODlEXHU0RTBEXHU4REIzJyk7XG4gICAgY2FzZSAyMDIyOlxuICAgIGNhc2UgMjA2MTpcbiAgICBjYXNlIDIwNjg6XG4gICAgY2FzZSAyMDY5OlxuICAgICAgcmV0dXJuIG5ldyBGYXRhbEVycm9yKCdtb2RlbCcsICdcdTZBMjFcdTU3OEJcdTRFMERcdTUzRUZcdTc1MjhcdUZGMENcdThCRjdcdTU3MjhcdThCQkVcdTdGNkVcdTkxQ0NcdTY2RjRcdTYzNjJcdTZBMjFcdTU3OEInKTtcbiAgICBjYXNlIDEwMjY6XG4gICAgY2FzZSAxMDI3OlxuICAgICAgcmV0dXJuIG5ldyBTcGxpdEVycm9yKCdzZW5zaXRpdmUnLCAnXHU1MTg1XHU1QkI5XHU2NUUwXHU2Q0Q1XHU3RkZCXHU4QkQxJyk7XG4gICAgY2FzZSAyMDEzOlxuICAgICAgcmV0dXJuIGhhZFRoaW5raW5nID8gbmV3IFNwbGl0RXJyb3IoJ2Zvcm1hdCcsIGRldGFpbCkgOiBuZXcgRmF0YWxFcnJvcigndW5rbm93bicsIGBcdTUzQzJcdTY1NzBcdTk1MTlcdThCRUZcdUZGMUEke2RldGFpbH1gKTtcbiAgICBjYXNlIDEwMDA6XG4gICAgY2FzZSAxMDAxOlxuICAgIGNhc2UgMTAyNDpcbiAgICBjYXNlIDEwMzM6XG4gICAgY2FzZSAyMDY0OlxuICAgIGNhc2UgMjA2NjpcbiAgICAgIHJldHVybiBuZXcgUmV0cnlhYmxlRXJyb3IoJ25ldHdvcmsnLCAnXHU2NzBEXHU1MkExXHU2NjgyXHU2NUY2XHU0RTBEXHU1M0VGXHU3NTI4XHVGRjBDXHU4QkY3XHU3QTBEXHU1NDBFXHU5MUNEXHU4QkQ1Jyk7XG4gICAgZGVmYXVsdDpcbiAgICAgIHJldHVybiBuZXcgUmV0cnlhYmxlRXJyb3IoJ25ldHdvcmsnLCBkZXRhaWwpO1xuICB9XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHBvc3RKc29uKHVybDogc3RyaW5nLCBpbml0OiBSZXF1ZXN0SW5pdCwgZGVwczogVHJhbnNsYXRvckRlcHMpOiBQcm9taXNlPFJlc3BvbnNlPiB7XG4gIGNvbnN0IGNvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiBjb250cm9sbGVyLmFib3J0KCksIExJTUlUUy5yZXF1ZXN0VGltZW91dE1zKTtcbiAgdHJ5IHtcbiAgICByZXR1cm4gYXdhaXQgZGVwcy5mZXRjaCh1cmwsIHsgLi4uaW5pdCwgc2lnbmFsOiBjb250cm9sbGVyLnNpZ25hbCB9KTtcbiAgfSBmaW5hbGx5IHtcbiAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICB9XG59XG5cbmludGVyZmFjZSBDaGF0UmVzcG9uc2Uge1xuICBiYXNlX3Jlc3A/OiB7IHN0YXR1c19jb2RlPzogbnVtYmVyOyBzdGF0dXNfbXNnPzogc3RyaW5nIH07XG4gIGNob2ljZXM/OiBBcnJheTx7IG1lc3NhZ2U/OiB7IGNvbnRlbnQ/OiB1bmtub3duIH0gfT47XG4gIHVzYWdlPzogeyBwcm9tcHRfdG9rZW5zPzogbnVtYmVyOyBjb21wbGV0aW9uX3Rva2Vucz86IG51bWJlciB9O1xufVxuXG5hc3luYyBmdW5jdGlvbiBjYWxsTW9kZWwodGV4dHM6IHN0cmluZ1tdLCBzZXR0aW5nczogU2V0dGluZ3MsIGRlcHM6IFRyYW5zbGF0b3JEZXBzLCBhbGxvd1RoaW5raW5nID0gdHJ1ZSwgcmVjb3JkID0gdHJ1ZSk6IFByb21pc2U8c3RyaW5nW10+IHtcbiAgY29uc3QgdGhpbmtpbmcgPSBhbGxvd1RoaW5raW5nID8gdGhpbmtpbmdQYXJhbXMoc2V0dGluZ3MubW9kZWwsIHNldHRpbmdzLnJlYXNvbmluZ0VmZm9ydCkgOiB7fTtcbiAgY29uc3QgaGFkVGhpbmtpbmcgPSBPYmplY3Qua2V5cyh0aGlua2luZykubGVuZ3RoID4gMDtcbiAgY29uc3QgcmVzID0gYXdhaXQgcG9zdEpzb24oXG4gICAgYCR7c2V0dGluZ3MuYmFzZVVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vY2hhdC9jb21wbGV0aW9uc2AsXG4gICAge1xuICAgICAgbWV0aG9kOiAnUE9TVCcsXG4gICAgICBoZWFkZXJzOiB7ICdDb250ZW50LVR5cGUnOiAnYXBwbGljYXRpb24vanNvbicsIEF1dGhvcml6YXRpb246IGBCZWFyZXIgJHtzZXR0aW5ncy5hcGlLZXl9YCB9LFxuICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkoYnVpbGRSZXF1ZXN0Qm9keSh0ZXh0cywgc2V0dGluZ3MsIHRoaW5raW5nKSksXG4gICAgfSxcbiAgICBkZXBzLFxuICApO1xuICBpZiAocmVzLnN0YXR1cyA9PT0gNDAxIHx8IHJlcy5zdGF0dXMgPT09IDQwMykgdGhyb3cgbmV3IEZhdGFsRXJyb3IoJ2F1dGgnLCAnQVBJIEtleSBcdTY1RTBcdTY1NDgnKTtcbiAgaWYgKHJlcy5zdGF0dXMgPT09IDQyOSkgdGhyb3cgbmV3IFJldHJ5YWJsZUVycm9yKCdyYXRlLWxpbWl0JywgJ1x1OEJGN1x1NkM0Mlx1OEZDN1x1NEU4RVx1OTg5MVx1N0U0MVx1RkYwQ1x1OEJGN1x1N0EwRFx1NTQwRVx1OTFDRFx1OEJENScpO1xuICBpZiAoIXJlcy5vaykgdGhyb3cgbmV3IFJldHJ5YWJsZUVycm9yKCduZXR3b3JrJywgYFx1NjcwRFx1NTJBMVx1NjY4Mlx1NjVGNlx1NEUwRFx1NTNFRlx1NzUyOFx1RkYwOEhUVFAgJHtyZXMuc3RhdHVzfVx1RkYwOWApO1xuXG4gIGNvbnN0IGpzb24gPSAoYXdhaXQgcmVzLmpzb24oKSkgYXMgQ2hhdFJlc3BvbnNlO1xuICBjb25zdCBjb2RlID0ganNvbi5iYXNlX3Jlc3A/LnN0YXR1c19jb2RlID8/IDA7XG4gIGlmIChjb2RlICE9PSAwKSB7XG4gICAgaWYgKGNvZGUgPT09IDIwMTMgJiYgaGFkVGhpbmtpbmcpIHtcbiAgICAgIHVuc3VwcG9ydGVkVGhpbmtpbmcuYWRkKHNldHRpbmdzLm1vZGVsKTtcbiAgICAgIHJldHVybiBjYWxsTW9kZWwodGV4dHMsIHNldHRpbmdzLCBkZXBzLCBmYWxzZSwgcmVjb3JkKTtcbiAgICB9XG4gICAgdGhyb3cgbWFwQmFzZVJlc3AoY29kZSwganNvbi5iYXNlX3Jlc3A/LnN0YXR1c19tc2csIGhhZFRoaW5raW5nKTtcbiAgfVxuICBjb25zdCBwYXJzZWQgPSBwYXJzZVRyYW5zbGF0aW9ucyhqc29uLmNob2ljZXM/LlswXT8ubWVzc2FnZT8uY29udGVudCk7XG4gIGlmICghcGFyc2VkIHx8IHBhcnNlZC5sZW5ndGggIT09IHRleHRzLmxlbmd0aCkgdGhyb3cgbmV3IFNwbGl0RXJyb3IoJ2Zvcm1hdCcsICdcdTZBMjFcdTU3OEJcdThGRDRcdTU2REVcdTY4M0NcdTVGMEZcdTRFMERcdTZCNjNcdTc4NkUnKTtcbiAgaWYgKHJlY29yZCkge1xuICAgIGNvbnN0IHJlY29yZF8gPSBkZXBzLnJlY29yZFVzYWdlID8/IGRlZmF1bHRSZWNvcmRVc2FnZTtcbiAgICBhd2FpdCByZWNvcmRfKGpzb24udXNhZ2U/LnByb21wdF90b2tlbnMgPz8gMCwganNvbi51c2FnZT8uY29tcGxldGlvbl90b2tlbnMgPz8gMCk7XG4gIH1cbiAgcmV0dXJuIHBhcnNlZDtcbn1cblxuYXN5bmMgZnVuY3Rpb24gYXR0ZW1wdFdpdGhSZXRyaWVzKGl0ZW1zOiBUcmFuc2xhdGVJdGVtW10sIHNldHRpbmdzOiBTZXR0aW5ncywgZGVwczogVHJhbnNsYXRvckRlcHMpOiBQcm9taXNlPFRyYW5zbGF0ZVJlc3VsdFtdPiB7XG4gIGxldCBhdHRlbXB0ID0gMDtcbiAgZm9yICg7Oykge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCB0ZXh0cyA9IGF3YWl0IGNhbGxNb2RlbChpdGVtcy5tYXAoKGkpID0+IGkudGV4dCksIHNldHRpbmdzLCBkZXBzKTtcbiAgICAgIHJldHVybiBpdGVtcy5tYXAoKGl0ZW0sIGkpID0+ICh7IGlkOiBpdGVtLmlkLCB0ZXh0OiB0ZXh0c1tpXSEgfSkpO1xuICAgIH0gY2F0Y2ggKGUpIHtcbiAgICAgIGlmIChlIGluc3RhbmNlb2YgRmF0YWxFcnJvcikgdGhyb3cgZTtcbiAgICAgIGlmIChlIGluc3RhbmNlb2YgU3BsaXRFcnJvcikge1xuICAgICAgICBpZiAoZS5jb2RlID09PSAnZm9ybWF0JyAmJiBhdHRlbXB0IDwgMSkge1xuICAgICAgICAgIGF0dGVtcHQrKztcbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgICB0aHJvdyBlO1xuICAgICAgfVxuICAgICAgaWYgKGUgaW5zdGFuY2VvZiBSZXRyeWFibGVFcnJvciAmJiBhdHRlbXB0IDwgTElNSVRTLm1heFJldHJpZXMpIHtcbiAgICAgICAgYXdhaXQgZGVwcy5zbGVlcChMSU1JVFMuYmFja29mZk1zW2F0dGVtcHRdISk7XG4gICAgICAgIGF0dGVtcHQrKztcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICB0aHJvdyBlO1xuICAgIH1cbiAgfVxufVxuXG5hc3luYyBmdW5jdGlvbiB0cmFuc2xhdGVCYXRjaChpdGVtczogVHJhbnNsYXRlSXRlbVtdLCBzZXR0aW5nczogU2V0dGluZ3MsIGRlcHM6IFRyYW5zbGF0b3JEZXBzKTogUHJvbWlzZTxUcmFuc2xhdGVSZXN1bHRbXT4ge1xuICB0cnkge1xuICAgIHJldHVybiBhd2FpdCBhdHRlbXB0V2l0aFJldHJpZXMoaXRlbXMsIHNldHRpbmdzLCBkZXBzKTtcbiAgfSBjYXRjaCAoZSkge1xuICAgIGlmIChlIGluc3RhbmNlb2YgU3BsaXRFcnJvciAmJiBpdGVtcy5sZW5ndGggPiAxKSB7XG4gICAgICBjb25zdCBtaWQgPSBNYXRoLmNlaWwoaXRlbXMubGVuZ3RoIC8gMik7XG4gICAgICBjb25zdCBsZWZ0ID0gYXdhaXQgdHJhbnNsYXRlQmF0Y2goaXRlbXMuc2xpY2UoMCwgbWlkKSwgc2V0dGluZ3MsIGRlcHMpO1xuICAgICAgY29uc3QgcmlnaHQgPSBhd2FpdCB0cmFuc2xhdGVCYXRjaChpdGVtcy5zbGljZShtaWQpLCBzZXR0aW5ncywgZGVwcyk7XG4gICAgICByZXR1cm4gWy4uLmxlZnQsIC4uLnJpZ2h0XTtcbiAgICB9XG4gICAgdGhyb3cgZTtcbiAgfVxufVxuXG5pbnRlcmZhY2UgTWlzcyB7XG4gIGl0ZW06IFRyYW5zbGF0ZUl0ZW07XG4gIGhhc2g6IHN0cmluZztcbiAgdGV4dDogc3RyaW5nO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gdHJhbnNsYXRlSXRlbXMoaXRlbXM6IFRyYW5zbGF0ZUl0ZW1bXSwgZGVwczogVHJhbnNsYXRvckRlcHMpOiBQcm9taXNlPFRyYW5zbGF0ZVJlc3BvbnNlPiB7XG4gIGNvbnN0IHNldHRpbmdzID0gYXdhaXQgZGVwcy5nZXRTZXR0aW5ncygpO1xuICBpZiAoIXNldHRpbmdzLmFwaUtleS50cmltKCkpIHJldHVybiB7IG9rOiBmYWxzZSwgZXJyb3I6IHsgY29kZTogJ25vLWtleScsIG1lc3NhZ2U6ICdcdTY3MkFcdThCQkVcdTdGNkUgQVBJIEtleScgfSB9O1xuICBpZiAoIWl0ZW1zLmxlbmd0aCkgcmV0dXJuIHsgb2s6IHRydWUsIHJlc3VsdHM6IFtdLCBmYWlsZWQ6IFtdIH07XG5cbiAgY29uc3QgaGFzaGVzID0gYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgaXRlbXMubWFwKChpdCkgPT4gc2hhMjU2SGV4KGAke3NldHRpbmdzLm1vZGVsfVxcdTAwMDAke3NldHRpbmdzLnJlYXNvbmluZ0VmZm9ydH1cXHUwMDAwJHtUQVJHRVRfTEFOR31cXHUwMDAwJHtpdC50ZXh0fWApKSxcbiAgKTtcbiAgY29uc3QgY2FjaGVkID0gYXdhaXQgZGVwcy5jYWNoZS5nZXRNYW55KGhhc2hlcyk7XG4gIGNvbnN0IHJlc3VsdHM6IFRyYW5zbGF0ZVJlc3VsdFtdID0gW107XG4gIGNvbnN0IG1pc3NlczogTWlzc1tdID0gW107XG4gIGl0ZW1zLmZvckVhY2goKGl0ZW0sIGkpID0+IHtcbiAgICBjb25zdCBoaXQgPSBjYWNoZWQuZ2V0KGhhc2hlc1tpXSEpO1xuICAgIGlmIChoaXQgIT09IHVuZGVmaW5lZCkgcmVzdWx0cy5wdXNoKHsgaWQ6IGl0ZW0uaWQsIHRleHQ6IGhpdCB9KTtcbiAgICBlbHNlIG1pc3Nlcy5wdXNoKHsgaXRlbSwgaGFzaDogaGFzaGVzW2ldISwgdGV4dDogaXRlbS50ZXh0IH0pO1xuICB9KTtcbiAgaWYgKCFtaXNzZXMubGVuZ3RoKSByZXR1cm4geyBvazogdHJ1ZSwgcmVzdWx0cywgZmFpbGVkOiBbXSB9O1xuXG4gIGNvbnN0IGJhdGNoZXMgPSBwbGFuQmF0Y2hlcyhtaXNzZXMpO1xuICBjb25zdCBmYWlsZWQ6IEZhaWxlZEl0ZW1bXSA9IFtdO1xuICBjb25zdCBmcmVzaCA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmc+KCk7XG4gIGNvbnN0IGZhdGFsczogQXJyYXk8eyBjb2RlOiBUcmFuc2xhdGVFcnJvckNvZGU7IG1lc3NhZ2U6IHN0cmluZyB9PiA9IFtdO1xuXG4gIGNvbnN0IGpvYnMgPSBiYXRjaGVzLm1hcCgoYmF0Y2gpID0+XG4gICAgZGVwcy5xdWV1ZS5ydW4oYXN5bmMgKCkgPT4ge1xuICAgICAgaWYgKGZhdGFscy5sZW5ndGgpIHJldHVybjtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IG91dCA9IGF3YWl0IHRyYW5zbGF0ZUJhdGNoKGJhdGNoLm1hcCgobSkgPT4gbS5pdGVtKSwgc2V0dGluZ3MsIGRlcHMpO1xuICAgICAgICBvdXQuZm9yRWFjaCgociwgaSkgPT4ge1xuICAgICAgICAgIHJlc3VsdHMucHVzaChyKTtcbiAgICAgICAgICBmcmVzaC5zZXQoYmF0Y2hbaV0hLmhhc2gsIHIudGV4dCk7XG4gICAgICAgIH0pO1xuICAgICAgfSBjYXRjaCAoZSkge1xuICAgICAgICBpZiAoZSBpbnN0YW5jZW9mIEZhdGFsRXJyb3IpIHtcbiAgICAgICAgICBmYXRhbHMucHVzaCh7IGNvZGU6IGUuY29kZSwgbWVzc2FnZTogZS5tZXNzYWdlIH0pO1xuICAgICAgICAgIHJldHVybjtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBrbm93biA9IGUgaW5zdGFuY2VvZiBSZXRyeWFibGVFcnJvciB8fCBlIGluc3RhbmNlb2YgU3BsaXRFcnJvcjtcbiAgICAgICAgY29uc3QgY29kZTogVHJhbnNsYXRlRXJyb3JDb2RlID0ga25vd24gPyBlLmNvZGUgOiAndW5rbm93bic7XG4gICAgICAgIGNvbnN0IG1lc3NhZ2UgPSBrbm93biA/IGUubWVzc2FnZSA6ICdcdTdGRkJcdThCRDFcdTU5MzFcdThEMjUnO1xuICAgICAgICBpZiAoIWtub3duKSBjb25zb2xlLndhcm4oJ1tiaWxpbmd1YWwtdHJhbnNsYXRlXSBcdTY3MkFcdTk4ODRcdTY3MUZcdTk1MTlcdThCRUYnLCBlKTtcbiAgICAgICAgZm9yIChjb25zdCBtIG9mIGJhdGNoKSBmYWlsZWQucHVzaCh7IGlkOiBtLml0ZW0uaWQsIGVycm9yOiB7IGNvZGUsIG1lc3NhZ2UgfSB9KTtcbiAgICAgIH1cbiAgICB9KSxcbiAgKTtcbiAgYXdhaXQgUHJvbWlzZS5hbGwoam9icyk7XG4gIGlmIChmYXRhbHMubGVuZ3RoKSByZXR1cm4geyBvazogZmFsc2UsIGVycm9yOiBmYXRhbHNbMF0hIH07XG4gIGlmIChmcmVzaC5zaXplKSBhd2FpdCBkZXBzLmNhY2hlLnNldE1hbnkoZnJlc2gpO1xuICByZXR1cm4geyBvazogdHJ1ZSwgcmVzdWx0cywgZmFpbGVkIH07XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB0ZXN0Q29ubmVjdGlvbihkZXBzOiBUcmFuc2xhdG9yRGVwcyk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBsYXRlbmN5TXM6IG51bWJlciB9PiB7XG4gIGNvbnN0IHNldHRpbmdzID0gYXdhaXQgZGVwcy5nZXRTZXR0aW5ncygpO1xuICBjb25zdCBub3cgPSBkZXBzLm5vdyA/PyBEYXRlLm5vdztcbiAgY29uc3QgdDAgPSBub3coKTtcbiAgaWYgKCFzZXR0aW5ncy5hcGlLZXkudHJpbSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3MkFcdThCQkVcdTdGNkUgQVBJIEtleScsIGxhdGVuY3lNczogMCB9O1xuICB0cnkge1xuICAgIGF3YWl0IGNhbGxNb2RlbChbJ0hlbGxvJ10sIHNldHRpbmdzLCBkZXBzLCB0cnVlLCBmYWxzZSk7XG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdThGREVcdTYzQTVcdTYyMTBcdTUyOUZcdUZGMDgke3NldHRpbmdzLm1vZGVsfVx1RkYwOWAsIGxhdGVuY3lNczogbm93KCkgLSB0MCB9O1xuICB9IGNhdGNoIChlKSB7XG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiAnXHU4RkRFXHU2M0E1XHU1OTMxXHU4RDI1JywgbGF0ZW5jeU1zOiBub3coKSAtIHQwIH07XG4gIH1cbn1cbiIsICJpbXBvcnQgeyBMSU1JVFMgfSBmcm9tICcuLi9zaGFyZWQvY29uc3RhbnRzLnRzJztcbmltcG9ydCB0eXBlIHsgRGlzcGxheU1vZGUsIFRyYW5zbGF0ZUl0ZW0gfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuaW1wb3J0IHsgVHJhbnNsYXRpb25DYWNoZSB9IGZyb20gJy4vY2FjaGUudHMnO1xuaW1wb3J0IHsgVGFza1F1ZXVlIH0gZnJvbSAnLi9xdWV1ZS50cyc7XG5pbXBvcnQgeyBnZXRQdWJsaWNTZXR0aW5ncywgZ2V0U2V0dGluZ3MsIHNhdmVTZXR0aW5ncyB9IGZyb20gJy4vc2V0dGluZ3MudHMnO1xuaW1wb3J0IHsgdGVzdENvbm5lY3Rpb24sIHRyYW5zbGF0ZUl0ZW1zLCB0eXBlIFRyYW5zbGF0b3JEZXBzIH0gZnJvbSAnLi90cmFuc2xhdG9yLnRzJztcbmltcG9ydCB7IGdldFVzYWdlIH0gZnJvbSAnLi91c2FnZS50cyc7XG5cbmNvbnN0IGNhY2hlID0gbmV3IFRyYW5zbGF0aW9uQ2FjaGUoY2hyb21lLnN0b3JhZ2UubG9jYWwpO1xuY29uc3QgcXVldWUgPSBuZXcgVGFza1F1ZXVlKExJTUlUUy5jb25jdXJyZW5jeSk7XG5jb25zdCBkZXBzOiBUcmFuc2xhdG9yRGVwcyA9IHtcbiAgZmV0Y2g6IChpbnB1dCwgaW5pdCkgPT4gZmV0Y2goaW5wdXQsIGluaXQpLFxuICBnZXRTZXR0aW5ncyxcbiAgY2FjaGUsXG4gIHF1ZXVlLFxuICBzbGVlcDogKG1zKSA9PiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBtcykpLFxufTtcblxuaW50ZXJmYWNlIE1vZGVsc1Jlc3BvbnNlIHtcbiAgZGF0YT86IEFycmF5PHsgaWQ/OiBzdHJpbmcgfT47XG59XG5cbmFzeW5jIGZ1bmN0aW9uIGxpc3RNb2RlbHMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtb2RlbHM6IHN0cmluZ1tdOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xuICBjb25zdCBzZXR0aW5ncyA9IGF3YWl0IGdldFNldHRpbmdzKCk7XG4gIGlmICghc2V0dGluZ3MuYXBpS2V5LnRyaW0oKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtb2RlbHM6IFtdLCBtZXNzYWdlOiAnXHU2NzJBXHU4QkJFXHU3RjZFIEFQSSBLZXknIH07XG4gIHRyeSB7XG4gICAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2goYCR7c2V0dGluZ3MuYmFzZVVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vbW9kZWxzYCwge1xuICAgICAgaGVhZGVyczogeyBBdXRob3JpemF0aW9uOiBgQmVhcmVyICR7c2V0dGluZ3MuYXBpS2V5fWAgfSxcbiAgICB9KTtcbiAgICBpZiAoIXJlcy5vaykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtb2RlbHM6IFtdLCBtZXNzYWdlOiBgXHU4M0I3XHU1M0Q2XHU2QTIxXHU1NzhCXHU1MjE3XHU4ODY4XHU1OTMxXHU4RDI1XHVGRjA4SFRUUCAke3Jlcy5zdGF0dXN9XHVGRjA5YCB9O1xuICAgIGNvbnN0IGpzb24gPSAoYXdhaXQgcmVzLmpzb24oKSkgYXMgTW9kZWxzUmVzcG9uc2U7XG4gICAgY29uc3QgbW9kZWxzID0gKGpzb24uZGF0YSA/PyBbXSlcbiAgICAgIC5tYXAoKG0pID0+IG0uaWQgPz8gJycpXG4gICAgICAuZmlsdGVyKChpZCkgPT4gL15taW5pbWF4LW1cXGQvaS50ZXN0KGlkKSk7XG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIG1vZGVscywgbWVzc2FnZTogYFx1NTE3MSAke21vZGVscy5sZW5ndGh9IFx1NEUyQVx1NkEyMVx1NTc4QmAgfTtcbiAgfSBjYXRjaCAoZSkge1xuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbW9kZWxzOiBbXSwgbWVzc2FnZTogZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogJ1x1ODNCN1x1NTNENlx1NkEyMVx1NTc4Qlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNScgfTtcbiAgfVxufVxuXG50eXBlIE1lc3NhZ2UgPVxuICB8IHsgdHlwZTogJ2dldC1wdWJsaWMtc2V0dGluZ3MnIH1cbiAgfCB7IHR5cGU6ICd0cmFuc2xhdGUnOyBpdGVtczogVHJhbnNsYXRlSXRlbVtdIH1cbiAgfCB7IHR5cGU6ICd0ZXN0LWNvbm5lY3Rpb24nIH1cbiAgfCB7IHR5cGU6ICdsaXN0LW1vZGVscycgfVxuICB8IHsgdHlwZTogJ2dldC11c2FnZScgfVxuICB8IHsgdHlwZTogJ2NsZWFyLWNhY2hlJyB9XG4gIHwgeyB0eXBlOiAnb3Blbi1vcHRpb25zJyB9XG4gIHwgeyB0eXBlOiAnc2V0LWRpc3BsYXktbW9kZSc7IG1vZGU6IERpc3BsYXlNb2RlIH1cbiAgfCB7IHR5cGU6ICdzZXQtYWx3YXlzLXRyYW5zbGF0ZSc7IGhvc3Q6IHN0cmluZzsgb246IGJvb2xlYW4gfTtcblxuYXN5bmMgZnVuY3Rpb24gaGFuZGxlKG1zZzogTWVzc2FnZSk6IFByb21pc2U8dW5rbm93bj4ge1xuICBzd2l0Y2ggKG1zZy50eXBlKSB7XG4gICAgY2FzZSAnZ2V0LXB1YmxpYy1zZXR0aW5ncyc6XG4gICAgICByZXR1cm4gZ2V0UHVibGljU2V0dGluZ3MoKTtcbiAgICBjYXNlICd0cmFuc2xhdGUnOlxuICAgICAgcmV0dXJuIHRyYW5zbGF0ZUl0ZW1zKG1zZy5pdGVtcywgZGVwcyk7XG4gICAgY2FzZSAndGVzdC1jb25uZWN0aW9uJzpcbiAgICAgIHJldHVybiB0ZXN0Q29ubmVjdGlvbihkZXBzKTtcbiAgICBjYXNlICdsaXN0LW1vZGVscyc6XG4gICAgICByZXR1cm4gbGlzdE1vZGVscygpO1xuICAgIGNhc2UgJ2dldC11c2FnZSc6IHtcbiAgICAgIGNvbnN0IHNldHRpbmdzID0gYXdhaXQgZ2V0U2V0dGluZ3MoKTtcbiAgICAgIHJldHVybiBnZXRVc2FnZShzZXR0aW5ncy5tb2RlbCk7XG4gICAgfVxuICAgIGNhc2UgJ2NsZWFyLWNhY2hlJzpcbiAgICAgIGF3YWl0IGNhY2hlLmNsZWFyKCk7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSB9O1xuICAgIGNhc2UgJ29wZW4tb3B0aW9ucyc6XG4gICAgICBhd2FpdCBjaHJvbWUucnVudGltZS5vcGVuT3B0aW9uc1BhZ2UoKTtcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlIH07XG4gICAgY2FzZSAnc2V0LWRpc3BsYXktbW9kZSc6XG4gICAgICBhd2FpdCBzYXZlU2V0dGluZ3MoeyBkaXNwbGF5TW9kZTogbXNnLm1vZGUgfSk7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSB9O1xuICAgIGNhc2UgJ3NldC1hbHdheXMtdHJhbnNsYXRlJzoge1xuICAgICAgY29uc3Qgc2V0dGluZ3MgPSBhd2FpdCBnZXRTZXR0aW5ncygpO1xuICAgICAgY29uc3Qgc2V0ID0gbmV3IFNldChzZXR0aW5ncy5hbHdheXNUcmFuc2xhdGVIb3N0cyk7XG4gICAgICBpZiAobXNnLm9uKSBzZXQuYWRkKG1zZy5ob3N0KTtcbiAgICAgIGVsc2Ugc2V0LmRlbGV0ZShtc2cuaG9zdCk7XG4gICAgICBhd2FpdCBzYXZlU2V0dGluZ3MoeyBhbHdheXNUcmFuc2xhdGVIb3N0czogWy4uLnNldF0gfSk7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSB9O1xuICAgIH1cbiAgICBkZWZhdWx0OlxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBlcnJvcjogeyBjb2RlOiAndW5rbm93bicsIG1lc3NhZ2U6ICdcdTY3MkFcdTc3RTVcdTZEODhcdTYwNkYnIH0gfTtcbiAgfVxufVxuXG5jaHJvbWUucnVudGltZS5vbk1lc3NhZ2UuYWRkTGlzdGVuZXIoKG1zZzogTWVzc2FnZSwgX3NlbmRlciwgc2VuZFJlc3BvbnNlKSA9PiB7XG4gIGhhbmRsZShtc2cpLnRoZW4oc2VuZFJlc3BvbnNlLCAoZTogdW5rbm93bikgPT5cbiAgICBzZW5kUmVzcG9uc2UoeyBvazogZmFsc2UsIGVycm9yOiB7IGNvZGU6ICd1bmtub3duJywgbWVzc2FnZTogZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogU3RyaW5nKGUpIH0gfSksXG4gICk7XG4gIHJldHVybiB0cnVlO1xufSk7XG5cbmNocm9tZS5hY3Rpb24ub25DbGlja2VkLmFkZExpc3RlbmVyKCgpID0+IHtcbiAgdm9pZCBjaHJvbWUucnVudGltZS5vcGVuT3B0aW9uc1BhZ2UoKTtcbn0pO1xuXG5jaHJvbWUuY29tbWFuZHMub25Db21tYW5kLmFkZExpc3RlbmVyKChjb21tYW5kKSA9PiB7XG4gIGlmIChjb21tYW5kICE9PSAndG9nZ2xlLXRyYW5zbGF0ZScpIHJldHVybjtcbiAgdm9pZCBjaHJvbWUudGFicy5xdWVyeSh7IGFjdGl2ZTogdHJ1ZSwgY3VycmVudFdpbmRvdzogdHJ1ZSB9KS50aGVuKChbdGFiXSkgPT4ge1xuICAgIGlmICh0YWI/LmlkID09PSB1bmRlZmluZWQpIHJldHVybjtcbiAgICB2b2lkIGNocm9tZS50YWJzLnNlbmRNZXNzYWdlKHRhYi5pZCwgeyB0eXBlOiAndG9nZ2xlJyB9KS5jYXRjaCgoKSA9PiB7fSk7XG4gIH0pO1xufSk7XG5cbiJdLAogICJtYXBwaW5ncyI6ICI7QUFFTyxJQUFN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
