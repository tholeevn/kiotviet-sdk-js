import { describe, expect, it, vi } from 'vitest';
import {
  contentHash,
  formatDescription,
  parseReference,
  toDong,
  toKvPhone,
  toPhoneE164,
} from '../src/normalize/common.js';

describe('phones', () => {
  it('normalizes to E.164 digits', () => {
    for (const p of ['+84 912-345-678', '0912 345 678', '84912345678']) expect(toPhoneE164(p)).toBe('84912345678');
    expect(toPhoneE164('02438123456')).toBeNull();
    expect(toPhoneE164('')).toBeNull();
    expect(toPhoneE164(null)).toBeNull();
  });
  it('toKvPhone', () => expect(toKvPhone('84912345678')).toBe('0912345678'));
});

describe('toDong', () => {
  it('integers pass silently, nulls are 0, negatives kept', () => {
    const warn = vi.fn();
    expect(toDong(12000.0, { retailer: 'r', warn }, 'x')).toBe(12000);
    expect(toDong(null, { retailer: 'r', warn }, 'x')).toBe(0);
    expect(toDong('', { retailer: 'r', warn }, 'x')).toBe(0);
    expect(toDong(-2000, { retailer: 'r', warn }, 'x')).toBe(-2000);
    expect(warn).not.toHaveBeenCalled();
  });
  it('fractions round and warn', () => {
    const warn = vi.fn();
    expect(toDong(12000.4, { retailer: 'r', warn }, 'total')).toBe(12000);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'non_integer_money' }));
  });
});

describe('contentHash', () => {
  it('is key-order independent and omits keys at every level', () => {
    expect(contentHash({ b: 1, a: { inventories: [1], x: 2 } }, ['inventories'])).toBe(contentHash({ a: { x: 2 }, b: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
  });
});

describe('parseReference', () => {
  it('reads reference and note', () => {
    expect(parseReference('[HL:HL-1] Giao sáng')).toEqual({ reference: 'HL-1', note: 'Giao sáng' });
    expect(parseReference('[HL:HL-1]')).toEqual({ reference: 'HL-1', note: null });
    expect(parseReference('[HL:a b] x')).toEqual({ reference: 'a b', note: 'x' });
    expect(parseReference('[HL:HL-1] a\nb')).toEqual({ reference: 'HL-1', note: 'a\nb' });
  });
  it('treats everything else as a plain note', () => {
    expect(parseReference('Giao giờ hành chính')).toEqual({ reference: null, note: 'Giao giờ hành chính' });
    for (const d of ['[HL:]', '[HL:abc', ' [HL:abc]', '[HL: abc]', '[HL:abc ]']) {
      expect(parseReference(d).reference).toBeNull();
    }
    expect(parseReference('[HL:' + 'a'.repeat(51) + ']').reference).toBeNull();
    expect(parseReference('[HL:' + 'a'.repeat(50) + ']').reference).toBe('a'.repeat(50));
    expect(parseReference(null)).toEqual({ reference: null, note: null });
    expect(parseReference('')).toEqual({ reference: null, note: null });
  });
  it('formatDescription round-trips', () => {
    expect(formatDescription('HL-1')).toBe('[HL:HL-1]');
    expect(formatDescription('HL-1', 'x')).toBe('[HL:HL-1] x');
    expect(parseReference(formatDescription('HL-1', 'x'))).toEqual({ reference: 'HL-1', note: 'x' });
  });
});
