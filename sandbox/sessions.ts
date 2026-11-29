import type { Database } from "../deps/databases.ts";
import type { Statement } from "./db.ts";
import { cookie, randomToken, readCookie, sha256Hex } from "./security.ts";
import { rootState } from "./users.ts";

// Panel sessions. The browser holds a random token in a `__Host-` cookie; the
// database holds only its hash, so a copy of the database opens no session.
// No signing secret is needed.

export const SESSION_COOKIE = "__Host-chancela_session";
const SESSION_HOURS = 12;

/** `photoAt` is when the person last set their photo, or null if they have none. */
export type Viewer = { email: string; role: "root" | "admin" | "user"; photoAt: number | null };

/** A new session: the statement that stores it and the cookie that carries its token. */
export async function newSession(email: string): Promise<{ statement: Statement; setCookie: string }> {
  const token = randomToken();
  const now = Date.now();
  return {
    statement: ["INSERT INTO sessions (token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)",
      await sha256Hex(token), email, now, now + SESSION_HOURS * 3_600_000],
    setCookie: cookie(SESSION_COOKIE, token, SESSION_HOURS * 3600),
  };
}

export const clearSessionCookie = () => cookie(SESSION_COOKIE, "", 0);

/**
 * Who is making this request, or null. The user is looked up again on every
 * request, so deactivating or demoting someone takes effect at once.
 */
export async function viewerOf(db: Database, request: Request, rootEmail: string | null): Promise<Viewer | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const [row] = await db.query<{ email: string; is_admin: number; active: number; authorized_by_environment: number; photo_at: number | null }>(
    `SELECT u.email, u.is_admin, u.active, u.authorized_by_environment, u.photo_at
     FROM sessions s JOIN users u ON u.email = s.email WHERE s.token_hash = ? AND s.expires_at > ?`,
    await sha256Hex(token), Date.now(),
  );
  if (!row) return null;
  const root = rootState(row, rootEmail);
  if (root === "current") return { email: row.email, role: "root", photoAt: row.photo_at ?? null };
  if (root === "stale" || row.active !== 1) return null;
  return { email: row.email, role: row.is_admin === 1 ? "admin" : "user", photoAt: row.photo_at ?? null };
}

export async function endSession(db: Database, request: Request): Promise<void> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await db.query("DELETE FROM sessions WHERE token_hash = ?", await sha256Hex(token));
}

export const expiredSessionsStatement = (now: number): Statement => ["DELETE FROM sessions WHERE expires_at < ?", now];
