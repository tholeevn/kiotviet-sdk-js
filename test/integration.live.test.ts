import { describe, expect, it } from 'vitest';
import { createKiotVietClient, createMemoryStore, syncRetailer } from '../src/index.js';

// Read-only against a real KiotViet shop. Skipped unless KIOTVIET_CLIENT_ID is set.
describe.skipIf(!process.env.KIOTVIET_CLIENT_ID)('live KiotViet (read-only)', () => {
  const client = () =>
    createKiotVietClient({
      clientId: process.env.KIOTVIET_CLIENT_ID!,
      clientSecret: process.env.KIOTVIET_CLIENT_SECRET!,
      retailer: process.env.KIOTVIET_RETAILER!,
    });

  it('reads settings and taxes', async () => {
    const c = client();
    const s = await c.getSettings();
    expect(typeof s.manageCustomerByBranch).toBe('boolean');
    expect(Array.isArray(await c.listTaxes())).toBe(true);
  });

  it('reads the first product page', async () => {
    for await (const page of client().iterateProducts({ pageSize: 20 })) {
      expect(Array.isArray(page.items)).toBe(true);
      expect(page.failures).toEqual([]);
      break;
    }
  });

  it('reads branches', async () => {
    let n = 0;
    for await (const page of client().iterateBranches()) n += page.items.length;
    expect(n).toBeGreaterThan(0);
  });

  it('syncs branches and saleChannels into a memory store without error', async () => {
    const report = await syncRetailer({
      client: client(),
      store: createMemoryStore(),
      resources: ['branches', 'saleChannels'],
    });
    for (const r of Object.values(report.resources)) expect(r.error).toBeUndefined();
  });
});
