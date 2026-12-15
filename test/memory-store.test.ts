import { createMemoryStore } from '../src/store/memory.js';
import { storeContract } from './store-contract.js';
import type { Resource, ResourceRecord } from '../src/types.js';

storeContract('memory store', async () => {
  const store = createMemoryStore();
  return { store, rows: async (resource: Resource, retailer: string) => store.rows(resource as keyof ResourceRecord, retailer) };
});
