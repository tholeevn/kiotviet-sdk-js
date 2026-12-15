import { KiotVietError } from '../../errors.js';
import { m0001Initial } from './0001_initial.js';

/** One numbered schema change for the `kiotviet_*` tables. Plain SQL without schema qualifiers; run it in the target search_path. */
export type KiotVietMigration = { readonly id: string; readonly up: string; readonly down: string };

/**
 * Every migration in order. Released entries never change: the app runs each one once (in its own
 * migration system) and later changes arrive as new ids. Apply `up` in list order; undo with `down` in reverse.
 */
export const kiotvietMigrations: readonly KiotVietMigration[] = Object.freeze(
  [m0001Initial].map((m) => Object.freeze({ id: m.id, up: m.up, down: m.down })),
);

/** The migration with this id; throws KiotVietError kind 'config' when the installed package does not have it. */
export function kiotvietMigration(id: string): KiotVietMigration {
  const m = kiotvietMigrations.find((x) => x.id === id);
  if (!m) {
    throw new KiotVietError(
      `unknown KiotViet migration "${id}" (known: ${kiotvietMigrations.map((x) => x.id).join(', ')})`,
      { kind: 'config' },
    );
  }
  return m;
}
