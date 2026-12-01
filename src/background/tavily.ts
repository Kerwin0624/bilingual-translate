import { LIMITS } from '../shared/constants.ts';

export interface TavilyResult {
  title: string;
  url: string;
  content: string;
}

export interface TavilyDeps {
  fetch: typeof fetch;
}

export async function searchTavily(query: string, apiKey: string, baseUrl: string, deps: TavilyDeps): Promise<TavilyResult[]> {
  const res = await deps.fetch(`${baseUrl.replace(/\/+$/, '')}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: LIMITS.searchResults, include_answer: false }),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Tavily Key 无效');
  if (res.status === 429) throw new Error('Tavily 请求过于频繁');
  if (!res.ok) throw new Error(`Tavily 搜索失败（HTTP ${res.status}）`);
  const json = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (json.results ?? [])
    .filter((r) => typeof r.url === 'string' && r.url.length > 0)
    .map((r) => ({ title: r.title || r.url!, url: r.url!, content: (r.content ?? '').slice(0, 1200) }));
}
