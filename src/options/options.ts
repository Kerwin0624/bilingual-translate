import { DEFAULT_SETTINGS, LIMITS, PROVIDER_PRESETS, defaultProfile } from '../shared/constants.ts';
import type { ApiProfile, ApiProtocol, DisplayMode, ReasoningEffort, Settings, WidgetPosition } from '../shared/types.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let profiles: ApiProfile[] = [defaultProfile()];
let activeId = 'p1';

function current(): ApiProfile {
  return profiles.find((p) => p.id === activeId) ?? profiles[0]!;
}

function effortOptions(model: string): Array<[ReasoningEffort, string]> {
  if (/m3\.1/i.test(model)) return [['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高'], ['max', '最高']];
  if (/(^|[-_])m3$/i.test(model)) return [['off', '关闭'], ['max', '自适应']];
  return [['medium', '不适用（该模型不支持思考参数）']];
}

function setStatus(text: string, kind: 'ok' | 'err' | '' = ''): void {
  const el = $('status');
  el.textContent = text;
  el.dataset.kind = kind;
}

async function readSettings(): Promise<Settings> {
  const res = (await chrome.runtime.sendMessage({ type: 'get-settings' })) as Settings | undefined;
  return res ?? { ...DEFAULT_SETTINGS };
}

function renderProfileSelect(): void {
  const select = $<HTMLSelectElement>('profileSelect');
  select.textContent = '';
  for (const p of profiles) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.label}（${p.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'}）`;
    select.appendChild(opt);
  }
  select.value = activeId;
}

function renderPresets(): void {
  const select = $<HTMLSelectElement>('preset');
  select.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '（选择预设以自动填写）';
  select.appendChild(none);
  PROVIDER_PRESETS.forEach((preset, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = preset.label;
    select.appendChild(opt);
  });
}

function fillModels(models: string[]): void {
  const datalist = $<HTMLDataListElement>('models');
  datalist.textContent = '';
  for (const id of models) {
    const opt = document.createElement('option');
    opt.value = id;
    datalist.appendChild(opt);
  }
}

function fillEfforts(model: string, value: ReasoningEffort): void {
  const select = $<HTMLSelectElement>('reasoningEffort');
  const options = effortOptions(model);
  select.textContent = '';
  for (const [v, label] of options) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = label;
    select.appendChild(opt);
  }
  select.value = options.some(([v]) => v === value) ? value : options[0]![0];
  $('effortHint').textContent = /m3\.1/i.test(model)
    ? '该模型强制思考，只能调档位；档位越高越慢、思考 token 越多。'
    : /(^|[-_])m3$/i.test(model)
      ? '该模型只支持关闭或自适应。'
      : '该模型不支持思考参数，此项对它无效。';
}

function presetFor(baseUrl: string) {
  return PROVIDER_PRESETS.find((p) => p.baseUrl === baseUrl);
}

function readFormIntoProfile(): ApiProfile {
  const p = current();
  const model = $<HTMLInputElement>('model').value.trim() || defaultProfile().model;
  const efforts = effortOptions(model);
  const selected = $<HTMLSelectElement>('reasoningEffort').value as ReasoningEffort;
  return {
    ...p,
    label: $<HTMLInputElement>('label').value.trim() || p.label,
    protocol: $<HTMLSelectElement>('protocol').value as ApiProtocol,
    baseUrl: $<HTMLInputElement>('baseUrl').value.trim().replace(/\/+$/, ''),
    apiKey: $<HTMLInputElement>('apiKey').value.trim(),
    model,
    reasoningEffort: efforts.some(([v]) => v === selected) ? selected : efforts[0]![0],
  };
}

function stashForm(): void {
  const updated = readFormIntoProfile();
  profiles = profiles.map((p) => (p.id === updated.id ? updated : p));
}

function loadProfileToForm(): void {
  const p = current();
  $<HTMLInputElement>('label').value = p.label;
  $<HTMLSelectElement>('protocol').value = p.protocol;
  $<HTMLInputElement>('baseUrl').value = p.baseUrl;
  $<HTMLInputElement>('apiKey').value = p.apiKey;
  $<HTMLInputElement>('model').value = p.model;
  fillEfforts(p.model, p.reasoningEffort);
  fillModels(presetFor(p.baseUrl)?.models ?? []);
  $<HTMLInputElement>('apiKey').type = 'password';
  $('toggleKey').textContent = '显示';
  $('modelHint').textContent = '';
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
  const updated = readFormIntoProfile();
  if (updated.baseUrl) {
    try {
      new URL(updated.baseUrl);
    } catch {
      setStatus('基址不是合法的网址', 'err');
      return false;
    }
    const granted = await ensureHostPermission(updated.baseUrl);
    if (!granted) {
      setStatus('未授权访问该基址，翻译会失败', 'err');
      return false;
    }
  }
  profiles = profiles.map((p) => (p.id === updated.id ? updated : p));
  const settings = await readSettings();
  await chrome.storage.local.set({
    settings: {
      ...settings,
      profiles,
      activeProfileId: activeId,
      displayMode: $<HTMLSelectElement>('displayMode').value as DisplayMode,
      widgetPosition: $<HTMLSelectElement>('widgetPosition').value as WidgetPosition,
      concurrency: Math.min(
        LIMITS.concurrencyMax,
        Math.max(1, Math.floor(Number($<HTMLInputElement>('concurrency').value)) || DEFAULT_SETTINGS.concurrency),
      ),
    },
  });
  return true;
}

