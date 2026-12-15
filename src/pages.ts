import { KiotVietPayloadError } from './errors.js';
import type { Http, Query, RequestOptions } from './http.js';

export type RawPage = {
  total: number | null;
  pageSize: number | null;
  data: unknown[];
  removedIds: number[];
};

const DEFAULT_PAGE_SIZE = 100;

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function ids(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : [];
}

export async function fetchPage(http: Http, path: string, query: Query, o?: RequestOptions): Promise<RawPage> {
  const body = await http.get<unknown>(path, query, o);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new KiotVietPayloadError(`GET ${path} returned a non-object body`, { endpoint: path, raw: body });
  }
  const b = body as Record<string, unknown>;
  // The live API uses removedIds; the docs say removeId. Accept all three.
  const removedIds = [...ids(b.removedIds), ...ids(b.removeIds), ...ids(b.removeId)];
  return {
    total: num(b.total),
    pageSize: num(b.pageSize),
    data: Array.isArray(b.data) ? b.data : [],
    removedIds: [...new Set(removedIds)],
  };
}

export async function* iteratePages(
  http: Http,
  path: string,
  query: Query,
  o: { pageSize?: number; signal?: AbortSignal } = {},
): AsyncGenerator<RawPage, void, undefined> {
  const pageSize = o.pageSize ?? DEFAULT_PAGE_SIZE;
  let offset = 0;
  for (;;) {
    if (o.signal?.aborted) return;
    const page = await fetchPage(http, path, { ...query, pageSize, currentItem: offset }, { signal: o.signal });
    yield page;
    if (page.data.length === 0) return;
    offset += page.data.length;
    if (page.total !== null) {
      if (offset >= page.total) return;
    } else if (page.data.length < pageSize) {
      return;
    }
  }
}
