import type { TokenProvider } from './auth.js';
import { KiotVietError, classifyHttpError, extractMessage, scrub, scrubDeep, type KiotVietErrorKind } from './errors.js';
import { formatKvTime } from './time.js';

export type Query = Record<
  string,
  string | number | boolean | Date | ReadonlyArray<string | number> | undefined
>;
export type RequestOptions = { timeoutMs?: number; signal?: AbortSignal };

export interface Http {
  get<T = unknown>(path: string, query?: Query, o?: RequestOptions): Promise<T>;
  post<T = unknown>(path: string, body: unknown, o?: RequestOptions): Promise<T>;
  put<T = unknown>(path: string, body: unknown, o?: RequestOptions): Promise<T>;
  delete<T = unknown>(path: string, query?: Query, o?: RequestOptions): Promise<T>;
}

export type HttpOptions = {
  tokens: TokenProvider;
  retailer: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  getRateLimitPerHour?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
};

const DEFAULT_BASE_URL = 'https://public.kiotapi.com';
const WINDOW_MS = 3_600_000;
const MAX_RETRY_AFTER_MS = 60_000;
const BLOCKED_WRITE = /^\/+(invoices|payments|einvoices)(\/|$)/i;
/** The one invoice write this client makes: create (POST /invoices, exact path). Update / delete stay blocked. */
const ALLOWED_INVOICE_WRITE = (method: string, path: string) => method === 'POST' && path === '/invoices';

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildQuery(q: Query | undefined): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const x of v) p.append(k, String(x));
    else if (v instanceof Date) p.append(k, formatKvTime(v));
    else p.append(k, String(v));
  }
  const s = p.toString();
  return s === '' ? '' : `?${s}`;
}

function retryAfterMs(h: string | null): number | null {
  if (h === null) return null;
  const n = Number(h);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(n * 1000, MAX_RETRY_AFTER_MS);
}

/** Error bodies can echo customer data: keep only the KiotViet error envelope (and short primitives). */
function capJson(parsed: unknown): unknown {
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rs = (parsed as Record<string, unknown>).responseStatus;
    return rs === undefined ? {} : { responseStatus: rs };
  }
  if (Array.isArray(parsed)) return null;
  if (typeof parsed === 'string') return parsed.slice(0, 500);
  return parsed;
}

