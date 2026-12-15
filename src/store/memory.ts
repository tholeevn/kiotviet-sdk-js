import { contentHash } from '../normalize/common.js';
import type { KiotVietStore, Resource, ResourceRecord, SyncState, UpsertResult } from '../types.js';

type Entry = { rec: ResourceRecord[Resource]; hash: string; removed: boolean; removedAt: Date | null };

const OMIT: Record<Resource, string[]> = {
  products: ['inventories', 'modifiedDate'],
  branches: ['modifiedDate'],
  users: ['modifiedDate'],
  saleChannels: ['modifiedDate'],
  bankAccounts: ['modifiedDate'],
};

function modifiedOf(rec: unknown): Date | null {
  const m = (rec as { modifiedAt?: Date | null }).modifiedAt;
  return m instanceof Date && !Number.isNaN(m.getTime()) ? m : null;
}

function invKey(rec: unknown): string {
  const inv = (rec as { inventories?: { branchId: number; onHand: number; reserved: number; cost: number | null }[] }).inventories ?? [];
  return JSON.stringify(
    [...inv].sort((a, b) => a.branchId - b.branchId).map((i) => [i.branchId, i.onHand, i.reserved, i.cost]),
  );
}

function present(e: Entry): ResourceRecord[Resource] {
  const out = structuredClone(e.rec);
  if ('isRemoved' in out) (out as { isRemoved: boolean }).isRemoved = e.removed;
  return out;
}

export function createMemoryStore(): KiotVietStore & {
  rows<R extends Resource>(resource: R, retailer: string): ResourceRecord[R][];
} {
  const data = new Map<string, Map<number, Entry>>();
  const states = new Map<string, SyncState>();
  const locks = new Set<string>();
  const key = (retailer: string, resource: Resource): string => JSON.stringify([retailer, resource]);
  const table = (retailer: string, resource: Resource): Map<number, Entry> => {
    const k = key(retailer, resource);
    let t = data.get(k);
    if (!t) data.set(k, (t = new Map()));
    return t;
  };

  return {
    async upsert(resource, rows) {
      const res: UpsertResult = { inserted: 0, updated: 0, skippedStale: 0 };
      for (const row of rows) {
        const t = table(row.retailer, resource);
        const hash = contentHash(row.raw, OMIT[resource]);
        const cur = t.get(row.id);
        let write = true;
        if (!cur) res.inserted++;
        else if (cur.removed) res.updated++;
        else {
          const a = modifiedOf(row);
          const b = modifiedOf(cur.rec);
          write =
            a && b
              ? a.getTime() >= b.getTime()
              : hash !== cur.hash || (resource === 'products' && invKey(row) !== invKey(cur.rec));
          if (write) res.updated++;
          else res.skippedStale++;
        }
        if (write) {
          const rec = structuredClone(row) as ResourceRecord[Resource];
          t.set(row.id, { rec, hash, removed: false, removedAt: null });
          if ('isRemoved' in rec) (rec as { isRemoved: boolean }).isRemoved = false;
        }
      }
      return res;
    },
    async markRemoved(resource, retailer, ids, at) {
      const t = table(retailer, resource);
      let n = 0;
      for (const id of new Set(ids)) {
        const e = t.get(id);
        if (e && !e.removed) {
          e.removed = true;
          e.removedAt = new Date(at.getTime());
          n++;
        }
      }
      return n;
    },
    async markMissingRemoved(resource, retailer, seenIds, at) {
      const seen = new Set(seenIds);
      let n = 0;
      for (const [id, e] of table(retailer, resource)) {
        if (!e.removed && !seen.has(id)) {
          e.removed = true;
          e.removedAt = new Date(at.getTime());
          n++;
        }
      }
      return n;
    },
    async getSyncState(retailer, resource) {
      const s = states.get(key(retailer, resource));
      return s ? structuredClone(s) : null;
    },
    async setSyncState(state) {
      states.set(key(state.retailer, state.resource), structuredClone(state));
    },
    async withLock(retailer, resource, fn) {
      const k = key(retailer, resource);
      if (locks.has(k)) return null;
      locks.add(k);
      try {
        return await fn();
      } finally {
        locks.delete(k);
      }
    },
    rows<R extends Resource>(resource: R, retailer: string): ResourceRecord[R][] {
      return [...table(retailer, resource).values()].map((e) => present(e) as ResourceRecord[R]);
    },
  };
}
