import type { Database } from "../deps/databases.ts";
import { likeText, type Statement } from "./db.ts";

// The audit log: who did what, to whom, when and from where. It stores action
// codes (translated only when shown) and never a secret, credential or token.
// Nothing in the app updates or deletes a row of it.

export type Actor = { type: "admin" | "user" | "app" | "system"; id: string; ip: string };

export const SYSTEM: Actor = { type: "system", id: "chancela", ip: "" };

/** The statement that records one action. Put it in the same batch as the change it describes. */
export function auditStatement(actor: Actor, action: string, target = "", detail: Record<string, unknown> = {}): Statement {
  return [
    "INSERT INTO audit (at, actor_type, actor, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
    Date.now(), actor.type, actor.id, action, target, JSON.stringify(detail), actor.ip,
  ];
}

export async function recordAudit(db: Database, actor: Actor, action: string, target = "", detail: Record<string, unknown> = {}) {
  await db.query(...auditStatement(actor, action, target, detail));
}

type AuditRow = { id: number; at: number; actor_type: string; actor: string; action: string; target: string; detail: string; ip: string };

export type AuditFilter = { actor?: string; action?: string; target?: string; before?: number; limit: number };

/** Newest first. `before` is the id of the last entry of the previous page. */
export async function listAudit(db: Database, filter: AuditFilter) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.actor) { where.push("actor LIKE ? ESCAPE '\\'"); params.push(`%${likeText(filter.actor)}%`); }
  if (filter.target) { where.push("target LIKE ? ESCAPE '\\'"); params.push(`%${likeText(filter.target)}%`); }
  if (filter.action) { where.push("action LIKE ? ESCAPE '\\'"); params.push(`${likeText(filter.action)}%`); }
  if (filter.before) { where.push("id < ?"); params.push(filter.before); }
  const rows = await db.query<AuditRow>(
    `SELECT id, at, actor_type, actor, action, target, detail, ip FROM audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
    ...params, filter.limit + 1,
  );
  const page = rows.slice(0, filter.limit);
  return {
    entries: page.map((row) => ({
      id: row.id, at: row.at, actorType: row.actor_type, actor: row.actor, action: row.action,
      target: row.target, detail: JSON.parse(row.detail) as Record<string, unknown>, ip: row.ip,
    })),
    next: rows.length > filter.limit ? page[page.length - 1].id : null,
  };
}
