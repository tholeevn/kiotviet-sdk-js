import { describe, expect, it } from 'vitest';
import { createHttp, type HttpOptions } from '../src/http.js';
import { KiotVietError, type KiotVietErrorKind } from '../src/errors.js';
import type { TokenProvider } from '../src/auth.js';
import { fakeFetch, type FakeResponse } from './helpers/fake-fetch.js';

function fakeTokens(): TokenProvider {
  let cur = 'TOKEN-ONE';
  return {
    async getToken() {
      return cur;
    },
    invalidate(t) {
      if (t === cur) cur = 'TOKEN-TWO';
    },
    secrets: () => ['CS-long-secret', 'TOKEN-ONE', 'TOKEN-TWO'],
  };
}

function setup(responses: FakeResponse[], extra: Partial<HttpOptions> = {}) {
  const f = fakeFetch(responses);
  const sleeps: number[] = [];
  const http = createHttp({
    tokens: fakeTokens(),
    retailer: 'shop1',
    fetch: f.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0,
    now: () => 0,
    ...extra,
  });
  return { http, calls: f.calls, sleeps };
}

async function fail(p: Promise<unknown>): Promise<KiotVietError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(KiotVietError);
    return e as KiotVietError;
  }
  throw new Error('expected rejection');
}

const hdr = (init: RequestInit, k: string) => new Headers(init.headers).get(k);

describe('http basics', () => {
  it('sends headers and query', async () => {
    const { http, calls } = setup([{ json: { ok: 1 } }]);
    const r = await http.get('/products', {
      pageSize: 2,
      BranchIds: [1, 2],
      lastModifiedFrom: new Date('2026-12-15T01:00:00Z'),
      x: undefined,
      flag: true,
    });
    expect(r).toEqual({ ok: 1 });
    const u = new URL(calls[0]!.url);
    expect(u.origin + u.pathname).toBe('https://public.kiotapi.com/products');
    expect(u.searchParams.get('pageSize')).toBe('2');
    expect(u.searchParams.getAll('BranchIds')).toEqual(['1', '2']);
    expect(u.search).toContain('lastModifiedFrom=2026-12-15T08%3A00%3A00');
    expect(u.searchParams.has('x')).toBe(false);
    expect(u.searchParams.get('flag')).toBe('true');
    expect(hdr(calls[0]!.init, 'Retailer')).toBe('shop1');
    expect(hdr(calls[0]!.init, 'Authorization')).toBe('Bearer TOKEN-ONE');
  });

  it('post sends JSON', async () => {
    const { http, calls } = setup([{ json: { id: 1 } }]);
    await http.post('/orders', { a: 1 });
    expect(calls[0]!.init.method).toBe('POST');
    expect(hdr(calls[0]!.init, 'content-type')).toBe('application/json');
    expect(calls[0]!.init.body).toBe('{"a":1}');
  });

  it('empty 200 body on delete returns null', async () => {
    const { http } = setup([{ status: 200, text: '' }]);
    expect(await http.delete('/orders/1')).toBeNull();
  });

  it('non-JSON bodies', async () => {
    const a = setup([{ status: 502, text: '<html>' }], { maxRetries: 0 });
    const e = await fail(a.http.get('/x'));
    expect(e.kind).toBe('server');
    expect(e.httpStatus).toBe(502);
    const b = setup([{ status: 200, text: '<html>' }]);
    expect((await fail(b.http.get('/x'))).kind).toBe('payload');
  });
});

describe('non-JSON 2xx on writes', () => {
  const html = { status: 200, text: '<html>OK</html>' };
  it.each([
    ['POST', (h: ReturnType<typeof setup>['http']) => h.post('/orders', { a: 1 })],
    ['PUT', (h: ReturnType<typeof setup>['http']) => h.put('/customers/1', { a: 1 })],
    ['DELETE', (h: ReturnType<typeof setup>['http']) => h.delete('/orders/1')],
  ])('%s is uncertain after exactly one request', async (_m, run) => {
    const { http, calls } = setup([html]);
    const e = await fail(run(http));
    expect(e.kind).toBe('uncertain');
    expect(e.httpStatus).toBe(200);
    expect(e.raw).toBe('<html>OK</html>');
    expect(calls).toHaveLength(1);
  });
  it('error JSON bodies keep only responseStatus', async () => {
    const { http } = setup([{ status: 420, json: { responseStatus: { errorCode: 'X', message: 'm' }, customerName: 'Secret' } }]);
    const e = await fail(http.post('/orders', {}));
    expect(e.kind).toBe('bad_request');
    expect(e.raw).toEqual({ responseStatus: { errorCode: 'X', message: 'm' } });
  });
});

