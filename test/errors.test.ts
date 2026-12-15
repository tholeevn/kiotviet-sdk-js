import { describe, expect, it } from 'vitest';
import { KiotVietError, KiotVietPayloadError, classifyHttpError, extractMessage, scrub } from '../src/errors.js';

describe('classifyHttpError', () => {
  it.each([
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [400, 'bad_request'],
    [420, 'bad_request'],
    [422, 'bad_request'],
    [429, 'rate_limited'],
    [503, 'server'],
    [418, 'unknown'],
  ])('%i -> %s', (status, kind) => {
    expect(classifyHttpError(status)).toBe(kind);
  });
});

describe('extractMessage', () => {
  it('reads known fields', () => {
    expect(extractMessage({ responseStatus: { message: 'x' } })).toBe('x');
    expect(extractMessage({ Message: 'y' })).toBe('y');
    expect(extractMessage({ error_description: 'd' })).toBe('d');
    expect(extractMessage({ error: 'e' })).toBe('e');
  });
  it('reads responseStatus.message of a captured 420 body', () => {
    const body = { responseStatus: { errorCode: 'KvValidateBranchException', message: 'Chi nhánh không tồn tại', errors: [] } };
    expect(extractMessage(body)).toBe('Chi nhánh không tồn tại');
  });
  it('returns null otherwise', () => {
    expect(extractMessage('<html>')).toBeNull();
  });
});

describe('scrub', () => {
  it('replaces secrets', () => {
    expect(scrub('a SECRET b', ['SECRET'])).toBe('a *** b');
  });
  it('ignores secrets shorter than 4 chars', () => {
    expect(scrub('a abc b', ['abc'])).toBe('a abc b');
  });
});

describe('error classes', () => {
  it('KiotVietError defaults', () => {
    const e = new KiotVietError('m', { kind: 'auth' });
    expect(e.httpStatus).toBeNull();
    expect(e.endpoint).toBe('');
  });
  it('KiotVietPayloadError is always payload', () => {
    const e = new KiotVietPayloadError('m');
    expect(e.kind).toBe('payload');
    expect(e).toBeInstanceOf(KiotVietError);
  });
});
