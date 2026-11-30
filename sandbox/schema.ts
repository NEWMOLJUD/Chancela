import type { Database } from "../deps/databases.ts";
import type { Statement } from "./db.ts";
import { isObject } from "./security.ts";

// The schema of the props: which keys exist, their type and their rules. The
// administration edits it in the panel; it lives in the `schema_keys` table.

export const PROP_TYPES = ["string", "integer", "number", "boolean", "string[]"] as const;
export type PropType = (typeof PROP_TYPES)[number];

export type KeyDef = {
  key: string;
  type: PropType;
  required: boolean;
  /** `null` means "no default". */
  default: unknown;
  description: string;
  /** Whether the person sees this prop on their own profile page. */
  selfVisible: boolean;
  /** For `string` and `string[]`: the only values accepted. `null` means any. */
  allowed: string[] | null;
  /** For `string` and `string[]`: the longest text accepted. `null` means the general limit. */
  maxLength: number | null;
};

export type Schema = Map<string, KeyDef>;

/** A dot is only part of the name (a convention to group the props of one system): it nests nothing. */
const KEY_NAME = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/;
export const MAX_TEXT = 4000;
export const MAX_ITEMS = 200;
/** All the props of one user, as JSON, must fit in this many characters. */
export const MAX_PROPS_SIZE = 64_000;

type Row = {
  key: string; type: string; required: number; default_value: string | null; description: string;
  self_visible: number; allowed: string | null; max_length: number | null;
};

const COLUMNS = "key, type, required, default_value, description, self_visible, allowed, max_length";

function fromRow(row: Row): KeyDef {
  return {
    key: row.key, type: row.type as PropType, required: row.required === 1,
    default: row.default_value === null ? null : JSON.parse(row.default_value),
    description: row.description, selfVisible: row.self_visible === 1,
    allowed: row.allowed === null ? null : (JSON.parse(row.allowed) as string[]), maxLength: row.max_length,
  };
}

export const schemaStatement: Statement = [`SELECT ${COLUMNS} FROM schema_keys ORDER BY position, key`];

export function schemaFromRows(rows: unknown[]): Schema {
  return new Map((rows as Row[]).map((row) => [row.key, fromRow(row)]));
}

export async function loadSchema(db: Database): Promise<Schema> {
  return schemaFromRows(await db.query(...schemaStatement));
}

export type ValueProblem = "wrong_type" | "not_allowed" | "too_long";

/** Why `value` cannot be stored under this key, or null if it can. */
export function checkValue(def: KeyDef, value: unknown): ValueProblem | null {
  const text = (item: unknown): ValueProblem | null => {
    if (typeof item !== "string") return "wrong_type";
    if (item.length > (def.maxLength ?? MAX_TEXT)) return "too_long";
    return def.allowed !== null && !def.allowed.includes(item) ? "not_allowed" : null;
  };
  switch (def.type) {
    case "string": return text(value);
    case "integer": return Number.isSafeInteger(value) ? null : "wrong_type";
    case "number": return typeof value === "number" && Number.isFinite(value) ? null : "wrong_type";
    case "boolean": return typeof value === "boolean" ? null : "wrong_type";
    case "string[]": {
      if (!Array.isArray(value)) return "wrong_type";
      if (value.length > MAX_ITEMS) return "too_long";
      for (const item of value) {
        const problem = text(item);
        if (problem) return problem;
      }
      return null;
    }
  }
}

export type DefinitionError =
  | "invalid_key_name" | "invalid_type" | "invalid_allowed" | "invalid_max_length"
  | "invalid_default" | "invalid_description" | "required_needs_default";

/** Reads a key definition sent by the panel. A string result is the code of what is wrong with it. */
export function parseDefinition(key: unknown, input: Record<string, unknown>): KeyDef | DefinitionError {
  if (typeof key !== "string" || key.length > 64 || !KEY_NAME.test(key)) return "invalid_key_name";
  const type = input.type as PropType;
  if (!PROP_TYPES.includes(type)) return "invalid_type";
  const textual = type === "string" || type === "string[]";

  let allowed: string[] | null = null;
  if (input.allowed !== undefined && input.allowed !== null) {
    const list = input.allowed;
    if (!textual || !Array.isArray(list) || list.length > MAX_ITEMS) return "invalid_allowed";
    if (!list.every((item) => typeof item === "string" && item !== "" && item.length <= MAX_TEXT)) return "invalid_allowed";
    allowed = [...new Set(list as string[])];
    if (allowed.length === 0) allowed = null;
  }

  let maxLength: number | null = null;
  if (input.maxLength !== undefined && input.maxLength !== null) {
    const length = input.maxLength;
    if (!textual || !Number.isSafeInteger(length) || (length as number) < 1 || (length as number) > MAX_TEXT) return "invalid_max_length";
    maxLength = length as number;
  }

  const description = input.description ?? "";
  if (typeof description !== "string" || description.length > 500) return "invalid_description";

  const def: KeyDef = {
    key, type, required: input.required === true, default: input.default ?? null,
    description, selfVisible: input.selfVisible === true, allowed, maxLength,
  };
  if (def.default !== null && checkValue(def, def.default) !== null) return "invalid_default";
  return def;
}

