import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('../scripts/capture-fixtures.ts', import.meta.url), 'utf8');

describe('capture-fixtures.ts safety', () => {
  it('never asks KiotViet to make an invoice', () => {
    expect(script).not.toMatch(/makeInvoice\s*:\s*true/);
  });
  it('never writes to invoices, payments or einvoices', () => {
    expect(script).not.toMatch(/\.(post|put|delete)\(\s*['"`]\/(invoices|payments|einvoices)/i);
  });
  it('requires the retailer confirmation for writes', () => {
    expect(script).toContain('KIOTVIET_CONFIRM_RETAILER');
  });
});
