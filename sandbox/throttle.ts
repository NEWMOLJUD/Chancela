import type { Database } from "../deps/databases.ts";
import type { Statement } from "./db.ts";

// Counters per time window, used to slow down wrong credentials coming from
// one address, to cap how many users one app removes per hour and how often
// one person is sent to the apps.

const windowOf = (windowMs: number, now: number) => Math.floor(now / windowMs);

/** Reads the count of `bucket` in the current window (no row means zero). */
export function peekStatement(bucket: string, windowMs: number, now = Date.now()): Statement {
  return ["SELECT count FROM throttle WHERE bucket = ? AND window = ?", bucket, windowOf(windowMs, now)];
}

/** Adds one to `bucket` and returns the new count in the current window. */
export async function hit(db: Database, bucket: string, windowMs: number, now = Date.now()): Promise<number> {
  const [row] = await db.query<{ count: number }>(
    "INSERT INTO throttle (bucket, window, count) VALUES (?, ?, 1) ON CONFLICT (bucket, window) DO UPDATE SET count = count + 1 RETURNING count",
    bucket, windowOf(windowMs, now),
  );
  return row.count;
}

/** Gives one back, when the action that was counted did not happen after all. */
export async function unhit(db: Database, bucket: string, windowMs: number, now = Date.now()): Promise<void> {
  await db.query("UPDATE throttle SET count = count - 1 WHERE bucket = ? AND window = ? AND count > 0", bucket, windowOf(windowMs, now));
}

/** Removes counters nobody will read again (older than two days, whatever their window). */
export function cleanupStatement(now: number): Statement {
  return ["DELETE FROM throttle WHERE ((bucket LIKE 'key:%' OR bucket LIKE 'sso:%') AND window < ?) OR (bucket LIKE 'del:%' AND window < ?)",
    windowOf(KEY_WINDOW, now) - 300, windowOf(DELETE_WINDOW, now) - 48];
}

export const KEY_WINDOW = 10 * 60_000; // wrong credentials are counted per address in 10-minute windows
export const KEY_LIMIT = 20;
export const DELETE_WINDOW = 3_600_000; // removals are counted per app, per hour
export const DELETE_LIMIT = 30;
export const SSO_LIMIT = 30; // sign-ins to apps are counted per person, in the same 10-minute windows
