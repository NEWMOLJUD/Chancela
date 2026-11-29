import type { Database } from "../deps/databases.ts";
import type { Statement } from "./db.ts";
import { clientAddress, randomToken, sha256Hex } from "./security.ts";
import { hit, KEY_LIMIT, KEY_WINDOW, peekStatement } from "./throttle.ts";

// The other systems of the organization. Each has one credential and, for
// every prop, two independent permissions: read and write. Nothing is granted
// by default.

export type AppRow = {
  id: string; name: string; key_hash: string | null; key_prefix: string | null;
  can_list: number; can_create: number; can_deactivate: number; can_delete: number; allow_tokens: number;
  created_at: number; rotated_at: number | null;
};

export const APP_COLUMNS = "id, name, key_hash, key_prefix, can_list, can_create, can_deactivate, can_delete, allow_tokens, created_at, rotated_at";

export type Permission = { read: boolean; write: boolean };
export type Permissions = Map<string, Permission>;

export function permissionsFromRows(rows: unknown[]): Permissions {
  return new Map((rows as { key: string; can_read: number; can_write: number }[])
    .map((row) => [row.key, { read: row.can_read === 1, write: row.can_write === 1 }]));
}

/**
 * A new credential. `plain` is shown to the administrator once and never
 * stored: the database keeps its hash, and a prefix to recognise it on screen.
 */
export async function newCredential(): Promise<{ plain: string; hash: string; prefix: string }> {
  const plain = `chk_${randomToken()}`;
  return { plain, hash: await sha256Hex(plain), prefix: plain.slice(0, 10) };
}

export const newAppId = () => `app_${randomToken().slice(0, 16)}`;

export function apiError(status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: { code, message, ...extra } }, { status });
}

/**
 * The app that owns the credential in `Authorization: Bearer …`, with its
 * permissions; or the response that refuses the request. Wrong credentials
 * are counted per client address: past the limit, that address is refused for
 * the rest of the window, whatever it sends.
 */
export async function authenticate(db: Database, request: Request): Promise<{ app: AppRow; permissions: Permissions } | Response> {
  const bucket = `key:${clientAddress(request)}`;
  const header = request.headers.get("Authorization") ?? "";
  const credential = /^Bearer chk_[A-Za-z0-9_-]{20,100}$/.test(header) ? header.slice(7) : null;
  const hash = credential ? await sha256Hex(credential) : "";

  const lookups: Statement[] = [peekStatement(bucket, KEY_WINDOW)];
  if (credential) {
    lookups.push(
      [`SELECT ${APP_COLUMNS} FROM apps WHERE key_hash = ?`, hash],
      ["SELECT p.key, p.can_read, p.can_write FROM app_permissions p JOIN apps a ON a.id = p.app_id WHERE a.key_hash = ?", hash],
    );
  }
  const [counted, apps = [], permissions = []] = await db.batch(lookups);
  if (((counted[0]?.count as number | undefined) ?? 0) >= KEY_LIMIT) {
    return apiError(429, "too_many_attempts", "Too many wrong credentials from this address. Try again in a few minutes.");
  }
  const app = apps[0] as AppRow | undefined;
  if (!app) {
    await hit(db, bucket, KEY_WINDOW);
    return apiError(401, "unauthorized", "Send a valid credential as 'Authorization: Bearer chk_…'.");
  }
  return { app, permissions: permissionsFromRows(permissions) };
}
