import type { Database } from "../deps/databases.ts";
import type { Statement } from "./db.ts";
import { schemaFromRows, schemaStatement, type Schema } from "./schema.ts";

// What the panel and the apps' API share about users. The e-mail (lowercase)
// is the id of a user.

export type UserRow = {
  email: string; is_admin: number; authorized_by_environment: number; active: number;
  google_sub: string | null; photo_at: number | null; created_at: number; updated_at: number;
};

export const USER_COLUMNS = "email, is_admin, authorized_by_environment, active, google_sub, photo_at, created_at, updated_at";

/**
 * The root is "authorized by the environment": all its power comes from the
 * CHANCELA_FIRST_ROOT_EMAIL variable naming its e-mail, never from the
 * database. A row that was the root under an older value of the variable is
 * "stale": it administers nothing and cannot sign in, until an administrator
 * deletes it or converts it into a normal user.
 */
export function rootState(user: Pick<UserRow, "email" | "authorized_by_environment">, rootEmail: string | null): "current" | "stale" | null {
  if (rootEmail !== null && user.email === rootEmail) return "current";
  return user.authorized_by_environment === 1 ? "stale" : null;
}

/** Administrators and the root (current or stale) are out of reach of the apps' create, deactivate and delete. */
export function isProtected(user: UserRow, rootEmail: string | null): boolean {
  return user.is_admin === 1 || rootState(user, rootEmail) !== null;
}

export function propsFromRows(rows: unknown[]): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const row of rows as { key: string; value: string }[]) props[row.key] = JSON.parse(row.value);
  return props;
}

/** One user with their props and the schema, in a single round trip. */
export async function loadUser(db: Database, email: string): Promise<{ user: UserRow | null; props: Record<string, unknown>; schema: Schema }> {
  const [users, props, keys] = await db.batch([
    [`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`, email],
    ["SELECT key, value FROM user_props WHERE email = ?", email],
    schemaStatement,
  ]);
  return { user: (users[0] as UserRow | undefined) ?? null, props: propsFromRows(props), schema: schemaFromRows(keys) };
}

/** Creates the user with exactly these props. Fails (nothing written) if the e-mail already exists. */
export function createUserStatements(email: string, isAdmin: boolean, props: Record<string, unknown>): Statement[] {
  const now = Date.now();
  return [
    ["INSERT INTO users (email, is_admin, created_at, updated_at) VALUES (?, ?, ?, ?)", email, isAdmin, now, now],
    ...Object.entries(props).map(([key, value]): Statement =>
      ["INSERT INTO user_props (email, key, value) VALUES (?, ?, ?)", email, key, JSON.stringify(value)]),
  ];
}

/** Deactivating is reversible and keeps the props; it also ends the person's sessions and revokes their API tokens. */
export function setActiveStatements(email: string, active: boolean): Statement[] {
  return [
    ["UPDATE users SET active = ?, updated_at = ? WHERE email = ?", active, Date.now(), email],
    ...(active ? [] : [["DELETE FROM sessions WHERE email = ?", email], ["DELETE FROM api_tokens WHERE email = ?", email]] as Statement[]),
  ];
}

/** Deleting is final: the user, their props, their photo, their sessions and their API tokens. */
export function deleteUserStatements(email: string): Statement[] {
  return [
    ["DELETE FROM user_props WHERE email = ?", email],
    ["DELETE FROM user_photos WHERE email = ?", email],
    ["DELETE FROM sessions WHERE email = ?", email],
    ["DELETE FROM api_tokens WHERE email = ?", email],
    ["DELETE FROM users WHERE email = ?", email],
  ];
}

export const touchStatement = (email: string): Statement => ["UPDATE users SET updated_at = ? WHERE email = ?", Date.now(), email];