export function createHttp(o: HttpOptions): Http {
  const baseUrl = (o.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const defaultTimeout = o.timeoutMs ?? 30_000;
  const maxRetries = o.maxRetries ?? 4;
  const perHour = o.getRateLimitPerHour ?? 3000;
  if (typeof perHour !== 'number' || !Number.isInteger(perHour) || perHour < 1) {
    throw new KiotVietError('getRateLimit.perHour must be an integer >= 1', { kind: 'config' });
  }
  const doFetch = o.fetch ?? fetch;
  const sleep = o.sleep ?? defaultSleep;
  const random = o.random ?? Math.random;
  const now = o.now ?? Date.now;
  let getTimes: number[] = [];

  function err(
    kind: KiotVietErrorKind,
    message: string,
    path: string,
    httpStatus: number | null = null,
    raw?: unknown,
  ): KiotVietError {
    const secrets = o.tokens.secrets();
    return new KiotVietError(scrub(message, secrets), {
      kind,
      httpStatus,
      endpoint: scrub(path, secrets),
      raw: scrubDeep(raw, secrets),
    });
  }

  async function sleepSafe(ms: number, path: string, signal?: AbortSignal): Promise<void> {
    try {
      await sleep(ms, signal);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      throw err('network', `GET ${path} aborted while waiting: ${m}`, path);
    }
  }

  // Admissions are serialised so concurrent GETs cannot all claim the same free slots.
  let gate: Promise<void> = Promise.resolve();
  function takeGetSlot(path: string, signal?: AbortSignal): Promise<void> {
    const run = gate.then(async () => {
      getTimes = getTimes.filter((x) => x > now() - WINDOW_MS);
      if (getTimes.length >= perHour) {
        const t = now();
        const oldest = getTimes[0] ?? t;
        await sleepSafe(Math.max(0, oldest + WINDOW_MS - t), path, signal);
        getTimes = getTimes.filter((x) => x > now() - WINDOW_MS);
        // The waited-for slot has expired by definition (also under a frozen test clock).
        if (getTimes.length >= perHour) getTimes.shift();
      }
      getTimes.push(now());
    });
    gate = run.catch(() => undefined);
    return run;
  }

  async function request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    query: Query | undefined,
    body: unknown,
    ro: RequestOptions = {},
  ): Promise<unknown> {
    const isGet = method === 'GET';
    if (!isGet) {
      const odd =
        !/^\/(?!\/)/.test(path) || /[?#\\%]/.test(path) || path.split('/').some((seg) => seg === '.' || seg === '..');
      if (odd) throw err('config', `unsafe write path ${path} refused by this client`, path);
    }
    const url = `${baseUrl}${path}${buildQuery(query)}`;
    if (!isGet) {
      let norm = new URL(url).pathname;
      try {
        norm = decodeURIComponent(norm);
      } catch {
        /* keep undecoded */
      }
      const allowed = ALLOWED_INVOICE_WRITE(method, path) && norm === '/invoices';
      if (!allowed && (BLOCKED_WRITE.test(norm.replace(/\/+/g, '/')) || BLOCKED_WRITE.test(path))) {
        throw err('config', `writes to ${path} are blocked by this client`, path);
      }
    }
    const hasBody = body !== undefined;
    let attempt = 0;
    let refreshed = false;

    const retryDelay = (retryAfter: string | null): number =>
      (isGet ? retryAfterMs(retryAfter) : null) ?? 1000 * 2 ** attempt + Math.floor(random() * 250);

    for (;;) {
      if (isGet) await takeGetSlot(path, ro.signal);
      const token = await o.tokens.getToken();
      const timeout = AbortSignal.timeout(ro.timeoutMs ?? defaultTimeout);
      const signal = ro.signal ? AbortSignal.any([timeout, ro.signal]) : timeout;
      const headers: Record<string, string> = { Retailer: o.retailer, Authorization: `Bearer ${token}` };
      if (hasBody) headers['Content-Type'] = 'application/json';

      let res: Response;
      let text: string;
      try {
        res = await doFetch(url, {
          method,
          headers,
          body: hasBody ? JSON.stringify(body) : undefined,
          signal,
        });
        text = await res.text();
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        if (!isGet) throw err('uncertain', `${method} ${path} outcome unknown: ${m}`, path);
        if (ro.signal?.aborted || attempt >= maxRetries) throw err('network', `${method} ${path} failed: ${m}`, path);
        await sleepSafe(retryDelay(null), path, ro.signal);
        attempt++;
        continue;
      }

      let parsed: unknown = null;
      let isJson = true;
      if (text.trim() !== '') {
        try {
          parsed = JSON.parse(text);
        } catch {
          isJson = false;
        }
      }
      const raw = isJson ? (res.ok ? parsed : capJson(parsed)) : scrub(text, o.tokens.secrets()).slice(0, 500);
      const detail = extractMessage(parsed) ?? `HTTP ${res.status}`;

      if (res.ok) {
        if (!isJson) {
          // A write answered 2xx with a body we cannot read may well have been applied: never report it as a plain
          // payload error, or a caller may resend it.
          if (!isGet) throw err('uncertain', `${method} ${path} returned a non-JSON body; the write may have been applied`, path, res.status, raw);
          throw err('payload', `${method} ${path} returned a non-JSON body`, path, res.status, raw);
        }
        return parsed;
      }

      if (res.status === 401) {
        if (refreshed) throw err('auth', detail, path, 401, raw);
        refreshed = true;
        o.tokens.invalidate(token);
        continue;
      }

      const retryable = res.status === 429 || res.status >= 500;
      if (isGet && retryable && attempt < maxRetries) {
        await sleepSafe(retryDelay(res.headers.get('retry-after')), path, ro.signal);
        attempt++;
        continue;
      }
      if (!isGet && res.status >= 500) {
        throw err('uncertain', detail, path, res.status, raw);
      }
      throw err(classifyHttpError(res.status), detail, path, res.status, raw);
    }
  }

  return {
    get: (path, query, ro) => request('GET', path, query, undefined, ro) as never,
    post: (path, body, ro) => request('POST', path, undefined, body ?? null, ro) as never,
    put: (path, body, ro) => request('PUT', path, undefined, body ?? null, ro) as never,
    delete: (path, query, ro) => request('DELETE', path, query, undefined, ro) as never,
  };
}
