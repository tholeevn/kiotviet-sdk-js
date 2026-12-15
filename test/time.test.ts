import { describe, expect, it } from 'vitest';
import { formatKvTime, parseKvTime } from '../src/time.js';

describe('parseKvTime', () => {
  it('treats suffix-less strings as UTC+7', () => {
    expect(parseKvTime('2026-12-15T08:00:00')?.toISOString()).toBe('2026-12-15T01:00:00.000Z');
  });
  it('truncates fractional seconds to milliseconds', () => {
    expect(parseKvTime('2026-12-15T08:00:00.1234567')?.toISOString()).toBe('2026-12-15T01:00:00.123Z');
  });
  it('honours Z and numeric offsets', () => {
    expect(parseKvTime('2026-12-15T01:00:00Z')?.toISOString()).toBe('2026-12-15T01:00:00.000Z');
    expect(parseKvTime('2026-12-15T08:00:00+07:00')?.toISOString()).toBe('2026-12-15T01:00:00.000Z');
  });
  it('returns null for junk', () => {
    expect(parseKvTime('')).toBeNull();
    expect(parseKvTime(null)).toBeNull();
    expect(parseKvTime(undefined)).toBeNull();
    expect(parseKvTime(5)).toBeNull();
    expect(parseKvTime('abc')).toBeNull();
    expect(parseKvTime('2026-13-45T00:00:00')).toBeNull();
  });
});

describe('formatKvTime', () => {
  it('formats in UTC+7', () => {
    expect(formatKvTime(new Date('2026-12-15T01:00:00Z'))).toBe('2026-12-15T08:00:00');
    expect(formatKvTime(new Date('2026-12-15T20:30:00Z'))).toBe('2026-12-16T03:30:00');
  });
});
