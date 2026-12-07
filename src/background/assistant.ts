import { ASK_SYSTEM, DEEP_SYSTEM, LIMITS, QUERY_SYSTEM, SUGGEST_SYSTEM } from '../shared/constants.ts';
import type { AskRequest, AskResponse, DeepCard, ReasoningEffort, SearchSource, Settings, SuggestRequest, SuggestResponse } from '../shared/types.ts';
import { chatOnce, chatStream, type ChatDeps } from './chat.ts';
import { parseTranslations } from './translator.ts';
import { activeProfile } from './settings.ts';
import { searchTavily, type TavilyDeps, type TavilyResult } from './tavily.ts';

export interface AssistantDeps extends ChatDeps, TavilyDeps {
  getSettings: () => Promise<Settings>;
  recordUsage?: (promptTokens: number, completionTokens: number, model: string) => Promise<void>;
}

export function parseDeep(text: string): DeepCard | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    one: str(o.one),
    terms: arr(o.terms),
    background: str(o.background),
    procurement: str(o.procurement),
    questions: arr(o.questions).slice(0, 4),
  };
}

/** 回答末尾的 FOLLOWUPS 行由模型按固定格式给出；解析失败就整段当回答，不影响使用。 */
export function parseFollowups(text: string): { answer: string; followups: string[] } {
  const idx = text.search(/FOLLOWUPS\s*[:：]/i);
  if (idx < 0) return { answer: text.trim(), followups: [] };
  const rest = text.slice(idx);
  const start = rest.indexOf('[');
  const end = rest.lastIndexOf(']');
  if (start < 0 || end <= start) return { answer: text.trim(), followups: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rest.slice(start, end + 1));
  } catch {
    return { answer: text.trim(), followups: [] };
  }
  if (!Array.isArray(parsed)) return { answer: text.trim(), followups: [] };
  const followups = parsed
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 3);
  // 模型偶尔会把这一行包进代码块：把答案末尾残留的 ```json 去掉
  const answer = text.slice(0, idx).replace(/\n?```(?:json)?\s*$/i, '').trim();
  return { answer, followups };
}

/** 根据选中的内容现场生成几条可追问的问题，用作输入框的预填建议。 */
export async function suggest(req: SuggestRequest, deps: AssistantDeps): Promise<SuggestResponse> {
  try {
    const settings = await deps.getSettings();
    const profile = activeProfile(settings);
    const model = settings.features.ask.model || profile.model;
    const res = await chatOnce(profile, model, 'off', SUGGEST_SYSTEM, `【网页原文】\n${req.context.slice(0, 2000)}`, deps);
    await deps.recordUsage?.(res.promptTokens, res.completionTokens, model);
    const questions = (parseTranslations(res.text) ?? []).map((q) => q.trim()).filter(Boolean).slice(0, 3);
    return { ok: true, questions };
  } catch (e) {
    return { ok: false, questions: [], error: e instanceof Error ? e.message : '生成建议失败' };
  }
}

function buildUser(context: string, question: string, history: AskRequest['history'], results: TavilyResult[]): string {
  const parts: string[] = [`【网页原文】
${context}`];
  if (history?.length) {
    parts.push('【此前对话】\n' + history.map((h) => `${h.role === 'user' ? '问' : '答'}：${h.text}`).join('\n'));
  }
  parts.push(`【问题】
${question}`);
  if (results.length) {
    const block = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.content}`).join('\n\n');
    parts.push('【联网检索结果】\n' + block.slice(0, LIMITS.searchContextChars));
  }
  return parts.join('\n\n');
}

async function genQueries(profile: Parameters<typeof chatOnce>[0], model: string, context: string, question: string, deps: AssistantDeps): Promise<string[]> {
  const res = await chatOnce(profile, model, 'low', QUERY_SYSTEM, `【网页原文】
${context.slice(0, 2000)}\n\n【问题】
${question}`, deps);
  await deps.recordUsage?.(res.promptTokens, res.completionTokens, model);
  return parseTranslations(res.text) ?? [];
}

