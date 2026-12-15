export type KiotVietErrorKind =
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'uncertain'
  | 'conflict'
  | 'validation'
  | 'unsupported'
  | 'payload'
  | 'config'
  | 'unknown';

export class KiotVietError extends Error {
  readonly kind: KiotVietErrorKind;
  readonly httpStatus: number | null;
  readonly endpoint: string;
  readonly raw: unknown;
  readonly existing?: unknown;

  constructor(
    message: string,
    o: {
      kind: KiotVietErrorKind;
      httpStatus?: number | null;
      endpoint?: string;
      raw?: unknown;
      existing?: unknown;
    },
  ) {
    super(message);
    this.name = 'KiotVietError';
    this.kind = o.kind;
    this.httpStatus = o.httpStatus ?? null;
    this.endpoint = o.endpoint ?? '';
    this.raw = o.raw;
    if (o.existing !== undefined) this.existing = o.existing;
  }
}

export class KiotVietPayloadError extends KiotVietError {
  constructor(message: string, o: { httpStatus?: number | null; endpoint?: string; raw?: unknown } = {}) {
    super(message, { ...o, kind: 'payload' });
    this.name = 'KiotVietPayloadError';
  }
}

/** Classify by HTTP status only, never by message text. */
export function classifyHttpError(httpStatus: number): KiotVietErrorKind {
  if (httpStatus === 401) return 'auth';
  if (httpStatus === 403) return 'forbidden';
  if (httpStatus === 404) return 'not_found';
  // 420: KiotViet business / store-setting rejection (responseStatus.errorCode Kv*Exception).
  if (httpStatus === 400 || httpStatus === 420 || httpStatus === 422) return 'bad_request';
  if (httpStatus === 429) return 'rate_limited';
  if (httpStatus >= 500 && httpStatus <= 599) return 'server';
  return 'unknown';
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/** Best-effort human message from a KiotViet / OAuth error body. */
export function extractMessage(body: unknown): string | null {
  if (body === null || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const rs = b.responseStatus;
  const nested = rs !== null && typeof rs === 'object' ? str((rs as Record<string, unknown>).message) : null;
  return str(b.message) ?? str(b.Message) ?? nested ?? str(b.error_description) ?? str(b.error);
}

/** Replace every secret (length >= 4) with `***`. */
export function scrub(s: string, secrets: readonly string[]): string {
  let out = s;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join('***');
  }
  return out;
}

/** Recursively scrub every string in a parsed JSON value. */
export function scrubDeep(v: unknown, secrets: readonly string[]): unknown {
  if (typeof v === 'string') return scrub(v, secrets);
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, secrets));
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, secrets)]));
  }
  return v;
}
