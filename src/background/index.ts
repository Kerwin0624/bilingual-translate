import { LIMITS } from '../shared/constants.ts';
import type { AskRequest, DisplayMode, Settings, SuggestRequest, TranslateItem } from '../shared/types.ts';
import { ask, suggest, type AssistantDeps } from './assistant.ts';
import { TranslationCache } from './cache.ts';
import { TaskQueue } from './queue.ts';
import { activeProfile, getPublicSettings, getSettings, saveSettings } from './settings.ts';
import { testConnection, translateItems, type TranslatorDeps } from './translator.ts';
import { searchTavily } from './tavily.ts';
import { getUsage, recordUsage } from './usage.ts';
import { ASK_STREAM_PORT, handleAskStream } from './stream.ts';

const cache = new TranslationCache(chrome.storage.local);
const queue = new TaskQueue(LIMITS.concurrency);
const fetchFn: typeof fetch = (input, init) => fetch(input, init);
const deps: TranslatorDeps = {
  fetch: fetchFn,
  getSettings,
  cache,
  queue,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
const assistantDeps: AssistantDeps = { fetch: fetchFn, getSettings, recordUsage };
void getSettings().then((s) => queue.setConcurrency(s.concurrency));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const next = changes.settings.newValue as Partial<Settings> | undefined;
  if (next && typeof next.concurrency === 'number') queue.setConcurrency(next.concurrency);
});

interface ModelsResponse {
  data?: Array<{ id?: string }>;
}

async function fetchModels(): Promise<{ ok: boolean; models: string[]; message: string; baseUrl: string }> {
  const settings = await getSettings();
  const profile = activeProfile(settings);
  if (!profile.apiKey.trim()) return { ok: false, models: [], message: '未设置 API Key', baseUrl: profile.baseUrl };
  try {
    const root = profile.baseUrl.replace(/\/+$/, '');
    const anthropic = profile.protocol === 'anthropic';
    const url = anthropic ? (root.endsWith('/v1') ? `${root}/models` : `${root}/v1/models`) : `${root}/models`;
    const headers: Record<string, string> = anthropic
      ? { 'x-api-key': profile.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
      : { Authorization: `Bearer ${profile.apiKey}` };
    const res = await fetch(url, { headers });
    if (!res.ok) return { ok: false, models: [], message: `获取模型列表失败（HTTP ${res.status}）`, baseUrl: profile.baseUrl };
    const json = (await res.json()) as ModelsResponse;
    const models = (json.data ?? []).map((m) => m.id ?? '').filter(Boolean);
    return { ok: true, models, message: `共 ${models.length} 个模型`, baseUrl: profile.baseUrl };
  } catch (e) {
    return { ok: false, models: [], message: e instanceof Error ? e.message : '获取模型列表失败', baseUrl: profile.baseUrl };
  }
}

async function syncModels(): Promise<{ ok: boolean; models: string[]; message: string; syncedAt?: string }> {
  const r = await fetchModels();
  if (!r.ok) return { ok: false, models: [], message: r.message };
  const syncedAt = new Date().toISOString();
  await saveSettings({ modelList: { syncedAt, baseUrl: r.baseUrl, models: r.models } });
  return { ok: true, models: r.models, message: `已同步 ${r.models.length} 个模型`, syncedAt };
}

type Message =
  | { type: 'get-public-settings' }
  | { type: 'get-settings' }
  | { type: 'translate'; items: TranslateItem[] }
  | { type: 'ask'; request: AskRequest }
  | { type: 'suggest'; request: SuggestRequest }
  | { type: 'test-connection' }
  | { type: 'list-models' }
  | { type: 'sync-models' }
  | { type: 'test-tavily' }
  | { type: 'get-usage' }
  | { type: 'clear-cache' }
  | { type: 'open-options' }
  | { type: 'set-display-mode'; mode: DisplayMode }
  | { type: 'set-widget-pos'; pos: { side: 'left' | 'right'; top: number } | null }
  | { type: 'set-feature-web'; feature: 'ask' | 'deep'; on: boolean }
  | { type: 'set-always-translate'; host: string; on: boolean };

async function handle(msg: Message): Promise<unknown> {
  switch (msg.type) {
    case 'get-public-settings':
      return getPublicSettings();
    case 'get-settings':
      return getSettings();
    case 'translate':
      return translateItems(msg.items, deps);
    case 'ask':
      return ask(msg.request, assistantDeps);
    case 'suggest':
      return suggest(msg.request, assistantDeps);
    case 'test-connection':
      return testConnection(deps);
    case 'list-models': {
      const r = await fetchModels();
      return { ok: r.ok, models: r.models, message: r.message };
    }
    case 'sync-models':
      return syncModels();
    case 'test-tavily': {
      const settings = await getSettings();
      if (!settings.tavilyKey.trim()) return { ok: false, message: '未设置 Tavily Key' };
      try {
        const results = await searchTavily('MiniMax M3.1 Flash', settings.tavilyKey.trim(), settings.tavilyBaseUrl, { fetch: fetchFn });
        return { ok: true, message: `搜索成功：返回 ${results.length} 条结果` };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : '搜索失败' };
      }
    }
    case 'get-usage':
      return getUsage();
    case 'clear-cache':
      await cache.clear();
      return { ok: true };
    case 'open-options':
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'set-display-mode':
      await saveSettings({ displayMode: msg.mode });
      return { ok: true };
    case 'set-widget-pos':
      await saveSettings({ widgetCustom: msg.pos });
      return { ok: true };
    case 'set-feature-web': {
      const settings = await getSettings();
      const features = { ...settings.features, [msg.feature]: { ...settings.features[msg.feature], web: msg.on } };
      await saveSettings({ features });
      return { ok: true };
    }
    case 'set-always-translate': {
      const settings = await getSettings();
      const set = new Set(settings.alwaysTranslateHosts);
      if (msg.on) set.add(msg.host);
      else set.delete(msg.host);
      await saveSettings({ alwaysTranslateHosts: [...set] });
      return { ok: true };
    }
    default:
      return { ok: false, error: { code: 'unknown', message: '未知消息' } };
  }
}

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
  handle(msg).then(sendResponse, (e: unknown) =>
    sendResponse({ ok: false, error: { code: 'unknown', message: e instanceof Error ? e.message : String(e) } }),
  );
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== ASK_STREAM_PORT) return;
  handleAskStream(port, assistantDeps);
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command !== 'toggle-translate') return;
    void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (tab?.id === undefined) return;
      void chrome.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
    });
  });
}
