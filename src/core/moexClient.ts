/**
 * 考選部 ASP.NET WebForms 查詢客戶端（純瀏覽器 fetch，零中轉伺服器）。
 *
 * - 透過共用 RateLimiter 控制全站限速與退避。
 * - 支援簡易查詢（btnSearch）與進階關鍵字查詢（ibtnFull → 迄年 postback → btnQuery）。
 * - 支援 chrome.cookies 清除考選部 Session Cookie 避免 ViewState 殘留。
 * - 嚴格網域白名單驗證，403 立即停止，429/503 尊重 Retry-After。
 */

import { type SearchFormPage, SOURCE_PAGE } from './models';
import {
  EXAM_CODE_CONTROL,
  YEAR_END_CONTROL,
  YEAR_START_CONTROL,
  decodeHtmlBytes,
  parseSearchForm,
} from './parser';
import { RateLimiter } from './rateLimiter';

export const DEFAULT_ALLOWED_HOSTS = ['wwwq.moex.gov.tw', 'www.moex.gov.tw'] as const;
export const ERROR_PAGE_MARKER = 'htmNotFoundPage';
export const ROC_OFFSET = 1911;

export const IBTN_FULL = 'ctl00$holderContent$ibtnFull';
export const BTN_QUERY = 'ctl00$holderContent$btnQuery';
export const BTN_SEARCH = 'ctl00$holderContent$btnSearch';
export const DISPLAY_MODE_CONTROL = 'ctl00$holderContent$ddlExamDisplayMode1';
export const EXAM_KEYWORD_CONTROL = 'ctl00$holderContent$txtExamSetName';
export const CATEGORY_KEYWORD_CONTROL = 'ctl00$holderContent$txtCategoryName';
export const SUBJECT_KEYWORD_CONTROL = 'ctl00$holderContent$txtSubjectName';

export type KeywordTuple = readonly [string, string, string];

export class SourceError extends Error {
  readonly category: string;
  constructor(message: string, category = 'source-error') {
    super(message);
    this.name = 'SourceError';
    this.category = category;
  }
}

export class BlockedHostError extends SourceError {
  constructor(url: string) {
    super(`網址不在允許的官方來源內，已拒絕連線：${url}`, 'blocked-host');
    this.name = 'BlockedHostError';
  }
}

export class AccessDeniedError extends SourceError {
  constructor(url: string) {
    super(
      `來源拒絕存取（HTTP 403）：${url}。已停止對此來源的新請求，請稍後再試或確認使用規範`,
      'access-denied',
    );
    this.name = 'AccessDeniedError';
  }
}

export class NotFoundError extends SourceError {
  constructor(url: string) {
    super(`找不到資源（HTTP 404）：${url}`, 'not-found');
    this.name = 'NotFoundError';
  }
}

export class RateLimitedError extends SourceError {
  constructor(url: string, attempts: number) {
    super(`來源持續限流（已嘗試 ${attempts} 次）：${url}，請稍後再試`, 'rate-limited');
    this.name = 'RateLimitedError';
  }
}

export class SourceErrorPageError extends SourceError {
  constructor(url: string) {
    super(`來源回應為錯誤頁：${url}`, 'error-page');
    this.name = 'SourceErrorPageError';
  }
}

export class ViewStateExpiredError extends SourceError {
  constructor() {
    super('表單狀態已失效，已重建連線', 'viewstate-expired');
    this.name = 'ViewStateExpiredError';
  }
}

export function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseFloat(trimmed);
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return Math.max(0, (parsed - Date.now()) / 1000);
}

export async function clearMoexCookies(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.cookies) {
    return;
  }
  try {
    const cookies = await chrome.cookies.getAll({ domain: 'moex.gov.tw' });
    await Promise.all(
      cookies.map((c) => {
        const cleanDomain = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
        const url = `https://${cleanDomain}${c.path}`;
        return chrome.cookies.remove({ url, name: c.name }).catch(() => undefined);
      }),
    );
  } catch {
    // 非擴充環境或無 cookie 權限時安全忽略
  }
}

export interface MoexClientOptions {
  rateLimiter?: RateLimiter;
  fetchImpl?: typeof fetch;
  allowedHosts?: readonly string[];
  timeoutMs?: number;
  maxAttempts?: number;
  startUrl?: string;
  clearCookies?: () => Promise<void>;
}

export class MoexClient {
  private readonly limiter: RateLimiter;
  private readonly fetchFn: typeof fetch;
  private readonly allowedHosts: Set<string>;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly startUrl: string;
  private readonly clearCookiesFn: () => Promise<void>;

  private form: SearchFormPage | null = null;
  private values: Record<string, string> = {};
  private advancedKeywords: KeywordTuple | null = null;

