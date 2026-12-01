import { LIMITS } from '../shared/constants.ts';
import type { DisplayMode, Settings, TranslateItem } from '../shared/types.ts';
import { TranslationCache } from './cache.ts';
import { TaskQueue } from './queue.ts';
import { activeProfile, getPublicSettings, getSettings, saveSettings } from './settings.ts';
import { testConnection, translateItems, type TranslatorDeps } from './translator.ts';
import { getUsage } from './usage.ts';

const cache = new TranslationCache(chrome.storage.local);
const queue = new TaskQueue(LIMITS.concurrency);
const deps: TranslatorDeps = {
  fetch: (input, init) => fetch(input, init),
  getSettings,
  cache,
  queue,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
void getSettings().then((s) => queue.setConcurrency(s.concurrency));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const next = changes.settings.newValue as Partial<Settings> | undefined;
  if (next && typeof next.concurrency === 'number') queue.setConcurrency(next.concurrency);
  void chrome.tabs.query({}).then((tabs) => {
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      void chrome.tabs.sendMessage(tab.id, { type: 'settings-changed' }).catch(() => {});
    }
  });
});

interface ModelsResponse {
  data?: Array<{ id?: string }>;
}

async function listModels(): Promise<{ ok: boolean; models: string[]; message: string }> {
  const settings = await getSettings();
  const profile = activeProfile(settings);
  if (!profile.apiKey.trim()) return { ok: false, models: [], message: '未设置 API Key' };
  try {
    const root = profile.baseUrl.replace(/\/+$/, '');
    const url =
      profile.protocol === 'anthropic'
        ? root.endsWith('/v1')
          ? `${root}/models`
          : `${root}/v1/models`
        : `${root}/models`;
    const headers: Record<string, string> =
      profile.protocol === 'anthropic'
        ? { 'x-api-key': profile.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
        : { Authorization: `Bearer ${profile.apiKey}` };
    const res = await fetch(url, { headers });
    if (!res.ok) return { ok: false, models: [], message: `获取模型列表失败（HTTP ${res.status}）` };
    const json = (await res.json()) as ModelsResponse;
    const models = (json.data ?? []).map((m) => m.id ?? '').filter(Boolean);
    return { ok: true, models, message: `共 ${models.length} 个模型` };
  } catch (e) {
    return { ok: false, models: [], message: e instanceof Error ? e.message : '获取模型列表失败' };
  }
}

type Message =
  | { type: 'get-public-settings' }
  | { type: 'get-settings' }
  | { type: 'translate'; items: TranslateItem[] }
  | { type: 'test-connection' }
  | { type: 'list-models' }
  | { type: 'get-usage' }
  | { type: 'clear-cache' }
  | { type: 'open-options' }
  | { type: 'set-display-mode'; mode: DisplayMode }
  | { type: 'set-always-translate'; host: string; on: boolean };

async function handle(msg: Message): Promise<unknown> {
  switch (msg.type) {
    case 'get-public-settings':
      return getPublicSettings();
    case 'get-settings':
      return getSettings();
    case 'translate':
      return translateItems(msg.items, deps);
    case 'test-connection':
      return testConnection(deps);
    case 'list-models':
      return listModels();
    case 'get-usage': {
      const settings = await getSettings();
      return getUsage(activeProfile(settings).model);
    }
    case 'clear-cache':
      await cache.clear();
      return { ok: true };
    case 'open-options':
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'set-display-mode':
      await saveSettings({ displayMode: msg.mode });
      return { ok: true };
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
