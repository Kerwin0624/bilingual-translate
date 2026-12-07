import { DEFAULT_FEATURES, DEFAULT_SETTINGS, DEFAULT_TAVILY_BASE_URL, defaultProfile } from '../shared/constants.ts';
import type { ApiProfile, FeatureKey, FeatureModel, PublicSettings, ReasoningEffort, Settings } from '../shared/types.ts';

const KEY = 'settings';

interface LegacySettings {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

const OLD_DEFAULT_MODEL = 'MiniMax-M3.1-Flash';
const OLD_DEFAULTS: Record<FeatureKey, { model: string; reasoningEffort: ReasoningEffort }> = {
  translate: { model: OLD_DEFAULT_MODEL, reasoningEffort: 'medium' },
  ask: { model: OLD_DEFAULT_MODEL, reasoningEffort: 'medium' },
  deep: { model: OLD_DEFAULT_MODEL, reasoningEffort: 'max' },
};

/** 保存值仍等于旧默认的项换成新默认；手动改过的原样保留，联网开关沿用保存值。 */
function upgradeDefaults(features: Record<FeatureKey, FeatureModel>): Record<FeatureKey, FeatureModel> {
  const out = { ...features };
  for (const key of ['translate', 'ask', 'deep'] as const) {
    const f = features[key];
    const old = OLD_DEFAULTS[key];
    if (f.model === old.model && f.reasoningEffort === old.reasoningEffort) {
      out[key] = { ...DEFAULT_FEATURES[key], web: f.web };
    }
  }
  return out;
}

function migrate(raw: (Partial<Settings> & LegacySettings) | undefined): Settings {
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  // 存量设置里没有 profiles 字段（单 Key 时代）才迁移
  if (!Array.isArray(raw?.profiles) || !raw.profiles.length) {
    const base = defaultProfile();
    merged.profiles = [
      {
        ...base,
        protocol: raw?.baseUrl && /\/anthropic\/?$/.test(raw.baseUrl) ? 'anthropic' : base.protocol,
        baseUrl: raw?.baseUrl ?? base.baseUrl,
        apiKey: raw?.apiKey ?? '',
        model: raw?.model ?? base.model,
        reasoningEffort: raw?.reasoningEffort ?? base.reasoningEffort,
      },
    ];
  }
  if (!merged.profiles.some((p) => p.id === merged.activeProfileId)) merged.activeProfileId = merged.profiles[0]!.id;
  const profile = activeProfile(merged);
  if (!raw?.features && raw) {
    // 单 Key 时代的存量设置：三套功能模型从当前配置的模型与思考强度起步；全新安装直接用默认值
    const base: FeatureModel = { model: profile.model, reasoningEffort: profile.reasoningEffort, web: false };
    merged.features = {
      translate: { ...base },
      ask: { ...base, web: true },
      deep: { ...base, reasoningEffort: 'max', web: true },
    };
  }
  merged.features = upgradeDefaults({ ...DEFAULT_FEATURES, ...merged.features });
  if (typeof merged.tavilyBaseUrl !== 'string' || !merged.tavilyBaseUrl) merged.tavilyBaseUrl = DEFAULT_TAVILY_BASE_URL;
  return merged;
}

export function activeProfile(settings: Settings): ApiProfile {
  return settings.profiles.find((p) => p.id === settings.activeProfileId) ?? settings.profiles[0]!;
}

export async function getSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get(KEY))[KEY] as (Partial<Settings> & LegacySettings) | undefined;
  return migrate(raw);
}

export async function getPublicSettings(): Promise<PublicSettings> {
  const settings = await getSettings();
  const profile = activeProfile(settings);
  return {
    displayMode: settings.displayMode,
    alwaysTranslateHosts: settings.alwaysTranslateHosts,
    disabledHosts: settings.disabledHosts,
    widgetPosition: settings.widgetPosition,
    concurrency: settings.concurrency,
    hasApiKey: profile.apiKey.trim().length > 0,
    activeProfile: { label: profile.label, protocol: profile.protocol, model: profile.model },
    features: settings.features,
    hasTavilyKey: settings.tavilyKey.trim().length > 0,
    widgetCustom: settings.widgetCustom ?? null,
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return getSettings();
}
