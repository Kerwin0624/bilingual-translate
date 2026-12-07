export type DisplayMode = 'bilingual' | 'translation-only';
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'off';
export type WidgetPosition = 'bottom-right' | 'bottom-left' | 'right-middle';
export type ApiProtocol = 'openai' | 'anthropic';
export type FeatureKey = 'translate' | 'ask' | 'deep';

export interface ApiProfile {
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: ReasoningEffort;
}

export interface FeatureModel {
  model: string;
  reasoningEffort: ReasoningEffort;
  web: boolean;
}

export interface ActiveProfileInfo {
  label: string;
  protocol: ApiProtocol;
  model: string;
}

export interface WidgetPos {
  side: 'left' | 'right';
  top: number;
}

export interface ModelList {
  syncedAt: string;
  baseUrl: string;
  models: string[];
}

export interface PublicSettings {
  displayMode: DisplayMode;
  alwaysTranslateHosts: string[];
  disabledHosts: string[];
  widgetPosition: WidgetPosition;
  concurrency: number;
  hasApiKey: boolean;
  activeProfile: ActiveProfileInfo | null;
  features: Record<FeatureKey, FeatureModel>;
  hasTavilyKey: boolean;
  widgetCustom: WidgetPos | null;
}

export interface Settings extends PublicSettings {
  profiles: ApiProfile[];
  activeProfileId: string;
  tavilyKey: string;
  tavilyBaseUrl: string;
  modelList: ModelList | null;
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

export interface SearchSource {
  title: string;
  url: string;
}

export interface AskRequest {
  feature: 'ask' | 'deep';
  context: string;
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
}

export interface SuggestRequest {
  context: string;
}

export interface SuggestResponse {
  ok: boolean;
  questions: string[];
  error?: string;
}

export interface DeepCard {
  one: string;
  terms: string[];
  background: string;
  procurement: string;
  questions: string[];
}

export interface AskResponse {
  ok: boolean;
  answer: string;
  deep?: DeepCard | null;
  sources: SearchSource[];
  webUsed: boolean;
  followups?: string[];
  error?: string;
  /** 本次实际使用的模型与思考档位（后台现读设置得到） */
  model?: string;
  effort?: ReasoningEffort;
}