describe('getRateLimit validation', () => {
  it.each([0, -1, 1.5, NaN, Infinity])('rejects perHour %s with kind config', (n) => {
    try {
      setup([], { getRateLimitPerHour: n });
    } catch (e) {
      expect(e).toBeInstanceOf(KiotVietError);
      expect((e as KiotVietError).kind).toBe('config');
      return;
    }
    throw new Error('expected throw');
  });
  it('accepts 1', () => {
    expect(() => setup([], { getRateLimitPerHour: 1 })).not.toThrow();
  });
});

describe('GET retries', () => {
  it('honours Retry-After on 429', async () => {
    const { http, calls, sleeps } = setup([{ status: 429, headers: { 'retry-after': '2' } }, { json: {} }]);
    await http.get('/x');
    expect(sleeps).toEqual([2000]);
    expect(calls).toHaveLength(2);
  });

  it('caps Retry-After at 60s', async () => {
    const { http, sleeps } = setup([{ status: 429, headers: { 'retry-after': '120' } }, { json: {} }]);
    await http.get('/x');
    expect(sleeps).toEqual([60000]);
  });

  it('backs off on 5xx', async () => {
    const { http, calls, sleeps } = setup([{ status: 500 }, { status: 502 }, { json: {} }]);
    await http.get('/x');
    expect(sleeps).toEqual([1000, 2000]);
    expect(calls).toHaveLength(3);
  });

  it('gives up after maxRetries', async () => {
    const { http, calls } = setup([{ status: 503 }], { maxRetries: 4 });
    expect((await fail(http.get('/x'))).kind).toBe('server');
    expect(calls).toHaveLength(5);
  });

  it('network error with maxRetries 0', async () => {
    const { http, calls } = setup([{ throws: new TypeError('fetch failed') }], { maxRetries: 0 });
    expect((await fail(http.get('/x'))).kind).toBe('network');
    expect(calls).toHaveLength(1);
  });

  it('429 exhausted -> rate_limited', async () => {
    const { http } = setup([{ status: 429 }], { maxRetries: 1 });
    expect((await fail(http.get('/x'))).kind).toBe('rate_limited');
  });

  it.each([
    [400, 'bad_request'],
    [403, 'forbidden'],
    [404, 'not_found'],
  ] as [number, KiotVietErrorKind][])('does not retry %i', async (status, kind) => {
    const { http, calls } = setup([{ status, json: { message: 'boom' } }]);
    const e = await fail(http.get('/x'));
    expect(e.kind).toBe(kind);
    expect(e.message).toBe('boom');
    expect(calls).toHaveLength(1);
  });

  it('caller abort on GET -> network, no retry', async () => {
    const ac = new AbortController();
    ac.abort();
    const { http, calls } = setup([{ throws: new DOMException('aborted', 'AbortError') }]);
    const e = await fail(http.get('/x', undefined, { signal: ac.signal }));
    expect(e.kind).toBe('network');
    expect(calls).toHaveLength(1);
  });
});

describe('writes', () => {
  it('timeout on POST -> uncertain, one request', async () => {
    const { http, calls } = setup([{ throws: new DOMException('timeout', 'TimeoutError') }]);
    expect((await fail(http.post('/orders', {}))).kind).toBe('uncertain');
    expect(calls).toHaveLength(1);
  });

  it('network error on PUT -> uncertain', async () => {
    const { http, calls } = setup([{ throws: new TypeError('fetch failed') }]);
    expect((await fail(http.put('/orders/1', {}))).kind).toBe('uncertain');
    expect(calls).toHaveLength(1);
  });

  it('caller abort on write -> uncertain', async () => {
    const { http } = setup([{ throws: new DOMException('aborted', 'AbortError') }]);
    expect((await fail(http.post('/orders', {}))).kind).toBe('uncertain');
  });

  it('502 on POST and 500 on DELETE -> uncertain', async () => {
    const a = setup([{ status: 502 }]);
    expect((await fail(a.http.post('/orders', {}))).kind).toBe('uncertain');
    expect(a.calls).toHaveLength(1);
    const b = setup([{ status: 500 }]);
    expect((await fail(b.http.delete('/orders/1'))).kind).toBe('uncertain');
    expect(b.calls).toHaveLength(1);
  });

  it('400 on POST -> bad_request, 429 -> rate_limited, neither resent', async () => {
    const a = setup([{ status: 400, json: { message: 'bad' } }]);
    expect((await fail(a.http.post('/orders', {}))).kind).toBe('bad_request');
    expect(a.calls).toHaveLength(1);
    const b = setup([{ status: 429 }]);
    expect((await fail(b.http.post('/orders', {}))).kind).toBe('rate_limited');
    expect(b.calls).toHaveLength(1);
    expect(b.sleeps).toEqual([]);
  });
});

