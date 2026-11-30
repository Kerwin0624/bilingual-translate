import { DEFAULT_SETTINGS, LIMITS } from '../shared/constants.ts';
import type { DisplayMode, ReasoningEffort, Settings, WidgetPosition } from '../shared/types.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function effortOptions(model: string): Array<[ReasoningEffort, string]> {
  if (/m3\.1/i.test(model)) {
    return [['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高'], ['max', '最高']];
  }
  if (/(^|[-_])m3$/i.test(model)) return [['off', '关闭'], ['max', '自适应']];
  return [['max', '跟随模型默认']];
}

async function readSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get('settings')).settings as Partial<Settings> | undefined;
  return { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
}

async function writeSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await readSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

function setStatus(text: string, kind: 'ok' | 'err' | '' = ''): void {
  const el = $('status');
  el.textContent = text;
  el.dataset.kind = kind;
}

function fillEfforts(model: string, current: ReasoningEffort): void {
  const select = $<HTMLSelectElement>('reasoningEffort');
  const options = effortOptions(model);
  select.textContent = '';
  for (const [value, label] of options) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  }
  select.value = options.some(([v]) => v === current) ? current : 'max';
  $('effortHint').textContent = /m3\.1/i.test(model)
    ? '该模型强制思考，只能调档位；档位越高越慢、思考 token 越多。'
    : /(^|[-_])m3$/i.test(model)
      ? '该模型只支持关闭或自适应。'
      : '该模型的思考行为由接口默认决定。';
}

function renderList(id: string, hosts: string[], onRemove: (host: string) => void): void {
  const list = $<HTMLUListElement>(id);
  list.textContent = '';
  if (!hosts.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '（空）';
    list.appendChild(li);
    return;
  }
  for (const host of hosts) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = host;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghost small';
    btn.textContent = '移除';
    btn.addEventListener('click', () => onRemove(host));
    li.append(span, btn);
    list.appendChild(li);
  }
}

async function refreshLists(): Promise<void> {
  const s = await readSettings();
  renderList('alwaysList', s.alwaysTranslateHosts, async (host) => {
    await writeSettings({ alwaysTranslateHosts: s.alwaysTranslateHosts.filter((h) => h !== host) });
    await refreshLists();
  });
  renderList('disabledList', s.disabledHosts, async (host) => {
    await writeSettings({ disabledHosts: s.disabledHosts.filter((h) => h !== host) });
    await refreshLists();
  });
}

async function refreshUsage(): Promise<void> {
  const usage = (await chrome.runtime.sendMessage({ type: 'get-usage' })) as
    | { requests: number; promptTokens: number; completionTokens: number; estimatedCost: number }
    | undefined;
  if (!usage) return;
  $('uRequests').textContent = String(usage.requests);
  $('uPrompt').textContent = usage.promptTokens.toLocaleString('zh-CN');
  $('uCompletion').textContent = usage.completionTokens.toLocaleString('zh-CN');
  $('uCost').textContent = `¥${usage.estimatedCost.toFixed(2)}`;
}

async function ensureHostPermission(baseUrl: string): Promise<boolean> {
  const origin = `${new URL(baseUrl).origin}/*`;
  const permissions = (chrome as unknown as {
    permissions?: {
      contains(p: { origins: string[] }): Promise<boolean>;
      request(p: { origins: string[] }): Promise<boolean>;
    };
  }).permissions;
  // Safari 不提供运行时主机权限：清单里声明的 host_permissions 直接生效
  if (!permissions) return true;
  try {
    if (await permissions.contains({ origins: [origin] })) return true;
    return await permissions.request({ origins: [origin] });
  } catch {
    return true;
  }
}

async function save(): Promise<boolean> {
  const baseUrl = $<HTMLInputElement>('baseUrl').value.trim().replace(/\/+$/, '');
  try {
    new URL(baseUrl);
  } catch {
    setStatus('基址不是合法的网址', 'err');
    return false;
  }
  const granted = await ensureHostPermission(baseUrl);
  if (!granted) {
    setStatus('未授权访问该基址，翻译会失败', 'err');
    return false;
  }
  await writeSettings({
    apiKey: $<HTMLInputElement>('apiKey').value.trim(),
    baseUrl,
    model: $<HTMLInputElement>('model').value.trim() || DEFAULT_SETTINGS.model,
    reasoningEffort: $<HTMLSelectElement>('reasoningEffort').value as ReasoningEffort,
    displayMode: $<HTMLSelectElement>('displayMode').value as DisplayMode,
    widgetPosition: $<HTMLSelectElement>('widgetPosition').value as WidgetPosition,
    concurrency: Math.min(
      LIMITS.concurrencyMax,
      Math.max(1, Math.floor(Number($<HTMLInputElement>('concurrency').value)) || DEFAULT_SETTINGS.concurrency),
    ),
  });
  return true;
}

async function init(): Promise<void> {
  const s = await readSettings();
  $<HTMLInputElement>('apiKey').value = s.apiKey;
  $<HTMLInputElement>('baseUrl').value = s.baseUrl;
  $<HTMLInputElement>('model').value = s.model;
  fillEfforts(s.model, s.reasoningEffort);
  $<HTMLSelectElement>('displayMode').value = s.displayMode;
  $<HTMLSelectElement>('widgetPosition').value = s.widgetPosition;
  $<HTMLInputElement>('concurrency').value = String(s.concurrency);
  await refreshLists();
  await refreshUsage();

  $('toggleKey').addEventListener('click', () => {
    const input = $<HTMLInputElement>('apiKey');
    input.type = input.type === 'password' ? 'text' : 'password';
    $('toggleKey').textContent = input.type === 'password' ? '显示' : '隐藏';
  });
  const onModelChange = () => {
    fillEfforts($<HTMLInputElement>('model').value.trim(), $<HTMLSelectElement>('reasoningEffort').value as ReasoningEffort);
  };
  $('model').addEventListener('change', onModelChange);
  $('model').addEventListener('input', onModelChange);

  $('save').addEventListener('click', async () => {
    if (await save()) {
      setStatus('已保存', 'ok');
      await refreshUsage();
    }
  });
  $('test').addEventListener('click', async () => {
    if (!(await save())) return;
    setStatus('测试中…');
    const r = (await chrome.runtime.sendMessage({ type: 'test-connection' })) as
      | { ok: boolean; message: string; latencyMs: number }
      | undefined;
    if (!r) {
      setStatus('后台无响应', 'err');
      return;
    }
    setStatus(r.ok ? `${r.message}，${(r.latencyMs / 1000).toFixed(1)} 秒` : r.message, r.ok ? 'ok' : 'err');
  });
  $('loadModels').addEventListener('click', async () => {
    setStatus('拉取中…');
    const r = (await chrome.runtime.sendMessage({ type: 'list-models' })) as
      | { ok: boolean; models: string[]; message: string }
      | undefined;
    if (!r?.ok) {
      setStatus(r?.message ?? '后台无响应', 'err');
      return;
    }
    const datalist = $<HTMLDataListElement>('models');
    datalist.textContent = '';
    for (const id of r.models) {
      const opt = document.createElement('option');
      opt.value = id;
      datalist.appendChild(opt);
    }
    setStatus(r.message, 'ok');
  });
  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clear-cache' });
    setStatus('缓存已清除', 'ok');
  });
  $('clearKey').addEventListener('click', async () => {
    await writeSettings({ apiKey: '' });
    $<HTMLInputElement>('apiKey').value = '';
    setStatus('已清除 API Key', 'ok');
  });
}

void init();
