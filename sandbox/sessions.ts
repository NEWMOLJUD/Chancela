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

/**
 * A new session: the statement that stores it and the cookie that carries its
 * token. `hash` is how the database knows it, and `maxAge` how long it lasts,
 * in seconds.
 */
export async function newSession(email: string): Promise<{ statement: Statement; setCookie: string; hash: string; maxAge: number }> {
  const token = randomToken();
  const now = Date.now();
  const hash = await sha256Hex(token);
  const maxAge = SESSION_HOURS * 3600;
  return {
    statement: ["INSERT INTO sessions (token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)", hash, email, now, now + maxAge * 1000],
    setCookie: cookie(SESSION_COOKIE, token, maxAge),
    hash, maxAge,
  };
}

/** How the database knows the session of this request (which may no longer exist), or null without the cookie. */
export async function sessionHashOf(request: Request): Promise<string | null> {
  const token = readCookie(request, SESSION_COOKIE);
  return token ? sha256Hex(token) : null;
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

/** Ends the session and, with it, everything the apps were given from it. */
export async function endSession(db: Database, request: Request): Promise<void> {
  const hash = await sessionHashOf(request);
  if (!hash) return;
  await db.batch([
    ["DELETE FROM sessions WHERE token_hash = ?", hash],
    ["DELETE FROM session_tokens WHERE session_hash = ?", hash],
    ["DELETE FROM login_codes WHERE session_hash = ?", hash],
  ]);
}

export const expiredSessionsStatement = (now: number): Statement => ["DELETE FROM sessions WHERE expires_at < ?", now];
