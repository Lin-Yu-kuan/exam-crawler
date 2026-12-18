/**
 * 全域共用限速器：控制同站點在途請求數上限（1～4）與全域啟動隨機間隔（0.5～1.5s）。
 * 所有查詢與下載任務必須共用同一個實例。
 */

export interface RateLimitConfig {
  maxInFlight?: number;
  minIntervalMs?: number;
  maxIntervalMs?: number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  adaptive?: boolean;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export const MIN_IN_FLIGHT = 1;
export const MAX_IN_FLIGHT = 4;
export const DEFAULT_IN_FLIGHT = 2;

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('操作已取消', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('操作已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class RateLimiter {
  private maxInFlight: number;
  private readonly minIntervalMs: number;
  private readonly maxIntervalMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffCapMs: number;
  private readonly adaptive: boolean;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  private inFlight = 0;
  private waiters: Array<() => void> = [];
  private nextAllowedAt = 0;
  private gateChain: Promise<void> = Promise.resolve();
  private consecutiveThrottles = 0;

  constructor(config: RateLimitConfig = {}) {
    this.maxInFlight = Math.min(
      MAX_IN_FLIGHT,
      Math.max(MIN_IN_FLIGHT, config.maxInFlight ?? DEFAULT_IN_FLIGHT),
    );
    this.minIntervalMs = config.minIntervalMs ?? 500;
    this.maxIntervalMs = config.maxIntervalMs ?? 1500;
    this.backoffBaseMs = config.backoffBaseMs ?? 1000;
    this.backoffCapMs = config.backoffCapMs ?? 30_000;
    this.adaptive = config.adaptive ?? true;
    this.sleepFn = config.sleep ?? defaultSleep;
    this.nowFn = config.now ?? (() => Date.now());
    this.randomFn = config.random ?? (() => Math.random());
  }

  getMaxInFlight(): number {
    return this.maxInFlight;
  }

  setMaxInFlight(limit: number): void {
    this.maxInFlight = Math.min(MAX_IN_FLIGHT, Math.max(MIN_IN_FLIGHT, Math.floor(limit)));
    this.drainWaiters();
  }

  private nextInterval(): number {
    const span = Math.max(0, this.maxIntervalMs - this.minIntervalMs);
    const base = this.minIntervalMs + span * this.randomFn();
    if (!this.adaptive || this.consecutiveThrottles === 0) {
      return base;
    }
    const factor = Math.min(4, 1 + this.consecutiveThrottles * 0.5);
    return base * factor;
  }

  private async acquireConcurrency(signal?: AbortSignal): Promise<void> {
    while (this.inFlight >= this.maxInFlight) {
      if (signal?.aborted) {
        throw new DOMException('操作已取消', 'AbortError');
      }
      await new Promise<void>((resolve, reject) => {
        const onWake = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.waiters.indexOf(onWake);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new DOMException('操作已取消', 'AbortError'));
        };
        this.waiters.push(onWake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    this.inFlight += 1;
  }

  private releaseConcurrency(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.drainWaiters();
  }

  private drainWaiters(): void {
    while (this.inFlight < this.maxInFlight && this.waiters.length > 0) {
      const wake = this.waiters.shift();
      wake?.();
    }
  }

  private async waitStartPace(signal?: AbortSignal): Promise<void> {
    // 以序列化鏈保證多個 worker 共享同一個啟動節奏
    const prev = this.gateChain;
    let releaseGate!: () => void;
    this.gateChain = new Promise<void>((res) => {
      releaseGate = res;
    });
    await prev;
    try {
      const waitMs = Math.max(0, this.nextAllowedAt - this.nowFn());
      if (waitMs > 0) {
        await this.sleepFn(waitMs, signal);
      }
      this.nextAllowedAt = this.nowFn() + this.nextInterval();
    } finally {
      releaseGate();
    }
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquireConcurrency(signal);
    try {
      await this.waitStartPace(signal);
      return await fn();
    } finally {
      this.releaseConcurrency();
    }
  }

  recordThrottle(): void {
    this.consecutiveThrottles = Math.min(6, this.consecutiveThrottles + 1);
  }

  recordSuccess(): void {
    if (this.consecutiveThrottles > 0) {
      this.consecutiveThrottles -= 1;
    }
  }

  applyRetryAfter(seconds: number): void {
    const until = this.nowFn() + Math.max(0, seconds) * 1000;
    if (until > this.nextAllowedAt) {
      this.nextAllowedAt = until;
    }
  }

  async waitBackoff(attempt: number, signal?: AbortSignal): Promise<void> {
    const exp = Math.min(this.backoffCapMs, this.backoffBaseMs * 2 ** Math.max(0, attempt - 1));
    const jitter = exp * 0.25 * this.randomFn();
    await this.sleepFn(exp + jitter, signal);
  }
}
