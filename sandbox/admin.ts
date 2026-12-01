import type { Database } from "../deps/databases.ts";
import type { Handler } from "../deps/server.ts";
import { APP_COLUMNS, newAppId, newCredential, permissionsFromRows, type AppRow } from "./apps.ts";
import { auditStatement, listAudit, type Actor } from "./audit.ts";
import { photoResponse } from "./photos.ts";
import { likeText, type Statement } from "./db.ts";
import {
  createKey, defaultProps, deleteKey, importSchema, keyImpact, loadSchema, parseDefinition, planProps, propsStatements, updateKey,
} from "./schema.ts";
import { fromJsonSchema, toJsonSchema } from "./schema-json.ts";
import { clientAddress, isObject, isOwnRequest, normalizeEmail, readObject } from "./security.ts";
import { viewerOf, type Viewer } from "./sessions.ts";
import { MAX_ORIGINS, parseOrigin } from "./sso.ts";
import {
  createUserStatements, deleteUserStatements, loadUser, rootState, setActiveStatements, touchStatement, USER_COLUMNS, type UserRow,
} from "./users.ts";

// The routes behind the administrator's panel, under /api/admin/. Errors are
// codes: the panel translates them.

type Route = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, handler: Handler) => void;
type Call = { viewer: Viewer; actor: Actor };

const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status });

