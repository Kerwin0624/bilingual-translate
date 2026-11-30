export type DisplayMode = 'bilingual' | 'translation-only';
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'off';
export type WidgetPosition = 'bottom-right' | 'bottom-left' | 'right-middle';

export interface PublicSettings {
  model: string;
  reasoningEffort: ReasoningEffort;
  displayMode: DisplayMode;
  alwaysTranslateHosts: string[];
  disabledHosts: string[];
  widgetPosition: WidgetPosition;
  concurrency: number;
  hasApiKey: boolean;
}

export interface Settings extends PublicSettings {
  apiKey: string;
  baseUrl: string;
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