  public requestCount = 0;
  public postbackCount = 0;

  constructor(options: MoexClientOptions = {}) {
    this.limiter = options.rateLimiter ?? new RateLimiter();
    this.fetchFn = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.allowedHosts = new Set((options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS).map((h) => h.toLowerCase()));
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 4);
    this.startUrl = options.startUrl ?? SOURCE_PAGE;
    this.clearCookiesFn = options.clearCookies ?? clearMoexCookies;
  }

  validateUrl(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BlockedHostError(url);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BlockedHostError(url);
    }
    if (!this.allowedHosts.has(parsed.hostname.toLowerCase())) {
      throw new BlockedHostError(url);
    }
  }

  async reset(): Promise<void> {
    await this.clearCookiesFn();
    this.form = null;
    this.values = {};
    this.advancedKeywords = null;
  }

  private async sendOnce(
    method: 'GET' | 'POST',
    url: string,
    data?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    this.validateUrl(url);

    return this.limiter.run(async () => {
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort(signal?.reason);
      if (signal?.aborted) {
        throw new DOMException('操作已取消', 'AbortError');
      }
      signal?.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('請求逾時')), this.timeoutMs);

      try {
        const init: RequestInit = {
          method,
          credentials: 'include',
          redirect: 'follow',
          signal: controller.signal,
        };
        if (method === 'POST' && data) {
          const body = new URLSearchParams();
          for (const [k, v] of Object.entries(data)) {
            body.append(k, v);
          }
          init.body = body;
          init.headers = {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          };
        }
        const response = await this.fetchFn(url, init);
        this.requestCount += 1;
        if (response.url) {
          this.validateUrl(response.url);
        }
        return response;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    }, signal);
  }

  private async requestHtml(
    method: 'GET' | 'POST',
    url: string,
    data?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{ html: string; finalUrl: string }> {
    let attempt = 0;
    while (true) {
      attempt += 1;
      let response: Response;
      try {
        response = await this.sendOnce(method, url, data, signal);
      } catch (err) {
        if (signal?.aborted) {
          throw new DOMException('操作已取消', 'AbortError');
        }
        if (err instanceof SourceError) {
          throw err;
        }
        this.limiter.recordThrottle();
        if (attempt >= this.maxAttempts) {
          const name = err instanceof Error ? err.name : 'NetworkError';
          throw new SourceError(`連線失敗（${name}），已重試 ${attempt} 次：${url}`, 'transport-error');
        }
        await this.limiter.waitBackoff(attempt, signal);
        continue;
      }

      const status = response.status;
      if (status === 429 || status === 503) {
        this.limiter.recordThrottle();
        const retryAfter = parseRetryAfterSeconds(response.headers.get('retry-after'));
        if (retryAfter !== null && retryAfter > 0) {
          this.limiter.applyRetryAfter(retryAfter);
        } else if (attempt < this.maxAttempts) {
          await this.limiter.waitBackoff(attempt, signal);
        }
        if (attempt >= this.maxAttempts) {
          throw new RateLimitedError(url, attempt);
        }
        continue;
      }
      if (status === 403) {
        throw new AccessDeniedError(url);
      }
      if (status === 404) {
        throw new NotFoundError(url);
      }
      if (status >= 500) {
        this.limiter.recordThrottle();
        if (attempt >= this.maxAttempts) {
          throw new SourceError(`來源暫時無法使用（HTTP ${status}）：${url}`, 'server-error');
        }
        await this.limiter.waitBackoff(attempt, signal);
        continue;
      }
      if (status >= 400) {
        throw new SourceError(`來源回應 HTTP ${status}：{${url}}`, 'http-error');
      }

      const finalUrl = response.url || url;
      if (finalUrl.includes(ERROR_PAGE_MARKER)) {
        throw new SourceErrorPageError(finalUrl);
      }

      const buffer = await response.arrayBuffer();
      const { html } = decodeHtmlBytes(buffer, response.headers.get('content-type') ?? '');
      this.limiter.recordSuccess();
      return { html, finalUrl };
    }
  }

  private rememberForm(html: string): SearchFormPage {
    const parsed = parseSearchForm(html, this.startUrl);
    this.form = parsed;
    this.values = { ...parsed.selectValues };
    return parsed;
  }

  private async ensureForm(force = false, signal?: AbortSignal): Promise<SearchFormPage> {
    if (!this.form || force) {
      const { html } = await this.requestHtml('GET', this.startUrl, undefined, signal);
      return this.rememberForm(html);
    }
    return this.form;
  }

  private buildPayload(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.form?.hiddenFields ?? {}),
      ...this.values,
      ...(extra ?? {}),
    };
  }

  private async postback(control: string, value: string, signal?: AbortSignal): Promise<void> {
    const form = await this.ensureForm(false, signal);
    this.values[control] = value;
    const { html } = await this.requestHtml(
      'POST',
      form.action,
      this.buildPayload({ __EVENTTARGET: control, __EVENTARGUMENT: '' }),
      signal,
    );
    this.postbackCount += 1;
    this.rememberForm(html);
  }

  async fetchForm(force = false, signal?: AbortSignal): Promise<SearchFormPage> {
    return this.ensureForm(force, signal);
  }

  async setEndYear(yearRoc: number, signal?: AbortSignal): Promise<void> {
    const target = String(yearRoc + ROC_OFFSET);
    await this.ensureForm(false, signal);
    if (this.values[YEAR_END_CONTROL] === target) {
      return;
    }
    await this.postback(YEAR_END_CONTROL, target, signal);
  }

  private async enterAdvanced(keywords: KeywordTuple, signal?: AbortSignal): Promise<SearchFormPage> {
    await this.reset();
    const form = await this.ensureForm(true, signal);
    const { html } = await this.requestHtml(
      'POST',
      form.action,
      this.buildPayload({
        [`${IBTN_FULL}.x`]: '10',
        [`${IBTN_FULL}.y`]: '10',
      }),
      signal,
    );
    this.postbackCount += 1;
    this.advancedKeywords = keywords;
    return this.rememberForm(html);
  }

  private sameKeywords(a: KeywordTuple | null, b: KeywordTuple | null): boolean {
    if (!a || !b) return a === b;
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }

  async search(params: {
    yearRoc: number;
    examCode?: string;
    keywords?: KeywordTuple | null;
    signal?: AbortSignal;
  }): Promise<string> {
    const { yearRoc, examCode = '', signal } = params;
    const rawKw = params.keywords ?? null;
    const normalizedKw: KeywordTuple | null =
      rawKw && (rawKw[0].trim() || rawKw[1].trim() || rawKw[2].trim())
        ? [rawKw[0].trim(), rawKw[1].trim(), rawKw[2].trim()]
        : null;

    const executeSearch = async (): Promise<string> => {
      const adYear = String(yearRoc + ROC_OFFSET);
      if (normalizedKw) {
        if (!this.sameKeywords(this.advancedKeywords, normalizedKw) || !this.form) {
          await this.enterAdvanced(normalizedKw, signal);
        }
        await this.setEndYear(yearRoc, signal);
        this.values[YEAR_START_CONTROL] = adYear;
        this.values[YEAR_END_CONTROL] = adYear;
        if (examCode) {
          this.values[EXAM_CODE_CONTROL] = examCode;
        }
        const extra: Record<string, string> = {
          [BTN_QUERY]: '查詢',
          [DISPLAY_MODE_CONTROL]: '0',
        };
        if (normalizedKw[0]) extra[EXAM_KEYWORD_CONTROL] = normalizedKw[0];
        if (normalizedKw[1]) extra[CATEGORY_KEYWORD_CONTROL] = normalizedKw[1];
        if (normalizedKw[2]) extra[SUBJECT_KEYWORD_CONTROL] = normalizedKw[2];

        const form = await this.ensureForm(false, signal);
        const { html } = await this.requestHtml('POST', form.action, this.buildPayload(extra), signal);
        this.rememberForm(html);
        return html;
      }

      if (this.advancedKeywords !== null) {
        await this.reset();
      }
      await this.ensureForm(false, signal);
      await this.setEndYear(yearRoc, signal);
      this.values[YEAR_START_CONTROL] = adYear;
      this.values[YEAR_END_CONTROL] = adYear;
      this.values[EXAM_CODE_CONTROL] = examCode;

      const form = await this.ensureForm(false, signal);
      const { html } = await this.requestHtml(
        'POST',
        form.action,
        this.buildPayload({ [BTN_SEARCH]: '查詢' }),
        signal,
      );
      this.rememberForm(html);
      return html;
    };

    // 若表單狀態失效，重建 Session 並重播一次
    for (let replay = 0; replay < 2; replay++) {
      try {
        const html = await executeSearch();
        if (
          replay === 0 &&
          (html.includes('Validation of viewstate MAC failed') ||
            html.includes('狀態資訊無效') ||
            html.includes('ViewState'))
        ) {
          // 僅當頁面缺少結果表格且明顯為 ViewState 失效時重建
          if (!html.includes('ctl00_holderContent_tblExamQand')) {
            await this.reset();
            continue;
          }
        }
        return html;
      } catch (err) {
        if (err instanceof ViewStateExpiredError && replay === 0) {
          await this.reset();
          continue;
        }
        throw err;
      }
    }
    throw new ViewStateExpiredError();
  }
}
