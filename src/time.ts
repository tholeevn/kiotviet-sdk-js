const TZ_MS = 7 * 3_600_000;
const RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/;

/** Parse a KiotViet timestamp. No suffix means UTC+7. Returns null when unparseable. */
export function parseKvTime(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const m = RE.exec(v.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac, tz] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) {
    return null;
  }
  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
  let offset = TZ_MS;
  if (tz === 'Z') offset = 0;
  else if (tz) {
    const sign = tz.startsWith('-') ? -1 : 1;
    const digits = tz.slice(1).replace(':', '');
    offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
  }
  const t = Date.UTC(Number(y), month - 1, day, Number(h), Number(mi), Number(s), ms) - offset;
  return Number.isNaN(t) ? null : new Date(t);
}

/** Format as `YYYY-MM-DDTHH:mm:ss` in UTC+7. */
export function formatKvTime(d: Date): string {
  return new Date(d.getTime() + TZ_MS).toISOString().slice(0, 19);
}
