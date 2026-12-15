import type { IterateQuery, KiotVietClient, Page } from './client.js';
import { KiotVietError, scrub } from './errors.js';
import type { KiotVietStore, Resource, ResourceRecord, SyncState } from './types.js';

export type ResourceReport = {
  mode: 'backfill' | 'incremental' | 'full';
  fetched: number;
  inserted: number;
  updated: number;
  skippedStale: number;
  removed: number;
  failed: number;
  failures: { id: number | null; reason: string }[];
  from: Date | null;
  to: Date;
  durationMs: number;
  incomplete: boolean;
  skippedLocked?: boolean;
  error?: string;
};

export type SyncReport = {
  retailer: string;
  startedAt: Date;
  resources: Partial<Record<Resource, ResourceReport>>;
};

export type SyncRetailerOptions = {
  client: KiotVietClient;
  store: KiotVietStore;
  resources?: Resource[];
  overlapMs?: number;
  fullScanEvery?: number;
  now?: () => Date;
  signal?: AbortSignal;
};

const ALL: Resource[] = ['products', 'branches', 'users', 'saleChannels', 'bankAccounts'];
const DEFAULT_OVERLAP_MS = 600_000;
const DEFAULT_FULL_SCAN_EVERY = 96;

function iterator(client: KiotVietClient, r: Resource): (q: IterateQuery) => AsyncIterable<Page<ResourceRecord[Resource]>> {
  switch (r) {
    case 'products':
      return (q) => client.iterateProducts(q);
    case 'branches':
      return (q) => client.iterateBranches(q);
    case 'users':
      return (q) => client.iterateUsers(q);
    case 'saleChannels':
      return (q) => client.iterateSaleChannels(q);
    case 'bankAccounts':
      return (q) => client.iterateBankAccounts(q);
  }
}

function errText(e: unknown, secrets: string[]): string {
  const m = e instanceof Error ? e.message : String(e);
  return scrub(m, secrets);
}

/**
 * Syncs catalog resources into the store. Rows that fail to normalize or upsert in incremental mode are retried
 * only when they change again or at the next full scan. Removal inference after a full scan is skipped (and the
 * report is `incomplete`) whenever the number of unique ids seen is below the first page's `total` (or pages disagree on `total`), e.g. when
 * the catalog changes mid-scan; the run still counts as a success for scheduling.
 */
