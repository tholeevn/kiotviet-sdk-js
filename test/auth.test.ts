import { describe, expect, it } from 'vitest';
import { createTokenProvider, fetchAccessToken, type CachedToken } from '../src/auth.js';
import { KiotVietError } from '../src/errors.js';
import { fakeFetch } from './helpers/fake-fetch.js';

const tok = (n: number) => ({ json: { access_token: `T${n}`, expires_in: 86400, token_type: 'Bearer' } });
const base = { clientId: 'CID', clientSecret: 'CS' };

describe('fetchAccessToken', () => {
  it('gửi form đúng', async () => {
    const f = fakeFetch([tok(1)]);
    const t = await fetchAccessToken({ ...base, fetch: f.fetch, now: () => 0 });
    expect(f.calls).toHaveLength(1);
    const c = f.calls[0]!;
    expect(c.url).toBe('https://id.kiotviet.vn/connect/token');
    expect(c.init.method).toBe('POST');
    expect((c.init.headers as Record<string, string>)['content-type']).toBe('application/x-www-form-urlencoded');
    const p = new URLSearchParams(c.body as string);
    expect(p.get('scopes')).toBe('PublicApi.Access');
    expect(p.get('grant_type')).toBe('client_credentials');
    expect(p.get('client_id')).toBe('CID');
    expect(p.get('client_secret')).toBe('CS');
    expect(t).toEqual({ accessToken: 'T1', expiresAt: new Date(86_400_000) });
  });

  it('lỗi token', async () => {
    const f = fakeFetch([{ status: 400, json: { error: 'invalid_client', echoed: 'CS-long-secret' } }]);
    const e = await fetchAccessToken({ ...base, clientSecret: 'CS-long-secret', fetch: f.fetch }).catch((x) => x);
    expect(e).toBeInstanceOf(KiotVietError);
    expect(e.kind).toBe('auth');
    expect(e.message).toContain('invalid_client');
    expect(JSON.stringify({ m: e.message, ep: e.endpoint, raw: e.raw })).not.toContain('CS-long');
  });

  it('body thiếu access_token', async () => {
    const f = fakeFetch([{ json: { token_type: 'Bearer' } }]);
    const e = await fetchAccessToken({ ...base, fetch: f.fetch }).catch((x) => x);
    expect(e.kind).toBe('auth');
  });

  it('lỗi đọc body -> network', async () => {
    const fetchStub = (async () => ({
      ok: true,
      status: 200,
      text: () => Promise.reject(new DOMException('timed out CS-long-secret', 'TimeoutError')),
    })) as unknown as typeof fetch;
    const e = await fetchAccessToken({ ...base, clientSecret: 'CS-long-secret', fetch: fetchStub }).catch((x) => x);
    expect(e).toBeInstanceOf(KiotVietError);
    expect(e.kind).toBe('network');
    expect(JSON.stringify({ m: e.message, ep: e.endpoint, raw: e.raw })).not.toContain('CS-long');
  });

  it('lỗi mạng -> network', async () => {
    const f = fakeFetch([{ throws: new Error('boom CS-long-secret') }]);
    const e = await fetchAccessToken({ ...base, clientSecret: 'CS-long-secret', fetch: f.fetch }).catch((x) => x);
    expect(e.kind).toBe('network');
    expect(e.message).not.toContain('CS-long');
  });
});

describe('createTokenProvider', () => {
  it('single-flight', async () => {
    const f = fakeFetch([tok(1)]);
    const p = createTokenProvider({ ...base, fetch: f.fetch, now: () => 0 });
    const r = await Promise.all([1, 2, 3, 4, 5].map(() => p.getToken()));
    expect(f.calls).toHaveLength(1);
    expect(r).toEqual(['T1', 'T1', 'T1', 'T1', 'T1']);
  });

  it('làm mới trước hạn', async () => {
    const f = fakeFetch([tok(1), tok(2)]);
    let now = 0;
    const p = createTokenProvider({ ...base, fetch: f.fetch, now: () => now });
    expect(await p.getToken()).toBe('T1');
    now = 86_400_000 - 600_001;
    expect(await p.getToken()).toBe('T1');
    expect(f.calls).toHaveLength(1);
    now = 86_400_000 - 599_999;
    expect(await p.getToken()).toBe('T2');
    expect(f.calls).toHaveLength(2);
  });

  it('làm mới đồng thời chỉ một request', async () => {
    const f = fakeFetch([tok(1), tok(2)]);
    let now = 0;
    const p = createTokenProvider({ ...base, fetch: f.fetch, now: () => now });
    await p.getToken();
    now = 86_400_000;
    const r = await Promise.all([1, 2, 3].map(() => p.getToken()));
    expect(r).toEqual(['T2', 'T2', 'T2']);
    expect(f.calls).toHaveLength(2);
  });

  it('invalidate', async () => {
    const f = fakeFetch([tok(1), tok(2), tok(3)]);
    const p = createTokenProvider({ ...base, fetch: f.fetch, now: () => 0 });
    expect(await p.getToken()).toBe('T1');
    p.invalidate('T1');
    expect(await p.getToken()).toBe('T2');
    expect(f.calls).toHaveLength(2);
    p.invalidate('OLD');
    expect(await p.getToken()).toBe('T2');
    expect(f.calls).toHaveLength(2);
  });

  it('secrets gồm clientSecret và mọi token đã cấp', async () => {
    const f = fakeFetch([tok(1), tok(2)]);
    const p = createTokenProvider({ ...base, fetch: f.fetch, now: () => 0 });
    await p.getToken();
    p.invalidate('T1');
    await p.getToken();
    expect(p.secrets()).toEqual(expect.arrayContaining(['CS', 'T1', 'T2']));
  });

  it('tokenCache', async () => {
    const cached: CachedToken = { accessToken: 'C1', expiresAt: new Date(86_400_000) };
    const f = fakeFetch([tok(1)]);
    const sets: CachedToken[] = [];
    const p = createTokenProvider({
      ...base,
      fetch: f.fetch,
      now: () => 0,
      tokenCache: { get: async () => cached, set: async (t) => void sets.push(t) },
    });
    expect(await p.getToken()).toBe('C1');
    expect(f.calls).toHaveLength(0);
    expect(p.secrets()).toContain('C1');

    const f2 = fakeFetch([tok(1)]);
    const sets2: CachedToken[] = [];
    const p2 = createTokenProvider({
      ...base,
      fetch: f2.fetch,
      now: () => 0,
      tokenCache: { get: async () => null, set: async (t) => void sets2.push(t) },
    });
    expect(await p2.getToken()).toBe('T1');
    expect(sets2).toEqual([{ accessToken: 'T1', expiresAt: new Date(86_400_000) }]);
  });
});
