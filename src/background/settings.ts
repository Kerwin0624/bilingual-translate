import { DEFAULT_SETTINGS } from '../shared/constants.ts';
import type { PublicSettings, Settings } from '../shared/types.ts';

const KEY = 'settings';

export async function getSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get(KEY))[KEY] as Partial<Settings> | undefined;
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  merged.hasApiKey = merged.apiKey.trim().length > 0;
  return merged;
}

export async function getPublicSettings(): Promise<PublicSettings> {
  const { apiKey: _apiKey, baseUrl: _baseUrl, ...pub } = await getSettings();
  return pub;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return getSettings();
}