export function registerAdmin(route: Route, db: () => Database, rootEmail: () => string | null, publicOrigin: () => string | null) {
  /**
   * Runs `handler` only for the root or an administrator. A call that changes
   * data must also come from Chancela's own pages (see `isOwnRequest`).
   */
  const admin = (handler: (call: Call, request: Request, params: Record<string, string>) => Promise<Response>): Handler =>
    async (request, params) => {
      if (request.method !== "GET" && !isOwnRequest(request, publicOrigin())) return fail(403, "bad_origin");
      const viewer = await viewerOf(db(), request, rootEmail());
      if (!viewer) return fail(401, "signed_out");
      if (viewer.role === "user") return fail(403, "not_admin");
      return handler({ viewer, actor: { type: "admin", id: viewer.email, ip: clientAddress(request) } }, request, params);
    };

  const userView = (user: UserRow, props?: Record<string, unknown>) => ({
    email: user.email, isAdmin: user.is_admin === 1, active: user.active === 1, root: rootState(user, rootEmail()),
    googleLinked: user.google_sub !== null, photoAt: user.photo_at, createdAt: user.created_at, updatedAt: user.updated_at, ...(props ? { props } : {}),
  });

  // ---- Users ----------------------------------------------------------------

  route("GET", "/api/admin/users", admin(async (_call, request) => {
    const query = new URL(request.url).searchParams;
    const rows = await db().query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE email > ? AND email LIKE ? ESCAPE '\\' ORDER BY email LIMIT 51`,
      query.get("after") ?? "", `%${likeText((query.get("q") ?? "").trim().toLowerCase())}%`,
    );
    const page = rows.slice(0, 50);
    return Response.json({ users: page.map((user) => userView(user)), next: rows.length > 50 ? page[page.length - 1].email : null });
  }));

  route("POST", "/api/admin/users", admin(async ({ actor }, request) => {
    const body = await readObject(request);
    const email = normalizeEmail(body?.email);
    if (!body || !email) return fail(422, "invalid_email");
    const isAdmin = body.isAdmin === true;
    const { user, schema } = await loadUser(db(), email);
    if (user) return fail(409, "user_exists");
    const plan = planProps(schema, defaultProps(schema), body.props ?? {});
    if (!plan.ok) return fail(422, plan.code, { key: plan.key, problem: plan.problem });
    try {
      await db().batch([...createUserStatements(email, isAdmin, plan.next), auditStatement(actor, "user.created", email, { isAdmin, props: plan.next })]);
    } catch {
      return fail(409, "user_exists");
    }
    return Response.json({ email }, { status: 201 });
  }));

  route("GET", "/api/admin/users/:email", admin(async (_call, _request, params) => {
    const { user, props } = await loadUser(db(), params.email);
    return user ? Response.json(userView(user, props)) : fail(404, "user_not_found");
  }));

  // One call may change the props, promote/demote, activate/deactivate,
  // release the Google account or convert a stale root: all or nothing.
  route("PATCH", "/api/admin/users/:email", admin(async ({ viewer, actor }, request, params) => {
    const body = await readObject(request);
    if (!body) return fail(400, "invalid_body");
    const { user, props, schema } = await loadUser(db(), params.email);
    if (!user) return fail(404, "user_not_found");
    const root = rootState(user, rootEmail());
    const statements: Statement[] = [];

    if (body.convertRoot === true) {
      if (root !== "stale") return fail(409, "not_stale_root");
      statements.push(
        ["UPDATE users SET authorized_by_environment = 0 WHERE email = ?", user.email],
        auditStatement(actor, "root.converted", user.email),
      );
    }
    for (const field of ["isAdmin", "active"] as const) {
      const wanted = body[field];
      if (typeof wanted !== "boolean" || wanted === (user[field === "isAdmin" ? "is_admin" : "active"] === 1)) continue;
      // The root cannot be demoted or deactivated: its power is the variable, not a row.
      if (root === "current") return fail(409, "root_protected");
      if (root === "stale" && body.convertRoot !== true) return fail(409, "root_stale");
      if (user.email === viewer.email) return fail(409, "cannot_change_self");
      if (field === "isAdmin") {
        statements.push(["UPDATE users SET is_admin = ? WHERE email = ?", wanted, user.email], auditStatement(actor, wanted ? "user.promoted" : "user.demoted", user.email));
      } else {
        statements.push(...setActiveStatements(user.email, wanted), auditStatement(actor, wanted ? "user.activated" : "user.deactivated", user.email));
      }
    }
    if (body.unlinkGoogle === true && user.google_sub !== null) {
      statements.push(["UPDATE users SET google_sub = NULL WHERE email = ?", user.email], auditStatement(actor, "user.google_unlinked", user.email));
    }
    if (body.props !== undefined) {
      const plan = planProps(schema, props, body.props);
      if (!plan.ok) return fail(422, plan.code, { key: plan.key, problem: plan.problem });
      if (Object.keys(plan.changes).length > 0) {
        statements.push(...propsStatements(user.email, plan), auditStatement(actor, "user.props_changed", user.email, { changes: plan.changes }));
      }
    }
    if (statements.length > 0) await db().batch([...statements, touchStatement(user.email)]);
    return Response.json({ email: user.email });
  }));

  route("DELETE", "/api/admin/users/:email", admin(async ({ viewer, actor }, _request, params) => {
    const { user } = await loadUser(db(), params.email);
    if (!user) return fail(404, "user_not_found");
    if (rootState(user, rootEmail()) === "current") return fail(409, "root_protected");
    if (user.email === viewer.email) return fail(409, "cannot_change_self");
    await db().batch([...deleteUserStatements(user.email), auditStatement(actor, "user.deleted", user.email)]);
    return Response.json({ email: user.email });
  }));

  // An administrator sees anyone's photo. It is the one of the person's Google account: nobody changes it here.
  route("GET", "/api/admin/users/:email/photo", admin(async (_call, _request, params) =>
    (await photoResponse(db(), params.email)) ?? fail(404, "photo_not_found")));

  // ---- Schema ---------------------------------------------------------------

  route("GET", "/api/admin/schema", admin(async () => Response.json({ keys: [...(await loadSchema(db())).values()] })));

  route("POST", "/api/admin/schema", admin(async ({ actor }, request) => {
    const body = await readObject(request);
    if (!body) return fail(400, "invalid_body");
    const def = parseDefinition(body.key, body);
    if (typeof def === "string") return fail(422, def);
    const result = await createKey(db(), def, auditStatement(actor, "schema.key_created", def.key, { definition: def }));
    return result.ok ? Response.json(result, { status: 201 }) : fail(409, result.code);
  }));

  // The schema as a JSON Schema file, the specification of the props (see schema-json.ts).
  route("GET", "/api/admin/schema/export", admin(async () =>
    new Response(JSON.stringify(toJsonSchema(await loadSchema(db())), null, 2) + "\n", {
      headers: { "Content-Type": "application/schema+json; charset=utf-8", "Content-Disposition": 'attachment; filename="chancela-schema.json"' },
    })));

  // The body is a file made by the export. Creates and changes keys, all or
  // nothing; it never removes one. `?dryRun=1` only answers what it would do.
  route("POST", "/api/admin/schema/import", admin(async ({ actor }, request) => {
    const body = await readObject(request);
    if (!body) return fail(422, "invalid_file");
    const defs = fromJsonSchema(body);
    if (!Array.isArray(defs)) return fail(422, defs.code, { key: defs.key, keyword: defs.keyword });
    const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";
    const result = await importSchema(db(), defs, (def, created) =>
      auditStatement(actor, created ? "schema.key_created" : "schema.key_updated", def.key, { definition: def, imported: true }), dryRun);
    return result.ok ? Response.json(result) : fail(409, result.code, { key: result.key, count: result.count, emails: result.emails });
  }));

  route("GET", "/api/admin/schema/:key/impact", admin(async (_call, _request, params) => {
    const impact = await keyImpact(db(), params.key);
    return impact.exists ? Response.json(impact) : fail(404, "key_not_found");
  }));

  // `?dryRun=1` answers what the change would do (or why it is refused) without writing.
  route("PUT", "/api/admin/schema/:key", admin(async ({ actor }, request, params) => {
    const body = await readObject(request);
    if (!body) return fail(400, "invalid_body");
    const def = parseDefinition(params.key, body);
    if (typeof def === "string") return fail(422, def);
    const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";
    const result = await updateKey(db(), def, auditStatement(actor, "schema.key_updated", def.key, { definition: def }), dryRun);
    if (result.ok) return Response.json(result);
    return fail(result.code === "key_not_found" ? 404 : 409, result.code, { count: result.count, emails: result.emails });
  }));

  route("DELETE", "/api/admin/schema/:key", admin(async ({ actor }, _request, params) => {
    const impact = await keyImpact(db(), params.key);
    if (!impact.exists) return fail(404, "key_not_found");
    await deleteKey(db(), params.key, auditStatement(actor, "schema.key_deleted", params.key, { users: impact.users, apps: impact.apps }));
    return Response.json(impact);
  }));

  // ---- Apps -----------------------------------------------------------------

  const appView = (app: AppRow, permissions: unknown[], origins: string[]) => ({
    id: app.id, name: app.name, keyPrefix: app.key_prefix, hasCredential: app.key_hash !== null,
    powers: { list: app.can_list === 1, create: app.can_create === 1, deactivate: app.can_deactivate === 1, delete: app.can_delete === 1 },
    allowTokens: app.allow_tokens === 1,
    permissions: Object.fromEntries(permissionsFromRows(permissions)), createdAt: app.created_at, rotatedAt: app.rotated_at,
    origins,
  });

  const appName = (value: unknown): string | null => {
    const name = typeof value === "string" ? value.trim() : "";
    return name.length >= 1 && name.length <= 60 ? name : null;
  };

  // `sso.origin` is the address the apps call: the public one when the
  // installation sets it, otherwise the one the panel is open at now.
  route("GET", "/api/admin/apps", admin(async (_call, request) => {
    const [apps, permissions, origins] = await db().batch([
      [`SELECT ${APP_COLUMNS} FROM apps ORDER BY name`],
      ["SELECT app_id, key, can_read, can_write FROM app_permissions"],
      ["SELECT app_id, origin FROM app_origins ORDER BY origin"],
    ]);
    const of = (app: AppRow) => origins.filter((row) => row.app_id === app.id).map((row) => row.origin as string);
    return Response.json({
      apps: (apps as AppRow[]).map((app) => appView(app, permissions.filter((row) => row.app_id === app.id), of(app))),
      sso: { origin: publicOrigin() ?? new URL(request.url).origin },
    });
  }));

  // The answer carries the credential in plain text: the only time it is ever shown.
  route("POST", "/api/admin/apps", admin(async ({ actor }, request) => {
    const name = appName((await readObject(request))?.name);
    if (!name) return fail(422, "invalid_name");
    const id = newAppId();
    const credential = await newCredential();
    try {
      await db().batch([
        ["INSERT INTO apps (id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?)", id, name, credential.hash, credential.prefix, Date.now()],
        auditStatement(actor, "app.created", name, { prefix: credential.prefix }),
      ]);
    } catch {
      return fail(409, "app_exists");
    }
    return Response.json({ id, credential: credential.plain }, { status: 201 });
  }));

  const findApp = async (id: string) => (await db().query<AppRow>(`SELECT ${APP_COLUMNS} FROM apps WHERE id = ?`, id))[0] ?? null;

  // Replaces the name, the four extra powers, the whole table of permissions
  // per key and the list of the app's sites, each only when sent.
  route("PATCH", "/api/admin/apps/:id", admin(async ({ actor }, request, params) => {
    const body = await readObject(request);
    if (!body) return fail(400, "invalid_body");
    const [app, schema] = await Promise.all([findApp(params.id), loadSchema(db())]);
    if (!app) return fail(404, "app_not_found");
    const statements: Statement[] = [];
    const detail: Record<string, unknown> = {};

    if (body.name !== undefined) {
      const name = appName(body.name);
      if (!name) return fail(422, "invalid_name");
      if (name !== app.name) {
        statements.push(["UPDATE apps SET name = ? WHERE id = ?", name, app.id]);
        detail.name = name;
      }
    }
    if (isObject(body.powers)) {
      const powers = body.powers;
      const wanted = { list: powers.list === true, create: powers.create === true, deactivate: powers.deactivate === true, delete: powers.delete === true };
      statements.push(["UPDATE apps SET can_list = ?, can_create = ?, can_deactivate = ?, can_delete = ? WHERE id = ?",
        wanted.list, wanted.create, wanted.deactivate, wanted.delete, app.id]);
      detail.powers = wanted;
    }
    if (typeof body.allowTokens === "boolean" && body.allowTokens !== (app.allow_tokens === 1)) {
      // Switching it off also revokes the tokens people already made for this app.
      statements.push(["UPDATE apps SET allow_tokens = ? WHERE id = ?", body.allowTokens, app.id]);
      if (!body.allowTokens) statements.push(["DELETE FROM api_tokens WHERE app_id = ?", app.id]);
      detail.allowTokens = body.allowTokens;
    }
    if (isObject(body.permissions)) {
      const granted: Record<string, { read: boolean; write: boolean }> = {};
      statements.push(["DELETE FROM app_permissions WHERE app_id = ?", app.id]);
      for (const [key, value] of Object.entries(body.permissions)) {
        if (!schema.has(key)) return fail(422, "unknown_prop", { key });
        const read = isObject(value) && value.read === true;
        const write = isObject(value) && value.write === true;
        if (!read && !write) continue;
        granted[key] = { read, write };
        statements.push(["INSERT INTO app_permissions (app_id, key, can_read, can_write) VALUES (?, ?, ?, ?)", app.id, key, read, write]);
      }
      detail.permissions = granted;
    }
    if (Array.isArray(body.origins)) {
      const origins = new Set<string>();
      for (const value of body.origins) {
        const origin = parseOrigin(value);
        if (!origin) return fail(422, "invalid_origin", { key: String(value).slice(0, 200) });
        origins.add(origin);
      }
      if (origins.size > MAX_ORIGINS) return fail(422, "too_many_origins");
      statements.push(["DELETE FROM app_origins WHERE app_id = ?", app.id]);
      for (const origin of origins) statements.push(["INSERT INTO app_origins (app_id, origin) VALUES (?, ?)", app.id, origin]);
      detail.origins = [...origins];
    }
    if (statements.length > 0) {
      try {
        await db().batch([...statements, auditStatement(actor, "app.updated", app.name, detail)]);
      } catch {
        return fail(409, "app_exists");
      }
    }
    return Response.json({ id: app.id });
  }));

  // Rotating replaces the credential (the old one stops working at once);
  // revoking leaves the app with none.
  route("POST", "/api/admin/apps/:id/rotate", admin(async ({ actor }, _request, params) => {
    const app = await findApp(params.id);
    if (!app) return fail(404, "app_not_found");
    const credential = await newCredential();
    await db().batch([
      ["UPDATE apps SET key_hash = ?, key_prefix = ?, rotated_at = ? WHERE id = ?", credential.hash, credential.prefix, Date.now(), app.id],
      auditStatement(actor, "app.credential_rotated", app.name, { prefix: credential.prefix }),
    ]);
    return Response.json({ id: app.id, credential: credential.plain });
  }));

  route("POST", "/api/admin/apps/:id/revoke", admin(async ({ actor }, _request, params) => {
    const app = await findApp(params.id);
    if (!app) return fail(404, "app_not_found");
    await db().batch([
      ["UPDATE apps SET key_hash = NULL, key_prefix = NULL, rotated_at = ? WHERE id = ?", Date.now(), app.id],
      auditStatement(actor, "app.credential_revoked", app.name),
    ]);
    return Response.json({ id: app.id });
  }));

  route("DELETE", "/api/admin/apps/:id", admin(async ({ actor }, _request, params) => {
    const app = await findApp(params.id);
    if (!app) return fail(404, "app_not_found");
    await db().batch([
      ["DELETE FROM app_permissions WHERE app_id = ?", app.id],
      ["DELETE FROM app_origins WHERE app_id = ?", app.id],
      ["DELETE FROM session_tokens WHERE app_id = ?", app.id],
      ["DELETE FROM login_codes WHERE app_id = ?", app.id],
      ["DELETE FROM api_tokens WHERE app_id = ?", app.id],
      ["DELETE FROM apps WHERE id = ?", app.id],
      auditStatement(actor, "app.deleted", app.name),
    ]);
    return Response.json({ id: app.id });
  }));

  // ---- Audit log (read only) --------------------------------------------------

  route("GET", "/api/admin/audit", admin(async (_call, request) => {
    const query = new URL(request.url).searchParams;
    return Response.json(await listAudit(db(), {
      actor: query.get("actor") ?? undefined, action: query.get("action") ?? undefined, target: query.get("target") ?? undefined,
      before: Number(query.get("before")) || undefined, limit: 50,
    }));
  }));
}
