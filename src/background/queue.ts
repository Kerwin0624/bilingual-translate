export class TaskQueue {
  private active = 0;
  private reserved = 0;
  private waiting: Array<() => void> = [];
  private base: number;
  private limit: number;
  private cooldownMs: number;
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(concurrency: number, cooldownMs = 20_000) {
    this.base = Math.max(1, Math.floor(concurrency));
    this.limit = this.base;
    this.cooldownMs = cooldownMs;
  }

  setConcurrency(concurrency: number): void {
    this.base = Math.max(1, Math.floor(concurrency));
    this.limit = this.base;
    this.pump();
  }

  onRateLimit(): void {
    this.limit = Math.max(1, Math.floor(this.limit / 2));
    if (this.restoreTimer) clearTimeout(this.restoreTimer);
    this.restoreTimer = setTimeout(() => {
      this.limit = this.base;
      this.restoreTimer = null;
      this.pump();
    }, this.cooldownMs);
    (this.restoreTimer as unknown as { unref?: () => void }).unref?.();
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    let waited = false;
    if (this.active + this.reserved >= this.limit) {
      waited = true;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    if (waited) this.reserved--;
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.pump();
    }
  }

  private pump(): void {
    while (this.active + this.reserved < this.limit && this.waiting.length) {
      const next = this.waiting.shift();
      if (!next) break;
      this.reserved++;
      next();
    }
  }
}
