import { createHash } from 'node:crypto';
import { KiotVietPayloadError } from '../errors.js';
import { parseKvTime } from '../time.js';
import type { NormalizeContext } from '../types.js';

export function toPhoneE164(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('0084')) d = d.slice(2);
  if (/^840\d{9}$/.test(d)) d = `84${d.slice(3)}`;
  let n: string;
  if (/^0\d{9}$/.test(d)) n = `84${d.slice(1)}`;
  else if (/^84\d{9}$/.test(d)) n = d;
  else if (/^[1-9]\d{8}$/.test(d)) n = `84${d}`;
  else return null;
  return /^84[0-9]{9}$/.test(n) && n[2] !== '0' ? n : null;
}

/** '84912345678' -> '0912345678' (the only form KiotViet matches). */
export function toKvPhone(e164: string): string {
  return e164.startsWith('84') ? `0${e164.slice(2)}` : e164;
}

/** Finite number from a number or numeric string, else null. */
export function toNumber(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Whole dong. null/empty -> 0; fractional -> rounded plus a non_integer_money warning. Negatives are kept. */
export function toDong(v: unknown, ctx: NormalizeContext, field: string): number {
  const n = toNumber(v);
  if (n === null) return 0;
  const r = Math.round(n);
  if (r !== n) ctx.warn?.({ code: 'non_integer_money', detail: `${field}: ${String(v)}` });
  return r === 0 ? 0 : r;
}

export function str(v: unknown): string | null {
  if (typeof v === 'string') return v === '' ? null : v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

export function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

export function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Required positive-or-zero integer id; throws KiotVietPayloadError when absent. */
export function requireId(raw: Record<string, unknown> | null, what: string): number {
  const id = raw ? toNumber(raw.id) : null;
  if (id === null) throw new KiotVietPayloadError(`${what}: missing id`, { raw });
  return id;
}

export function time(raw: Record<string, unknown>, key: string): Date | null {
  return parseKvTime(raw[key]);
}

/** modifiedDate, falling back to createdDate (unmodified records carry only createdDate). */
export function modifiedAt(raw: Record<string, unknown>): Date | null {
  return parseKvTime(raw.modifiedDate) ?? parseKvTime(raw.createdDate);
}

function sortKeys(v: unknown, omit: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => sortKeys(x, omit));
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) {
      if (!omit.has(k)) out[k] = sortKeys(o[k], omit);
    }
    return out;
  }
  return v;
}

/** sha256 hex of key-sorted JSON, dropping omitKeys at every level. */
export function contentHash(raw: unknown, omitKeys: readonly string[] = []): string {
  return createHash('sha256').update(JSON.stringify(sortKeys(raw, new Set(omitKeys))) ?? 'null').digest('hex');
}

const REF_RE = /^\[HL:([^\]\s][^\]]{0,48}[^\]\s]|[^\]\s])\](?: (.*))?$/s;

/** Read back `[HL:<reference>] <note>` from an order description. Anything else is a plain note. */
export function parseReference(description: unknown): { reference: string | null; note: string | null } {
  if (typeof description !== 'string' || description === '') return { reference: null, note: null };
  const m = REF_RE.exec(description);
  if (!m) return { reference: null, note: description };
  const note = m[2];
  return { reference: m[1] ?? null, note: note === undefined || note === '' ? null : note };
}

export function formatDescription(reference: string, note?: string): string {
  return note ? `[HL:${reference}] ${note}` : `[HL:${reference}]`;
}
