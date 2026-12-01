import { DEFAULT_SETTINGS, defaultProfile } from '../shared/constants.ts';
import type { ApiProfile, PublicSettings, ReasoningEffort, Settings } from '../shared/types.ts';

const KEY = 'settings';

interface LegacySettings {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

function migrate(raw: (Partial<Settings> & LegacySettings) | undefined): Settings {
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  // 存量设置里没有 profiles 字段（单 Key 时代）才迁移
  if (!Array.isArray(raw?.profiles) || !raw.profiles.length) {
    // 旧版单 Key 设置迁移成一套配置
    const base = defaultProfile();
    merged.profiles = [
      {
        ...base,
        baseUrl: raw?.baseUrl ?? base.baseUrl,
        apiKey: raw?.apiKey ?? '',
        model: raw?.model ?? base.model,
        reasoningEffort: raw?.reasoningEffort ?? base.reasoningEffort,
      },
    ];
  }
  if (!merged.profiles.some((p) => p.id === merged.activeProfileId)) merged.activeProfileId = merged.profiles[0]!.id;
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
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return getSettings();
}