export async function ask(req: AskRequest, deps: AssistantDeps): Promise<AskResponse> {
  const settings = await deps.getSettings();
  const profile = activeProfile(settings);
  const feature = settings.features[req.feature];
  const model = feature.model || profile.model;
  const effort = feature.reasoningEffort;
  const system = req.feature === 'deep' ? DEEP_SYSTEM : ASK_SYSTEM;

  let results: TavilyResult[] = [];
  let webNote = '';
  if (feature.web) {
    if (!settings.tavilyKey.trim()) {
      webNote = '未配置 Tavily Key，本次未联网核对';
    } else {
      try {
        const queries = await genQueries(profile, model, req.context, req.question, deps);
        const seen = new Set<string>();
        for (const q of queries.slice(0, 3)) {
          for (const r of await searchTavily(q, settings.tavilyKey.trim(), settings.tavilyBaseUrl, deps)) {
            if (seen.has(r.url)) continue;
            seen.add(r.url);
            results.push(r);
          }
        }
        results = results.slice(0, LIMITS.searchResults);
        if (!results.length) webNote = '联网检索没有返回结果';
      } catch (e) {
        webNote = e instanceof Error ? e.message : '联网核对失败';
      }
    }
  }
  const sources: SearchSource[] = results.map((r) => ({ title: r.title, url: r.url }));
  const user = buildUser(req.context, req.question, req.history, results);

  try {
    const res = await chatOnce(profile, model, effort, system, user, deps);
    await deps.recordUsage?.(res.promptTokens, res.completionTokens, model);
    if (req.feature === 'deep') {
      const deep = parseDeep(res.text);
      return { ok: true, answer: deep ? deep.one : res.text.trim(), deep, sources, webUsed: sources.length > 0, model, effort };
    }
    const suffix = webNote ? `\n\n（${webNote}）` : '';
    const { answer, followups } = parseFollowups(res.text);
    return { ok: true, answer: answer + suffix, sources, webUsed: sources.length > 0, followups, model, effort };
  } catch (e) {
    return { ok: false, answer: '', sources, webUsed: sources.length > 0, error: e instanceof Error ? e.message : '请求失败', model, effort };
  }
}

export interface AskStreamEmit {
  phase(phase: 'queries' | 'search' | 'thinking' | 'answer'): void;
  thinking(delta: string): void;
  text(delta: string): void;
}

export interface AskStreamResult {
  answer: string;
  sources: SearchSource[];
  webUsed: boolean;
  followups: string[];
  model: string;
  effort: ReasoningEffort;
}

/** 追问的流式版本：阶段、思考增量、正文增量通过 emit 实时吐出。 */
export async function askStream(req: AskRequest, deps: AssistantDeps, emit: AskStreamEmit, signal: AbortSignal): Promise<AskStreamResult> {
  const settings = await deps.getSettings();
  const profile = activeProfile(settings);
  const feature = settings.features.ask;
  const model = feature.model || profile.model;
  const effort = feature.reasoningEffort;

  let results: TavilyResult[] = [];
  let webNote = '';
  if (feature.web) {
    if (!settings.tavilyKey.trim()) {
      webNote = '未配置 Tavily Key，本次未联网核对';
    } else {
      try {
        emit.phase('queries');
        const queries = await genQueries(profile, model, req.context, req.question, deps);
        emit.phase('search');
        const seen = new Set<string>();
        for (const q of queries.slice(0, 3)) {
          for (const r of await searchTavily(q, settings.tavilyKey.trim(), settings.tavilyBaseUrl, deps)) {
            if (seen.has(r.url)) continue;
            seen.add(r.url);
            results.push(r);
          }
        }
        results = results.slice(0, LIMITS.searchResults);
        if (!results.length) webNote = '联网检索没有返回结果';
      } catch (e) {
        webNote = e instanceof Error ? e.message : '联网核对失败';
      }
    }
  }

  const sources: SearchSource[] = results.map((r) => ({ title: r.title, url: r.url }));
  const user = buildUser(req.context, req.question, req.history, results);
  emit.phase('thinking');
  let answered = false;
  const res = await chatStream(
    profile,
    model,
    effort,
    ASK_SYSTEM,
    user,
    deps,
    {
      onThinking: (delta) => emit.thinking(delta),
      onText: (delta) => {
        if (!answered) {
          answered = true;
          emit.phase('answer');
        }
        emit.text(delta);
      },
    },
    signal,
  );
  await deps.recordUsage?.(res.promptTokens, res.completionTokens, model);
  const suffix = webNote ? `\n\n（${webNote}）` : '';
  const { answer, followups } = parseFollowups(res.text);
  return { answer: answer + suffix, sources, webUsed: sources.length > 0, followups, model, effort };
}

