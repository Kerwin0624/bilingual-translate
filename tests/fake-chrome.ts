export interface FakeStorage {
  data: Map<string, unknown>;
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
}

export function installFakeChrome(): FakeStorage {
  const data = new Map<string, unknown>();
  const pick = (keys?: string | string[] | null): string[] => {
    if (keys === undefined || keys === null) return [...data.keys()];
    return Array.isArray(keys) ? keys : [keys];
  };
  const storage: FakeStorage = {
    data,
    async get(keys) {
      const out: Record<string, unknown> = {};
      for (const k of pick(keys)) if (data.has(k)) out[k] = data.get(k);
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(keys) {
      for (const k of pick(keys)) data.delete(k);
    },
    async clear() {
      data.clear();
    },
  };
  (globalThis as unknown as Record<string, unknown>).chrome = { storage: { local: storage } };
  return storage;
}
