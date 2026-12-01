import type { Database } from "../deps/databases.ts";
import type { Handler } from "../deps/server.ts";
import { apiError, authenticate, type AppRow, type Permissions } from "./apps.ts";
import { auditStatement, type Actor } from "./audit.ts";
import { defaultProps, planProps, propsStatements, type PropsError } from "./schema.ts";
import { clientAddress, isObject, normalizeEmail, readObject } from "./security.ts";
import { appCookie, checkSession, loginUrl, returnFor } from "./sso.ts";
import { checkApiToken, TOKEN_PATTERN } from "./tokens.ts";
import { DELETE_LIMIT, DELETE_WINDOW, hit, unhit } from "./throttle.ts";
import {
  createUserStatements, deleteUserStatements, isProtected, loadUser, propsFromRows, setActiveStatements,
  touchStatement, USER_COLUMNS, type UserRow,
} from "./users.ts";

// The API for the apps, under /api/v1/. It is not translated: every error has
// a fixed code in English (what the app should check) and a message in
// English for whoever is debugging.

type Route = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, handler: Handler) => void;
type Call = { app: AppRow; permissions: Permissions; actor: Actor };
type Power = "can_list" | "can_create" | "can_deactivate" | "can_delete";

const notFound = () => apiError(404, "user_not_found", "There is no user with this e-mail.");
const forbidden = (power: string) => apiError(403, "not_allowed", `This app is not allowed to ${power}.`);
const protectedUser = () => apiError(403, "user_protected", "This user cannot be changed by apps.");

/** What an app sees of a user: only the props it may read, and none of a deactivated user. */
function view(user: Pick<UserRow, "email" | "active">, props: Record<string, unknown>, permissions: Permissions) {
  const visible: Record<string, unknown> = {};
  if (user.active === 1) {
    for (const [key, value] of Object.entries(props)) if (permissions.get(key)?.read) visible[key] = value;
  }
  return { email: user.email, active: user.active === 1, props: visible };
}

function propsProblem(problem: PropsError): Response {
  const messages: Record<PropsError["code"], string> = {
    unknown_prop: "This prop does not exist.",
    invalid_value: "The value does not fit the schema of this prop.",
    required_prop: "This prop is required and cannot be removed.",
    missing_required: "A required prop without a default value was not given.",
    props_too_large: "The props of one user are limited to 64,000 characters.",
  };
  return apiError(422, problem.code, messages[problem.code], { ...(problem.key ? { key: problem.key } : {}), ...(problem.problem ? { reason: problem.problem } : {}) });
}

/** The first key the app sent that it may not write, as a 403; or null. */
function notWritable(changes: Record<string, unknown>, permissions: Permissions): Response | null {
  for (const key of Object.keys(changes)) {
    if (!permissions.get(key)?.write) return apiError(403, "prop_not_writable", `This app is not allowed to write the prop '${key}'.`, { key });
  }
  return null;
}

