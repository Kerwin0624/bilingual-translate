export type DisplayMode = 'bilingual' | 'translation-only';
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'off';
export type WidgetPosition = 'bottom-right' | 'bottom-left' | 'right-middle';
export type ApiProtocol = 'openai' | 'anthropic';

export interface ApiProfile {
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: ReasoningEffort;
}

export interface ActiveProfileInfo {
  label: string;
  protocol: ApiProtocol;
  model: string;
}

export interface PublicSettings {
  displayMode: DisplayMode;
  alwaysTranslateHosts: string[];
  disabledHosts: string[];
  widgetPosition: WidgetPosition;
  concurrency: number;
  hasApiKey: boolean;
  activeProfile: ActiveProfileInfo | null;
}

export interface Settings extends PublicSettings {
  profiles: ApiProfile[];
  activeProfileId: string;
}

export interface TranslateItem {
  id: string;
  text: string;
}

export interface TranslateResult {
  id: string;
  text: string;
}

export type TranslateErrorCode =
  | 'no-key'
  | 'auth'
  | 'balance'
  | 'rate-limit'
  | 'model'
  | 'sensitive'
  | 'network'
  | 'format'
  | 'unknown';

export interface TranslateError {
  code: TranslateErrorCode;
  message: string;
}

export interface FailedItem {
  id: string;
  error: TranslateError;
}

export type TranslateResponse =
  | { ok: true; results: TranslateResult[]; failed: FailedItem[] }
  | { ok: false; error: TranslateError };