export async function syncRetailer(o: SyncRetailerOptions): Promise<SyncReport> {
  const overlapMs = o.overlapMs ?? DEFAULT_OVERLAP_MS;
  const fullScanEvery = o.fullScanEvery ?? DEFAULT_FULL_SCAN_EVERY;
  const resources = o.resources ?? ALL;
  if (!Number.isFinite(overlapMs) || overlapMs < 0) {
    throw new KiotVietError('overlapMs must be >= 0', { kind: 'validation' });
  }
  if (!Number.isInteger(fullScanEvery) || fullScanEvery < 1) {
    throw new KiotVietError('fullScanEvery must be an integer >= 1', { kind: 'validation' });
  }
  for (const r of resources) {
    if (!ALL.includes(r)) throw new KiotVietError(`unknown resource: ${String(r)}`, { kind: 'validation' });
  }
  const now = o.now ?? (() => new Date());
  const { client, store } = o;
  const retailer = client.retailer;
  const report: SyncReport = { retailer, startedAt: now(), resources: {} };

  for (const resource of [...new Set(resources)]) {
    if (o.signal?.aborted) {
      const t = now();
      report.resources[resource] = emptyReport('full', null, t, 0);
      report.resources[resource]!.error = 'aborted';
      continue;
    }
    const t0 = now();
    try {
      const res = await store.withLock(retailer, resource, () => runResource(resource, t0));
      report.resources[resource] = res ?? { ...emptyReport('full', null, t0, 0), skippedLocked: true };
    } catch (e) {
      report.resources[resource] = { ...emptyReport('full', null, t0, 0), error: errText(e, []) };
    }
  }
  return report;

  async function runResource(resource: Resource, runStartedAt: Date): Promise<ResourceReport> {
    const prev = await store.getSyncState(retailer, resource);
    const runs = prev?.runsSinceFullScan ?? 0;
    let mode: ResourceReport['mode'] = 'full';
    if (resource === 'products') {
      if (!prev?.cursorAt) mode = 'backfill';
      else if (runs + 1 >= fullScanEvery) mode = 'full';
      else mode = 'incremental';
    }
    const from = mode === 'incremental' && prev?.cursorAt ? new Date(prev.cursorAt.getTime() - overlapMs) : null;
    const rep = emptyReport(mode, from, runStartedAt, 0);
    const started = Date.now();
    const seen: number[] = [];
    let firstTotal: number | null = null;
    let pages = 0;
    let totalsDiffer = false;
    let unknownIdFailure = false;
    let error: string | undefined;

    try {
      const q: IterateQuery = { signal: o.signal };
      if (mode === 'incremental' && from) {
        q.modifiedSince = from;
        q.includeRemoved = true;
      }
      for await (const page of iterator(client, resource)(q)) {
        if (pages++ === 0) firstTotal = page.total;
        else if (page.total !== firstTotal) totalsDiffer = true;
        rep.fetched += page.items.length;
        const pageIds = new Set<number>();
        for (const it of page.items) {
          seen.push(it.id);
          pageIds.add(it.id);
        }
        for (const f of page.failures) {
          if (f.id === null) unknownIdFailure = true;
          else seen.push(f.id);
          rep.failures.push(f);
        }
        rep.failed += page.failures.length;
        await upsertPage(resource, page.items, rep);
        if (mode === 'incremental') {
          const ids = page.removedIds.filter((id) => !pageIds.has(id));
          if (ids.length > 0) rep.removed += await store.markRemoved(resource, retailer, ids, runStartedAt);
        }
      }
    } catch (e) {
      error = errText(e, []);
    }

    // Offset pagination can repeat a row and skip another when the catalog changes mid-scan, so count unique ids.
    const uniqueSeen = new Set(seen).size;
    const complete =
      error === undefined &&
      mode !== 'incremental' &&
      typeof firstTotal === 'number' &&
      uniqueSeen >= firstTotal &&
      !totalsDiffer &&
      seen.length > 0 &&
      !unknownIdFailure;

    if (error === undefined && mode !== 'incremental') {
      if (complete) {
        try {
          rep.removed += await store.markMissingRemoved(resource, retailer, seen, runStartedAt);
        } catch (e) {
          error = errText(e, []);
        }
      } else {
        rep.incomplete = true;
      }
    }
    if (error !== undefined) rep.incomplete = mode !== 'incremental';
    rep.durationMs = Date.now() - started;

    const base: SyncState = prev ?? {
      retailer,
      resource,
      cursorAt: null,
      runsSinceFullScan: 0,
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
    };
    // Incremental runs that visibly missed rows (fewer unique ids than the first page's total) must not advance the cursor.
    const missedRows =
      mode === 'incremental' && error === undefined && typeof firstTotal === 'number' && uniqueSeen < firstTotal;
    if (missedRows) rep.incomplete = true;
    let next: SyncState;
    if (error !== undefined) {
      rep.error = error;
      next = { ...base, lastRunAt: runStartedAt, lastError: error };
    } else {
      const nextRuns = mode === 'incremental' ? runs + 1 : 0;
      next = {
        ...base,
        cursorAt: missedRows ? base.cursorAt : runStartedAt,
        runsSinceFullScan: nextRuns,
        lastRunAt: runStartedAt,
        lastSuccessAt: runStartedAt,
        lastError: null,
      };
    }
    try {
      await store.setSyncState(next);
    } catch (e) {
      rep.error ??= errText(e, []);
    }
    return rep;
  }

  async function upsertPage(resource: Resource, items: ResourceRecord[Resource][], rep: ResourceReport): Promise<void> {
    if (items.length === 0) return;
    const add = (r: { inserted: number; updated: number; skippedStale: number }) => {
      rep.inserted += r.inserted;
      rep.updated += r.updated;
      rep.skippedStale += r.skippedStale;
    };
    try {
      add(await store.upsert(resource, items as never));
      return;
    } catch (batchErr) {
      let ok = 0;
      let last: unknown = batchErr;
      for (const it of items) {
        try {
          add(await store.upsert(resource, [it] as never));
          ok++;
        } catch (e) {
          last = e;
          rep.failed++;
          rep.failures.push({ id: it.id, reason: errText(e, []) });
        }
      }
      if (ok === 0) throw last;
    }
  }
}

function emptyReport(mode: ResourceReport['mode'], from: Date | null, to: Date, durationMs: number): ResourceReport {
  return {
    mode,
    fetched: 0,
    inserted: 0,
    updated: 0,
    skippedStale: 0,
    removed: 0,
    failed: 0,
    failures: [],
    from,
    to,
    durationMs,
    incomplete: false,
  };
}

export async function resetCursor(
  store: KiotVietStore,
  retailer: string,
  resource: Resource,
  at: Date | null,
): Promise<void> {
  const prev = await store.getSyncState(retailer, resource);
  await store.setSyncState({
    retailer,
    resource,
    cursorAt: at,
    runsSinceFullScan: 0,
    lastRunAt: prev?.lastRunAt ?? null,
    lastSuccessAt: prev?.lastSuccessAt ?? null,
    lastError: prev?.lastError ?? null,
  });
}