describe('401 handling', () => {
  it('GET refreshes token once', async () => {
    const { http, calls } = setup([{ status: 401 }, { json: { ok: 1 } }]);
    expect(await http.get('/x')).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(hdr(calls[1]!.init, 'Authorization')).toBe('Bearer TOKEN-TWO');
  });

  it('POST 401 then 401 -> auth, 2 requests', async () => {
    const { http, calls } = setup([{ status: 401 }, { status: 401 }]);
    expect((await fail(http.post('/orders', {}))).kind).toBe('auth');
    expect(calls).toHaveLength(2);
  });

  it('POST 401 then 200 resends once', async () => {
    const { http, calls } = setup([{ status: 401 }, { json: { id: 9 } }]);
    expect(await http.post('/orders', {})).toEqual({ id: 9 });
    expect(calls).toHaveLength(2);
    expect(hdr(calls[1]!.init, 'Authorization')).toBe('Bearer TOKEN-TWO');
  });
});

describe('invoice/payment write block', () => {
  it('rejects writes with config and no request', async () => {
    const { http, calls } = setup([{ json: {} }]);
    for (const p of [
      http.put('/invoices', {}),
      http.delete('/invoices'),
      http.post('/invoices/1', {}),
      http.put('/invoices/1', {}),
      http.delete('/invoices/1'),
      http.post('/payments', {}),
      http.put('/einvoices/info', {}),
      http.post('/Invoices', {}),
    ]) {
      expect((await fail(p)).kind).toBe('config');
    }
    expect(calls).toHaveLength(0);
    await http.get('/invoices');
    expect(calls).toHaveLength(1);
  });

  it.each(['/invoices?x=1', '/invoices#x', '/./invoices', '/orders/../invoices', '\\invoices', '//invoices', '/%69nvoices', 'invoices', '/orders/%2e%2e/invoices'])(
    'refuses path variant %s',
    async (p) => {
      const { http, calls } = setup([{ json: {} }]);
      for (const run of [() => http.post(p, {}), () => http.put(p, {}), () => http.delete(p)]) {
        expect((await fail(run())).kind).toBe('config');
      }
      expect(calls).toHaveLength(0);
    },
  );

  it('lets exactly POST /invoices through (create invoice)', async () => {
    const { http, calls } = setup([{ json: { id: 1 } }]);
    expect(await http.post('/invoices', {})).toEqual({ id: 1 });
    expect(calls).toHaveLength(1);
  });

  it('does not block lookalike paths', async () => {
    const { http, calls } = setup([{ json: {} }]);
    await http.post('/invoicesx', {});
    expect(calls).toHaveLength(1);
  });
});

describe('GET rate limit', () => {
  it('sleeps when the hourly budget is used', async () => {
    const { http, sleeps, calls } = setup([{ json: {} }], { getRateLimitPerHour: 2 });
    await http.get('/a');
    await http.get('/b');
    expect(sleeps).toEqual([]);
    await http.get('/c');
    expect(sleeps).toEqual([3_600_000]);
    expect(calls).toHaveLength(3);
  });

  it('writes are not counted', async () => {
    const { http, sleeps } = setup([{ json: {} }], { getRateLimitPerHour: 1 });
    await http.post('/orders', {});
    await http.post('/orders', {});
    await http.get('/a');
    expect(sleeps).toEqual([]);
  });

  it('old timestamps expire', async () => {
    let t = 0;
    const { http, sleeps } = setup([{ json: {} }], { getRateLimitPerHour: 1, now: () => t });
    await http.get('/a');
    t = 3_600_000;
    await http.get('/b');
    expect(sleeps).toEqual([]);
  });
});

