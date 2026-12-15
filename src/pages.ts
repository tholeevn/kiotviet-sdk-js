import { KiotVietError, KiotVietPayloadError } from './errors.js';
import type { Http, Query, RequestOptions } from './http.js';

export type RawPage = {
  total: number | null;
  pageSize: number | null;
  data: unknown[];
  removedIds: number[];
};

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
const MAX_PAGES = 10_000;

function clampPageSize(n: number | undefined): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(n)));
}

function idKey(data: unknown[]): string | null {
  const ids = data.map((d) => (d !== null && typeof d === 'object' ? (d as { id?: unknown }).id : undefined));
  return ids.length > 0 && ids.every((x) => typeof x === 'number') ? ids.join(',') : null;
}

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
  const pageSize = clampPageSize(o.pageSize);
  let offset = 0;
  let prevKey: string | null = null;
  for (let n = 0; ; n++) {
    if (o.signal?.aborted) {
      throw new KiotVietError(`GET ${path} aborted before the next page`, { kind: 'network', endpoint: path });
    }
    if (n >= MAX_PAGES) {
      throw new KiotVietPayloadError(`GET ${path}: pagination exceeded ${MAX_PAGES} pages`, { endpoint: path });
    }
    const page = await fetchPage(http, path, { ...query, pageSize, currentItem: offset }, { signal: o.signal });
    const key = idKey(page.data);
    if (key !== null && key === prevKey) {
      throw new KiotVietPayloadError(`GET ${path}: pagination made no progress`, { endpoint: path });
    }
    prevKey = key;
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
