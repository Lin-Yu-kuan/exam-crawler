import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { ParseStatus, SOURCE_PAGE } from '../src/core/models';
import {
  AccessDeniedError,
  BTN_QUERY,
  BlockedHostError,
  IBTN_FULL,
  MoexClient,
  SUBJECT_KEYWORD_CONTROL,
} from '../src/core/moexClient';
import { YEAR_END_CONTROL } from '../src/core/parser';
import { QueryService } from '../src/core/queryService';
import { RateLimiter } from '../src/core/rateLimiter';
import { ManifestStore } from '../src/storage/manifestStore';

const HTML_DIR = resolve(__dirname, 'fixtures/html');
const readHtml = (name: string) => readFileSync(resolve(HTML_DIR, name), 'utf-8');

function fastLimiter(): RateLimiter {
  return new RateLimiter({
    minIntervalMs: 0,
    maxIntervalMs: 0,
    backoffBaseMs: 1,
    backoffCapMs: 5,
    sleep: async () => undefined,
  });
}

describe('MoexClient & QueryService — WebForms 協定、錯誤處理與快取', () => {
  it('進階查詢會依序執行 GET 表單 → ibtnFull 切換 → 迄年 postback → btnQuery（且不送空白關鍵字）', async () => {
    const simpleHtml = readHtml('search_form.html');
    const fullHtml = readHtml('full_form.html');
    const resultHtml = readHtml('result_sample.html');

    const sentBodies: URLSearchParams[] = [];
    let callIdx = 0;

    const mockFetch: typeof fetch = async (_input, init) => {
      callIdx += 1;
      const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams();
      sentBodies.push(body);
      const html =
        callIdx === 1
          ? simpleHtml
          : callIdx === 2
            ? fullHtml
            : callIdx === 3
              ? fullHtml
              : resultHtml;
      return new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const client = new MoexClient({
      rateLimiter: fastLimiter(),
      fetchImpl: mockFetch,
      clearCookies: async () => undefined,
    });

    const html = await client.search({
      yearRoc: 113,
      keywords: ['', '', '行政法'],
    });

    expect(html).toContain('ctl00_holderContent_tblExamQand');
    expect(callIdx).toBe(4);
    expect(sentBodies[1].has(`${IBTN_FULL}.x`)).toBe(true);
    expect(sentBodies[2].get('__EVENTTARGET')).toBe(YEAR_END_CONTROL);
    expect(sentBodies[3].get(BTN_QUERY)).toBe('查詢');
    expect(sentBodies[3].get(SUBJECT_KEYWORD_CONTROL)).toBe('行政法');
    expect(sentBodies[3].has('ctl00$holderContent$txtCategoryName')).toBe(false);
  });

  it('拒絕非官方網域並於 HTTP 403 立即中止不重試', async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      return new Response('Forbidden', { status: 403 });
    };

    const client = new MoexClient({
      rateLimiter: fastLimiter(),
      fetchImpl: mockFetch,
      clearCookies: async () => undefined,
    });

    expect(() => client.validateUrl('https://evil.example.com/exam')).toThrow(BlockedHostError);
    await expect(client.fetchForm(true)).rejects.toThrow(AccessDeniedError);
    expect(calls).toBe(1);
  });

  it('QueryService 支援 24 小時 IndexedDB 快取命中與強制重新查詢', async () => {
    const resultHtml = readHtml('result_sample.html');
    let searchCalls = 0;

    const store = new ManifestStore(`test-query-db-${Date.now()}`);
    const service = new QueryService({
      client: {
        async search() {
          searchCalls += 1;
          return resultHtml;
        },
      },
      store,
      sourceUrl: SOURCE_PAGE,
    });

    const spec = {
      startYear: 113,
      endYear: 113,
      examCode: '',
      examNameKeyword: '',
      categoryKeyword: '',
      subjectKeyword: '',
    };

    const first = await service.query(spec);
    expect(first.status).toBe(ParseStatus.OK);
    expect(first.cached).toBe(false);
    expect(searchCalls).toBe(1);

    const second = await service.query(spec);
    expect(second.cached).toBe(true);
    expect(second.records.length).toBe(first.records.length);
    expect(searchCalls).toBe(1);

    const forced = await service.query(spec, { forceRefresh: true });
    expect(forced.cached).toBe(false);
    expect(searchCalls).toBe(2);

    await store.close();
  });
});
