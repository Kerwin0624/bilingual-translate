import { LIMITS } from '../shared/constants.ts';

export interface StorageLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface Entry {
  t: string;
  at: number;
}

const PREFIX = 'c:';

export class TranslationCache {
  private storage: StorageLike;
  private maxEntries: number;
  private now: () => number;

  constructor(storage: StorageLike, maxEntries: number = LIMITS.cacheMaxEntries, now: () => number = Date.now) {
    this.storage = storage;
    this.maxEntries = maxEntries;
    this.now = now;
  }

  static key(hash: string): string {
    return `${PREFIX}${hash}`;
  }

  async getMany(hashes: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!hashes.length) return out;
    const keys = hashes.map(TranslationCache.key);
    const raw = await this.storage.get(keys);
    hashes.forEach((hash, i) => {
      const entry = raw[keys[i]!] as Entry | undefined;
      if (entry && typeof entry.t === 'string') out.set(hash, entry.t);
    });
    return out;
  }

  async setMany(entries: Map<string, string>): Promise<void> {
    if (!entries.size) return;
    const keys = [...entries.keys()].map(TranslationCache.key);
    const at = this.now();
    const payload: Record<string, Entry> = {};
    let i = 0;
    for (const [, text] of entries) payload[keys[i++]!] = { t: text, at };
    try {
      await this.storage.set(payload);
    } catch {
      // 配额满：先淘汰最旧的一批再试一次，仍失败就放弃缓存
      await this.evict();
      try {
        await this.storage.set(payload);
      } catch {
        return;
      }
    }
    if ((await this.countEntries()) > this.maxEntries) await this.evict();
  }

  async size(): Promise<number> {
    return this.countEntries();
  }

  async clear(): Promise<void> {
    const all = await this.storage.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(PREFIX));
    if (keys.length) await this.storage.remove(keys);
  }

  private async countEntries(): Promise<number> {
    const all = await this.storage.get(null);
    return Object.keys(all).filter((k) => k.startsWith(PREFIX)).length;
  }

  private async evict(): Promise<void> {
    const all = await this.storage.get(null);
    const entries = Object.entries(all)
      .filter(([k]) => k.startsWith(PREFIX))
      .map(([k, v]) => ({ k, at: (v as Entry).at ?? 0 }))
      .sort((a, b) => a.at - b.at);
    const drop = Math.ceil(entries.length * 0.2);
    if (drop > 0) await this.storage.remove(entries.slice(0, drop).map((e) => e.k));
  }
}