async function loadModels(silent = false): Promise<void> {
  if (!silent) setStatus('拉取中…');
  const r = (await chrome.runtime.sendMessage({ type: 'list-models' })) as
    | { ok: boolean; models: string[]; message: string }
    | undefined;
  if (!r?.ok) {
    const message = r?.message ?? '后台无响应';
    $('modelHint').textContent = message;
    if (!silent) setStatus(message, 'err');
    return;
  }
  const preset = presetFor(current().baseUrl)?.models ?? [];
  fillModels([...new Set([...preset, ...r.models])]);
  $('modelHint').textContent = `${r.message}，点模型输入框即可从下拉里选`;
  if (!silent) setStatus(r.message, 'ok');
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
    const settings = await readSettings();
    await chrome.storage.local.set({
      settings: { ...settings, alwaysTranslateHosts: settings.alwaysTranslateHosts.filter((h) => h !== host) },
    });
    await refreshLists();
  });
  renderList('disabledList', s.disabledHosts, async (host) => {
    const settings = await readSettings();
    await chrome.storage.local.set({
      settings: { ...settings, disabledHosts: settings.disabledHosts.filter((h) => h !== host) },
    });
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

async function init(): Promise<void> {
  const s = await readSettings();
  profiles = s.profiles.length ? s.profiles : [defaultProfile()];
  activeId = profiles.some((p) => p.id === s.activeProfileId) ? s.activeProfileId : profiles[0]!.id;
  renderProfileSelect();
  renderPresets();
  loadProfileToForm();
  $<HTMLSelectElement>('displayMode').value = s.displayMode;
  $<HTMLSelectElement>('widgetPosition').value = s.widgetPosition;
  $<HTMLInputElement>('concurrency').value = String(s.concurrency);
  await refreshLists();
  await refreshUsage();

  $('profileSelect').addEventListener('change', () => {
    stashForm();
    activeId = $<HTMLSelectElement>('profileSelect').value;
    renderProfileSelect();
    loadProfileToForm();
    if (current().apiKey.trim()) void loadModels(true);
  });
  $('addProfile').addEventListener('click', () => {
    stashForm();
    const id = `p${Date.now().toString(36)}`;
    profiles = [...profiles, { ...defaultProfile(), id, label: `配置 ${profiles.length + 1}` }];
    activeId = id;
    renderProfileSelect();
    loadProfileToForm();
  });
  $('removeProfile').addEventListener('click', () => {
    if (profiles.length <= 1) {
      setStatus('至少保留一套配置', 'err');
      return;
    }
    profiles = profiles.filter((p) => p.id !== activeId);
    activeId = profiles[0]!.id;
    renderProfileSelect();
    loadProfileToForm();
  });
  $('preset').addEventListener('change', () => {
    const idx = $<HTMLSelectElement>('preset').value;
    if (idx === '') return;
    const preset = PROVIDER_PRESETS[Number(idx)];
    if (!preset) return;
    $<HTMLSelectElement>('protocol').value = preset.protocol;
    if (preset.baseUrl) $<HTMLInputElement>('baseUrl').value = preset.baseUrl;
    if (preset.models.length) {
      $<HTMLInputElement>('model').value = preset.models[0]!;
      fillEfforts(preset.models[0]!, 'medium');
    }
    fillModels(preset.models);
  });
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
  $('loadModels').addEventListener('click', () => void loadModels());
  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clear-cache' });
    setStatus('缓存已清除', 'ok');
  });
  $('clearKey').addEventListener('click', async () => {
    $<HTMLInputElement>('apiKey').value = '';
    if (await save()) setStatus('已清除当前配置的 API Key', 'ok');
  });

  // 有 Key 就自动拉一次模型列表，模型输入框的下拉不再是空的
  if (current().apiKey.trim()) void loadModels(true);
}

void init();
