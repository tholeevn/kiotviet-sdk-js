import { describe, expect, it } from 'vitest';
import { fetchPage, iteratePages } from '../src/pages.js';
import type { Http } from '../src/http.js';
import { KiotVietPayloadError } from '../src/errors.js';

function fakeHttp(bodies: unknown[]) {
  const calls: { path: string; query: Record<string, unknown> | undefined }[] = [];
  let i = 0;
  const http = {
    async get(path: string, query?: Record<string, unknown>) {
      calls.push({ path, query: query ? { ...query } : undefined });
      return bodies[Math.min(i++, bodies.length - 1)];
    },
  } as unknown as Http;
  return { http, calls };
}

async function collect(it: AsyncIterable<unknown>) {
  const out: unknown[] = [];
  for await (const p of it) out.push(p);
  return out;
}

describe('fetchPage', () => {
  it.each(['removeId', 'removeIds', 'removedIds'])('normalises %s to removedIds', async (key) => {
    const { http } = fakeHttp([{ total: 1, pageSize: 100, data: [{ id: 1 }], [key]: [7, 8] }]);
    const p = await fetchPage(http, '/products', {});
    expect(p.removedIds).toEqual([7, 8]);
    expect(p.total).toBe(1);
    expect(p.pageSize).toBe(100);
    expect(p.data).toHaveLength(1);
  });

  it('defaults missing data and ids', async () => {
    const { http } = fakeHttp([{}]);
    expect(await fetchPage(http, '/x', {})).toEqual({ total: null, pageSize: null, data: [], removedIds: [] });
  });

  it('rejects a non-object body', async () => {
    for (const body of [404, 'x', null, [1]]) {
      const { http } = fakeHttp([body]);
      await expect(fetchPage(http, '/x', {})).rejects.toBeInstanceOf(KiotVietPayloadError);
    }
  });
});

describe('iteratePages', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));

  it('walks currentItem 0,100,200 for total 250', async () => {
    const { http, calls } = fakeHttp([
      { total: 250, pageSize: 100, data: rows(100) },
      { total: 250, pageSize: 100, data: rows(100) },
      { total: 250, pageSize: 100, data: rows(50) },
    ]);
    const pages = await collect(iteratePages(http, '/p', { a: 1 }));
    expect(pages).toHaveLength(3);
    expect(calls.map((c) => c.query?.currentItem)).toEqual([0, 100, 200]);
    expect(calls.every((c) => c.query?.pageSize === 100 && c.query?.a === 1)).toBe(true);
  });

  it('stops on a short page when total is missing', async () => {
    const { http, calls } = fakeHttp([{ data: rows(100) }, { data: rows(40) }, { data: rows(100) }]);
    expect(await collect(iteratePages(http, '/p', {}))).toHaveLength(2);
    expect(calls).toHaveLength(2);
  });

  it('stops on an empty page', async () => {
    const { http, calls } = fakeHttp([{ total: 500, data: [] }]);
    await collect(iteratePages(http, '/p', {}));
    expect(calls).toHaveLength(1);
  });

  it('honours a custom pageSize', async () => {
    const { http, calls } = fakeHttp([{ data: rows(10) }, { data: rows(3) }]);
    await collect(iteratePages(http, '/p', {}, { pageSize: 10 }));
    expect(calls.map((c) => [c.query?.currentItem, c.query?.pageSize])).toEqual([
      [0, 10],
      [10, 10],
    ]);
  });

  it('stops before the next request once the signal aborts', async () => {
    const ac = new AbortController();
    const { http, calls } = fakeHttp([{ total: 300, data: rows(100) }]);
    const seen: unknown[] = [];
    for await (const p of iteratePages(http, '/p', {}, { signal: ac.signal })) {
      seen.push(p);
      ac.abort();
    }
    expect(seen).toHaveLength(1);
    expect(calls).toHaveLength(1);
    const { http: h2, calls: c2 } = fakeHttp([{ data: rows(100) }]);
    expect(await collect(iteratePages(h2, '/p', {}, { signal: ac.signal }))).toHaveLength(0);
    expect(c2).toHaveLength(0);
  });
});