export function registerApi(route: Route, db: () => Database, rootEmail: () => string | null, publicOrigin: () => string | null) {
  /** Runs `handler` only for a valid credential (and, when asked, only for an app that holds `power`). */
  const api = (power: Power | null, doing: string, handler: (call: Call, request: Request, params: Record<string, string>) => Promise<Response>): Handler =>
    async (request, params) => {
      const found = await authenticate(db(), request);
      if (found instanceof Response) return found;
      if (power && found.app[power] !== 1) return forbidden(doing);
      return handler({ ...found, actor: { type: "app", id: found.app.name, ip: clientAddress(request) } }, request, params);
    };

  route("GET", "/api/v1/users", api("can_list", "list users", async ({ permissions }, request) => {
    const query = new URL(request.url).searchParams;
    const limit = Math.min(Math.max(Number(query.get("limit")) || 50, 1), 100);
    const rows = await db().query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE email > ? ORDER BY email LIMIT ?`, query.get("cursor") ?? "", limit + 1,
    );
    const page = rows.slice(0, limit);
    const props = new Map<string, unknown[]>();
    if (page.length > 0) {
      const stored = await db().query<{ email: string }>(
        "SELECT email, key, value FROM user_props WHERE email >= ? AND email <= ?", page[0].email, page[page.length - 1].email,
      );
      for (const row of stored) props.set(row.email, [...(props.get(row.email) ?? []), row]);
    }
    return Response.json({
      users: page.map((user) => view(user, propsFromRows(props.get(user.email) ?? []), permissions)),
      next_cursor: rows.length > limit ? page[page.length - 1].email : null,
    });
  }));

  route("POST", "/api/v1/users", api("can_create", "create users", async ({ permissions, actor }, request) => {
    const body = await readObject(request);
    if (!body) return apiError(400, "invalid_body", "Send a JSON object with 'email' and, optionally, 'props'.");
    const email = normalizeEmail(body.email);
    if (!email) return apiError(422, "invalid_email", "The e-mail is not valid.");
    const given = body.props ?? {};
    if (!isObject(given)) return apiError(400, "invalid_body", "'props' must be a JSON object.");
    const refused = notWritable(given, permissions);
    if (refused) return refused;

    // The app fills only the keys it may write; the others get the default of the schema.
    const { user, schema } = await loadUser(db(), email);
    if (user) return apiError(409, "user_exists", "A user with this e-mail already exists.");
    const plan = planProps(schema, defaultProps(schema), given);
    if (!plan.ok) return propsProblem(plan);
    try {
      // Apps only ever create common users, never administrators.
      await db().batch([...createUserStatements(email, false, plan.next), auditStatement(actor, "user.created", email, { props: plan.next })]);
    } catch {
      return apiError(409, "user_exists", "A user with this e-mail already exists.");
    }
    return Response.json(view({ email, active: 1 }, plan.next, permissions), { status: 201 });
  }));

  route("POST", "/api/v1/users/:email/deactivate", api("can_deactivate", "deactivate users", async ({ permissions, actor }, _request, params) => {
    const { user } = await loadUser(db(), normalizeEmail(params.email) ?? "");
    if (!user) return notFound();
    if (isProtected(user, rootEmail())) return protectedUser();
    if (user.active === 1) await db().batch([...setActiveStatements(user.email, false), auditStatement(actor, "user.deactivated", user.email)]);
    return Response.json(view({ email: user.email, active: 0 }, {}, permissions));
  }));

  route("GET", "/api/v1/users/:email", api(null, "", async ({ permissions }, _request, params) => {
    const { user, props } = await loadUser(db(), normalizeEmail(params.email) ?? "");
    return user ? Response.json(view(user, props, permissions)) : notFound();
  }));

  route("PATCH", "/api/v1/users/:email", api(null, "", async ({ permissions, actor }, request, params) => {
    const body = await readObject(request);
    if (!body || !isObject(body.props)) return apiError(400, "invalid_body", "Send a JSON object like { \"props\": { \"key\": value } }.");
    const refused = notWritable(body.props, permissions);
    if (refused) return refused;

    const { user, props, schema } = await loadUser(db(), normalizeEmail(params.email) ?? "");
    if (!user) return notFound();
    if (user.active !== 1) return apiError(409, "user_inactive", "This user is deactivated.");
    // All or nothing: one invalid key refuses the whole request.
    const plan = planProps(schema, props, body.props);
    if (!plan.ok) return propsProblem(plan);
    if (Object.keys(plan.changes).length > 0) {
      await db().batch([
        ...propsStatements(user.email, plan), touchStatement(user.email),
        auditStatement(actor, "user.props_changed", user.email, { changes: plan.changes }),
      ]);
    }
    return Response.json(view(user, plan.next, permissions));
  }));

  route("DELETE", "/api/v1/users/:email", api("can_delete", "remove users", async ({ app, actor }, _request, params) => {
    const { user } = await loadUser(db(), normalizeEmail(params.email) ?? "");
    if (!user) return notFound();
    if (isProtected(user, rootEmail())) return protectedUser();
    // A cap per hour, so a faulty app or a leaked credential cannot empty the directory at once.
    const bucket = `del:${app.id}`;
    if ((await hit(db(), bucket, DELETE_WINDOW)) > DELETE_LIMIT) {
      await unhit(db(), bucket, DELETE_WINDOW);
      return apiError(429, "delete_limit", `An app may remove at most ${DELETE_LIMIT} users per hour.`);
    }
    await db().batch([...deleteUserStatements(user.email), auditStatement(actor, "user.deleted", user.email)]);
    return Response.json({ email: user.email, deleted: true });
  }));

  // The whole sign-in for an app, in one call. It sends whatever token it has
  // (its own cookie, or the code that just arrived in the address) and where
  // the person is. The answer is who they are, or the
  // address to send them to so they sign in and come back. `next` is the one
  // field the app has to look at: where to send the person now, or null when
  // there is nothing to do; `set_cookie` comes with it when a code was traded.
  const resolve = api(null, "", async ({ app, permissions, actor }, request) => {
    const body = await readObject(request);
    if (!body) return apiError(400, "invalid_body", "Send a JSON object like { \"token\": \"…\", \"return_url\": \"https://…\" }.");
    const origins = await db().query<{ origin: string }>("SELECT origin FROM app_origins WHERE app_id = ?", app.id);
    // Without return_url the person lands on the front page of the app's first site.
    const { back, refused } = returnFor(body.return_url, origins.map((row) => row.origin));
    if (refused) return apiError(422, "return_url_not_allowed", "'return_url' must be an address on one of the sites registered for this app.");
    const login = back ? loginUrl(publicOrigin() ?? new URL(request.url).origin, app.id, back) : null;

    const token = typeof body.token === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(body.token) ? body.token : null;
    const found = token ? await checkSession(db(), token, app, permissions, rootEmail()) : null;
    if (!found) return Response.json({ valid: false, next: login, login_url: login });
    if (!found.token) return Response.json({ valid: true, next: null, ...found });
    // A code was traded for a token: the app stores the cookie and sends the person back to the same address, without the code.
    await db().query(...auditStatement(actor, "login.app_exchanged", found.email));
    return Response.json({ valid: true, next: back, set_cookie: appCookie(found.token, found.expires_at, Date.now(), back), ...found });
  });
  route("POST", "/api/v1/sessions/resolve", resolve);
  // The first name of the route, kept so apps that already use it go on working.
  route("POST", "/api/v1/sessions/check", resolve);

  // Who holds a personal API token made for this app: what the app asks when a
  // request arrives with a token instead of a browser cookie. Apart from
  // `sessions/resolve` on purpose: an API token never works as a sign-in cookie.
  route("POST", "/api/v1/tokens/resolve", api(null, "", async ({ app, permissions }, request) => {
    const body = await readObject(request);
    if (!body) return apiError(400, "invalid_body", "Send a JSON object like { \"token\": \"cht_…\" }.");
    const token = typeof body.token === "string" && TOKEN_PATTERN.test(body.token) ? body.token : null;
    const found = token ? await checkApiToken(db(), token, app, permissions, rootEmail()) : null;
    return Response.json(found ? { valid: true, ...found } : { valid: false });
  }));

}