function writeParams(def: KeyDef) {
  return [
    def.type, def.required, def.default === null ? null : JSON.stringify(def.default), def.description,
    def.selfVisible, def.allowed === null ? null : JSON.stringify(def.allowed), def.maxLength,
  ] as const;
}

const insertStatement = (def: KeyDef, position: number): Statement =>
  [`INSERT INTO schema_keys (key, type, required, default_value, description, self_visible, allowed, max_length, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, def.key, ...writeParams(def), position];

const updateStatement = (def: KeyDef): Statement =>
  [`UPDATE schema_keys SET type = ?, required = ?, default_value = ?, description = ?, self_visible = ?, allowed = ?, max_length = ?
    WHERE key = ?`, ...writeParams(def), def.key];

/** Writes the default of a required key to every user that has no value for it. */
const fillStatement = (def: KeyDef): Statement =>
  ["INSERT OR IGNORE INTO user_props (email, key, value) SELECT email, ?, ? FROM users", def.key, JSON.stringify(def.default)];

/** The e-mails, in order, whose stored value would no longer fit `def`. */
const invalidEmails = (def: KeyDef, values: Record<string, unknown>[]) =>
  values.filter((row) => checkValue(def, JSON.parse(row.value as string)) !== null).map((row) => row.email as string);

export type SchemaChange =
  | { ok: true; filled: number }
  | { ok: false; code: "key_exists" | "key_not_found" | "required_needs_default" | "users_would_be_invalid"; count?: number; emails?: string[] };

/**
 * Adds a key. A required key needs a default, which is written to every
 * existing user in the same transaction, so nobody is left invalid.
 */
export async function createKey(db: Database, def: KeyDef, audit: Statement): Promise<SchemaChange> {
  if (def.required && def.default === null) return { ok: false, code: "required_needs_default" };
  const [existing, [{ position }], [{ users }]] = await db.batch([
    ["SELECT key FROM schema_keys WHERE key = ?", def.key],
    ["SELECT COALESCE(MAX(position), 0) + 1 AS position FROM schema_keys"],
    ["SELECT COUNT(*) AS users FROM users"],
  ]);
  if (existing.length > 0) return { ok: false, code: "key_exists" };

  const statements: Statement[] = [insertStatement(def, position as number)];
  if (def.required) statements.push(fillStatement(def));
  await db.batch([...statements, audit]);
  return { ok: true, filled: def.required ? (users as number) : 0 };
}

/**
 * Changes a key. Refused while a stored value would no longer fit (the answer
 * says how many users and names the first ones). With `dryRun` nothing is
 * written: the answer only says what would happen.
 */
export async function updateKey(db: Database, def: KeyDef, audit: Statement, dryRun = false): Promise<SchemaChange> {
  const [existing, values, [{ users }]] = await db.batch([
    ["SELECT key FROM schema_keys WHERE key = ?", def.key],
    ["SELECT email, value FROM user_props WHERE key = ? ORDER BY email", def.key],
    ["SELECT COUNT(*) AS users FROM users"],
  ]);
  if (existing.length === 0) return { ok: false, code: "key_not_found" };

  const invalid = invalidEmails(def, values);
  if (invalid.length > 0) return { ok: false, code: "users_would_be_invalid", count: invalid.length, emails: invalid.slice(0, 20) };

  const missing = def.required ? (users as number) - values.length : 0;
  if (missing > 0 && def.default === null) return { ok: false, code: "required_needs_default", count: missing };
  if (dryRun) return { ok: true, filled: missing };

  const statements: Statement[] = [updateStatement(def)];
  if (missing > 0) statements.push(fillStatement(def));
  await db.batch([...statements, audit]);
  return { ok: true, filled: missing };
}

/** Whether two definitions say exactly the same thing. */
const sameDefinition = (a: KeyDef, b: KeyDef) =>
  a.type === b.type && a.required === b.required && JSON.stringify(a.default) === JSON.stringify(b.default) &&
  a.description === b.description && a.selfVisible === b.selfVisible &&
  JSON.stringify(a.allowed) === JSON.stringify(b.allowed) && a.maxLength === b.maxLength;

export type ImportResult =
  | { ok: true; created: string[]; updated: string[]; unchanged: string[]; absent: string[]; filled: number }
  | { ok: false; code: "required_needs_default" | "users_would_be_invalid"; key: string; count?: number; emails?: string[] };

/**
 * Brings the schema in line with `defs`, all or nothing: creates the keys that
 * do not exist (after the others, in the order given) and changes the ones
 * that differ, with the same rules as `createKey` and `updateKey`. A key that
 * is not in `defs` is left as it is and only reported in `absent`: removing a
 * key erases data, so it is never a side effect of an import. With `dryRun`
 * nothing is written.
 */
export async function importSchema(
  db: Database, defs: KeyDef[], audit: (def: KeyDef, created: boolean) => Statement, dryRun = false,
): Promise<ImportResult> {
  const [rows, [{ users }], [{ position }], ...values] = await db.batch([
    schemaStatement,
    ["SELECT COUNT(*) AS users FROM users"],
    ["SELECT COALESCE(MAX(position), 0) + 1 AS position FROM schema_keys"],
    ...defs.map((def): Statement => ["SELECT email, value FROM user_props WHERE key = ? ORDER BY email", def.key]),
  ]);
  const current = schemaFromRows(rows);
  const result = { ok: true as const, created: [] as string[], updated: [] as string[], unchanged: [] as string[], absent: [] as string[], filled: 0 };
  const statements: Statement[] = [];
  let next = position as number;

  for (const [index, def] of defs.entries()) {
    const existing = current.get(def.key);
    if (existing && sameDefinition(existing, def)) {
      result.unchanged.push(def.key);
      continue;
    }
    const invalid = invalidEmails(def, values[index]);
    if (invalid.length > 0) return { ok: false, code: "users_would_be_invalid", key: def.key, count: invalid.length, emails: invalid.slice(0, 20) };
    const missing = def.required ? (users as number) - values[index].length : 0;
    if (def.required && def.default === null && (missing > 0 || !existing)) {
      return { ok: false, code: "required_needs_default", key: def.key, ...(missing > 0 ? { count: missing } : {}) };
    }
    statements.push(existing ? updateStatement(def) : insertStatement(def, next++));
    if (missing > 0) statements.push(fillStatement(def));
    statements.push(audit(def, !existing));
    (existing ? result.updated : result.created).push(def.key);
    result.filled += missing;
  }
  const given = new Set(defs.map((def) => def.key));
  result.absent = [...current.keys()].filter((key) => !given.has(key));
  if (!dryRun && statements.length > 0) await db.batch(statements);
  return result;
}

/** How many users hold a value of this key and how many apps have a permission on it. */
export async function keyImpact(db: Database, key: string): Promise<{ exists: boolean; users: number; apps: number }> {
  const [existing, [{ users }], [{ apps }]] = await db.batch([
    ["SELECT key FROM schema_keys WHERE key = ?", key],
    ["SELECT COUNT(*) AS users FROM user_props WHERE key = ?", key],
    ["SELECT COUNT(*) AS apps FROM app_permissions WHERE key = ?", key],
  ]);
  return { exists: existing.length > 0, users: users as number, apps: apps as number };
}

/** Removes the key, its value from every user and every app permission on it. */
export async function deleteKey(db: Database, key: string, audit: Statement): Promise<void> {
  await db.batch([
    ["DELETE FROM user_props WHERE key = ?", key],
    ["DELETE FROM app_permissions WHERE key = ?", key],
    ["DELETE FROM schema_keys WHERE key = ?", key],
    audit,
  ]);
}

export type PropsError = { ok: false; code: "unknown_prop" | "invalid_value" | "required_prop" | "missing_required" | "props_too_large"; key?: string; problem?: ValueProblem };
export type PropsPlan = { ok: true; next: Record<string, unknown>; changes: Record<string, { from: unknown; to: unknown }> };

/**
 * Applies `changes` (key → new value, `null` removes the key) to `current`
 * and checks the result against the schema. Nothing is written here.
 */
export function planProps(schema: Schema, current: Record<string, unknown>, changes: unknown): PropsPlan | PropsError {
  if (!isObject(changes)) return { ok: false, code: "invalid_value" };
  const next = { ...current };
  const changed: PropsPlan["changes"] = {};
  for (const [key, value] of Object.entries(changes)) {
    const def = schema.get(key);
    if (!def) return { ok: false, code: "unknown_prop", key };
    if (value === null) {
      if (def.required) return { ok: false, code: "required_prop", key };
      if (key in next) changed[key] = { from: next[key], to: null };
      delete next[key];
      continue;
    }
    const problem = checkValue(def, value);
    if (problem) return { ok: false, code: "invalid_value", key, problem };
    if (JSON.stringify(next[key]) !== JSON.stringify(value)) changed[key] = { from: next[key] ?? null, to: value };
    next[key] = value;
  }
  for (const def of schema.values()) {
    if (def.required && !(def.key in next)) return { ok: false, code: "missing_required", key: def.key };
  }
  if (JSON.stringify(next).length > MAX_PROPS_SIZE) return { ok: false, code: "props_too_large" };
  return { ok: true, next, changes: changed };
}

/** The props a new user starts with: the default of every key that has one. */
export function defaultProps(schema: Schema): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const def of schema.values()) if (def.default !== null) props[def.key] = def.default;
  return props;
}

/** The statements that store a plan made by `planProps`: one row per key that changed. */
export function propsStatements(email: string, plan: PropsPlan): Statement[] {
  return Object.entries(plan.changes).map(([key, { to }]): Statement =>
    to === null
      ? ["DELETE FROM user_props WHERE email = ? AND key = ?", email, key]
      : ["INSERT INTO user_props (email, key, value) VALUES (?, ?, ?) ON CONFLICT (email, key) DO UPDATE SET value = excluded.value", email, key, JSON.stringify(to)],
  );
}