describe('hardening', () => {
  it('does not leak a token prefix cut by truncation', async () => {
    const text = 'a'.repeat(490) + 'TOKEN-ONE' + 'b'.repeat(50);
    const { http } = setup([{ status: 502, text }], { maxRetries: 0 });
    const e = await fail(http.get('/x'));
    expect(String(e.raw)).not.toContain('TOKEN-O');
    expect(String(e.raw)).not.toContain('TOKEN');
  });

  it('wraps abort during sleep as network', async () => {
    const ac = new AbortController();
    const f = fakeFetch([{ status: 503 }]);
    const http = createHttp({
      tokens: fakeTokens(),
      retailer: 's',
      fetch: f.fetch,
      sleep: async (_ms, signal) => {
        ac.abort();
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      },
    });
    expect((await fail(http.get('/x', undefined, { signal: ac.signal }))).kind).toBe('network');
  });

  it('wraps abort during rate-limit wait as network', async () => {
    const f = fakeFetch([{ json: {} }]);
    const http = createHttp({
      tokens: fakeTokens(),
      retailer: 's',
      fetch: f.fetch,
      getRateLimitPerHour: 1,
      now: () => 0,
      sleep: async () => {
        throw new DOMException('aborted', 'AbortError');
      },
    });
    await http.get('/a');
    expect((await fail(http.get('/b'))).kind).toBe('network');
  });

  it('enforces the hourly limit under parallel GETs', async () => {
    let t = 0;
    const sentAt: number[] = [];
    const sleeps: number[] = [];
    const f = fakeFetch([{ json: {} }]);
    const http = createHttp({
      tokens: fakeTokens(),
      retailer: 's',
      getRateLimitPerHour: 2,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      fetch: (async (...a: Parameters<typeof fetch>) => {
        sentAt.push(t);
        return f.fetch(...a);
      }) as typeof fetch,
    });
    await Promise.all([http.get('/a'), http.get('/b'), http.get('/c'), http.get('/d')]);
    expect(sentAt).toHaveLength(4);
    // only the 3rd request waits; the 4th is admitted in the fresh window, never more than 2 per window
    expect(sleeps).toEqual([3_600_000]);
    expect(t).toBe(3_600_000);
  });
});

describe('no secret leaks', () => {
  const leak = 'TOKEN-ONE and TOKEN-TWO and CS-long-secret';
  const cases: [string, (h: ReturnType<typeof setup>['http']) => Promise<unknown>, FakeResponse[]][] = [
    ['get 400 json', (h) => h.get('/x'), [{ status: 400, json: { message: leak, extra: { d: leak } } }]],
    ['get 502 text', (h) => h.get('/x'), [{ status: 502, text: leak }]],
    ['post 502', (h) => h.post('/orders', {}), [{ status: 502, text: leak }]],
    ['post network', (h) => h.post('/orders', {}), [{ throws: new TypeError(leak) }]],
    ['get network', (h) => h.get('/x'), [{ throws: new TypeError(leak) }]],
    ['post 401x2', (h) => h.post('/orders', {}), [{ status: 401, json: { message: leak } }]],
    ['get timeout', (h) => h.get('/x'), [{ throws: new DOMException(leak, 'TimeoutError') }]],
    ['post timeout', (h) => h.post('/orders', {}), [{ throws: new DOMException(leak, 'TimeoutError') }]],
    ['get 429', (h) => h.get('/x'), [{ status: 429, json: { message: leak } }]],
    ['post 429', (h) => h.post('/orders', {}), [{ status: 429, text: leak }]],
    ['get 401x2', (h) => h.get('/x'), [{ status: 401, text: leak }]],
    ['delete 500', (h) => h.delete('/orders/1'), [{ status: 500, json: { message: leak } }]],
    ['config', (h) => h.post('/invoices/' + leak.replace(/ /g, ''), {}), [{ json: {} }]],
    ['config path', (h) => h.put('/invoices', {}), [{ json: {} }]],
    ['payload', (h) => h.get('/x'), [{ status: 200, text: leak }]],
  ];
  it.each(cases)('%s', async (_n, run, responses) => {
    const { http } = setup(responses, { maxRetries: 0 });
    const e = await fail(run(http));
    const s = JSON.stringify({ m: e.message, ep: e.endpoint, raw: e.raw });
    for (const secret of ['TOKEN-ONE', 'TOKEN-TWO', 'CS-long-secret']) expect(s).not.toContain(secret);
  });
});
