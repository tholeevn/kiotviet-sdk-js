import { KiotVietError, classifyHttpError, extractMessage, scrub } from './errors.js';

export type CachedToken = { accessToken: string; expiresAt: Date };

export interface TokenCache {
  get(): Promise<CachedToken | null>;
  set(t: CachedToken): Promise<void>;
}

export type TokenOptions = {
  clientId: string;
  clientSecret: string;
  tokenUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
  tokenCache?: TokenCache;
};

export interface TokenProvider {
  getToken(): Promise<string>;
  invalidate(token: string): void;
  secrets(): readonly string[];
}

const DEFAULT_TOKEN_URL = 'https://id.kiotviet.vn/connect/token';
const REFRESH_BEFORE_MS = 600_000;

function scrubDeep(v: unknown, secrets: readonly string[]): unknown {
  if (typeof v === 'string') return scrub(v, secrets);
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, secrets));
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, secrets)]));
  }
  return v;
}

export async function fetchAccessToken(o: TokenOptions): Promise<CachedToken> {
  const url = o.tokenUrl ?? DEFAULT_TOKEN_URL;
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const secrets = [o.clientSecret];
  const form = new URLSearchParams({
    scopes: 'PublicApi.Access',
    grant_type: 'client_credentials',
    client_id: o.clientId,
    client_secret: o.clientSecret,
  });

  let res: Response;
  let text: string;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
    });
    text = await res.text();
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    throw new KiotVietError(`token request failed: ${scrub(m, secrets)}`, { kind: 'network', endpoint: url });
  }

  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const raw = scrubDeep(body ?? text, secrets);

  if (!res.ok) {
    const detail = extractMessage(body) ?? `HTTP ${res.status}`;
    const kind = res.status === 400 || res.status === 401 ? 'auth' : classifyHttpError(res.status);
    throw new KiotVietError(`token request rejected: ${scrub(detail, secrets)}`, {
      kind,
      httpStatus: res.status,
      endpoint: url,
      raw,
    });
  }

  const b = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const accessToken = b.access_token;
  const expiresIn = b.expires_in;
  if (typeof accessToken !== 'string' || accessToken === '' || typeof expiresIn !== 'number') {
    throw new KiotVietError('token response missing access_token or expires_in', {
      kind: 'auth',
      httpStatus: res.status,
      endpoint: url,
      raw: scrubDeep(body === null ? text : { ...b, access_token: undefined }, secrets),
    });
  }
  return { accessToken, expiresAt: new Date(now() + expiresIn * 1000) };
}

export function createTokenProvider(o: TokenOptions): TokenProvider {
  const now = o.now ?? Date.now;
  const issued = new Set<string>();
  const invalidated = new Set<string>();
  let current: CachedToken | null = null;
  let inflight: Promise<string> | null = null;

  const fresh = (t: CachedToken | null): t is CachedToken =>
    t !== null && t.expiresAt.getTime() - now() >= REFRESH_BEFORE_MS && !invalidated.has(t.accessToken);

  async function refresh(): Promise<string> {
    if (o.tokenCache) {
      const c = await o.tokenCache.get();
      if (fresh(c)) {
        current = c;
        issued.add(c.accessToken);
        return c.accessToken;
      }
    }
    const t = await fetchAccessToken(o);
    current = t;
    issued.add(t.accessToken);
    if (o.tokenCache) await o.tokenCache.set(t);
    return t.accessToken;
  }

  return {
    async getToken() {
      if (fresh(current)) return current.accessToken;
      inflight ??= refresh().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    invalidate(token) {
      if (current?.accessToken === token) {
        invalidated.add(token);
        current = null;
      }
    },
    secrets() {
      return [o.clientSecret, ...issued];
    },
  };
}
