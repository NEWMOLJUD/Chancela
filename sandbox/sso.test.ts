import { DatabaseSync } from "node:sqlite";
import type { Database, Databases, SqlParam } from "../deps/databases.ts";
import type { Http } from "../deps/http.ts";
import type { Tests } from "../deps/testing.ts";
import type { AppRow } from "./apps.ts";
import { openDb } from "./db.ts";
import { finishGoogle } from "./google.ts";
import { endSession } from "./sessions.ts";
import {
  allowedReturn, checkSession, clearSharedCookies, looksPublicSuffix, parentDomains, parseOrigin, returnPath, SHARED_COOKIE, sharedCookieDomain,
} from "./sso.ts";
import { api, appLogin, basicSchema, CLIENT_ID, makeApp, ownOrigin, panel, ROOT, rootSession, scenario, signIn } from "./testkit.ts";

const PORTAL = "https://portal.example.com";
const check = (app: Parameters<typeof api>[0], credential: string, body: unknown) => api(app, credential, "POST", "/sessions/resolve", body);
/** What `sessions/resolve` answers for a token that opens nothing, when the app sent no `return_url`: the way to sign in, back to the app's front page. */
const signedOut = (body: any, origin: string, appId: string, front: string) => {
  if (body.valid !== false || body.next !== body.login_url || typeof body.next !== "string") return false;
  const login = new URL(body.next);
  return [login.origin, login.pathname, login.searchParams.get("app"), login.searchParams.get("return")].join(" ") === [origin, "/auth/app/start", appId, front].join(" ");
};

/**
 * Chancela's database in memory, for what the test runtime cannot show: it
 * answers at 127.0.0.1, which shares a cookie with nobody.
 */
function memoryDb(): Database {
  const sqlite = new DatabaseSync(":memory:");
  const run = (sql: string, params: SqlParam[]) =>
    sqlite.prepare(sql).all(...params.map((value) => (typeof value === "boolean" ? Number(value) : value))) as Record<string, never>[];
  const db: Database = {
    query: async (sql: string, ...params: SqlParam[]) => run(sql, params) as never,
    batch: async (statements) => statements.map(([sql, ...params]) => run(sql, params)),
  };
  const databases: Databases = { open: (_id, migrations) => { for (const migration of migrations) sqlite.exec(migration); return db; } };
  return openDb(databases);
}

export default function (tests: Tests) {
  const { test, assert } = tests;

  test("the shared cookie's domain is the part of the address the apps have in common, or none", () => {
    assert.equal(sharedCookieDomain("chancela.example.org", ["app.example.org"]), "example.org");
    assert.equal(sharedCookieDomain("chancela.example.org", ["portal.example.com"]), null, "another domain shares nothing");
    assert.equal(sharedCookieDomain("chancela.example.org", []), null);
    assert.equal(sharedCookieDomain("auth.id.example.org", ["app.id.example.org"]), "id.example.org", "as narrow as it can be");
    assert.equal(sharedCookieDomain("auth.id.example.org", ["app.id.example.org", "shop.example.org"]), "example.org", "wide enough for every app that shares one");
    assert.equal(sharedCookieDomain("chancela.example.org", ["chancela.example.org"]), "chancela.example.org");
    assert.equal(sharedCookieDomain("example.org", ["other.org"]), null, "one label in common is never enough");
    assert.equal(sharedCookieDomain("127.0.0.1", ["127.0.0.1"]), null, "an address is not a domain");
    assert.equal(sharedCookieDomain("10.0.0.1", ["9.0.0.1"]), null);
    assert.equal(sharedCookieDomain("localhost", ["localhost"]), null);

    assert.equal(parentDomains("auth.id.example.org"), ["auth.id.example.org", "id.example.org", "example.org"]);
    assert.equal(parentDomains("127.0.0.1"), []);
    assert.equal(clearSharedCookies("chancela.example.org").map((line) => /Domain=([^;]+)/.exec(line)?.[1]), ["chancela.example.org", "example.org"]);
    assert(clearSharedCookies("chancela.example.org").every((line) => line.startsWith(`${SHARED_COOKIE}=;`) && line.includes("Max-Age=0")));

    for (const domain of ["workers.dev", "team.workers.dev", "com.br", "co.uk", "pages.dev"]) assert(looksPublicSuffix(domain), domain);
    for (const domain of ["example.org", "id.example.com", "empresa.com.br"]) assert(!looksPublicSuffix(domain), domain);
  });

  test("an app's site must be a whole https address, and people only go back to one of them", () => {
    assert.equal(parseOrigin("https://app.example.org"), "https://app.example.org");
    assert.equal(parseOrigin("  https://App.Example.org/some/page?x=1 "), "https://app.example.org", "only the site is kept");
    assert.equal(parseOrigin("http://localhost:3000"), "http://localhost:3000", "plain http only on the developer's machine");
    for (const bad of ["http://app.example.org", "app.example.org", "javascript:alert(1)", "https://user:pw@app.example.org", "", 7, null]) {
      assert.equal(parseOrigin(bad), null, String(bad));
    }

    const origins = ["https://app.example.org"];
    assert.equal(allowedReturn("https://app.example.org/inbox?tab=2#top", origins), "https://app.example.org/inbox?tab=2");
    assert.equal(allowedReturn("https://app.example.org/inbox?chancela_code=old&tab=2", origins), "https://app.example.org/inbox?tab=2", "an old code is not carried along");
    for (const bad of ["https://app.example.org.evil.example/", "https://evil.example/?https://app.example.org", "https://app.example.org@evil.example/", "http://app.example.org/", "//app.example.org/", "/inbox", `https://app.example.org/${"a".repeat(1000)}`, undefined]) {
      assert.equal(allowedReturn(bad, origins), null, String(bad).slice(0, 60));
    }
  });

  test("the way back after signing in is only ever Chancela's own app sign-in route", () => {
    const withCookie = (value: string) => returnPath(new Request("https://chancela.test/", { headers: { Cookie: `__Host-chancela_return=${value}` } }));
    assert.equal(withCookie(encodeURIComponent("/auth/app/start?app=app_1&return=https%3A%2F%2Fa.example%2F")), "/auth/app/start?app=app_1&return=https%3A%2F%2Fa.example%2F");
    for (const forged of ["https://evil.example/", "//evil.example/auth/app/start?", "/auth/app/starting?x", "/admin/", "/auth/app/start", "%E0%A4%A"]) {
      assert.equal(withCookie(encodeURIComponent(forged) === forged ? forged : encodeURIComponent(forged)), null, forged);
    }
    assert.equal(withCookie("%E0%A4%A"), null, "a cookie that is not even text");
    assert.equal(returnPath(new Request("https://chancela.test/")), null);
  });

  scenario(tests, "an app on another domain: one call says who the person is, or where to send them", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { "billing.plan": "gold" } });
    const portal = await makeApp(app, root, "portal", { role: { read: true } }, {}, [PORTAL]);
    const origin = await ownOrigin(app);

    // 1. The app knows nobody yet: Chancela answers where to send the person.
    const unknown = await check(app, portal.credential, { token: null, return_url: `${PORTAL}/inbox?tab=2` });
    assert.equal([unknown.status, unknown.body.valid, unknown.body.set_cookie], [200, false, undefined]);
    assert.equal(unknown.body.next, unknown.body.login_url, "`next` is the one field to follow");
    const login = new URL(unknown.body.next);
    assert.equal([login.origin, login.pathname, login.searchParams.get("app"), login.searchParams.get("return")], [origin, "/auth/app/start", portal.id, `${PORTAL}/inbox?tab=2`]);

    // 2. The person, signed out, follows it: Google first, then back to the same place.
    const started = await app.fetch(login.pathname + login.search);
    assert.equal([started.status, started.headers.get("Location")], [302, "/auth/google/start?return=1"]);
    const carry = started.headers.getSetCookie().map((line) => line.split(";")[0]).find((pair) => pair.startsWith("__Host-chancela_return="));
    const ana = await signIn(app, google, "ana@example.org", {}, carry);
    assert.equal(ana.location, login.pathname + login.search, "after signing in, on to the app sign-in");
    assert.equal(ana.shared, null, "no app shares a domain with this address: no shared cookie");
    assert(ana.setCookies.some((line) => line.startsWith("__Host-chancela_return=;")), "the way back is forgotten");

    // 3. Signed in, they are sent to the app with a one-time code.
    const sent = await appLogin(app, ana.cookie, portal.id, `${PORTAL}/inbox?tab=2`);
    assert.equal(sent.status, 302);
    assert(sent.code && sent.location === `${PORTAL}/inbox?tab=2&chancela_code=${sent.code}`, "back where they were, with the code");
    assert(sent.code !== ana.cookie?.split("=")[1], "the code is not the panel's session");

    // 4. The same call trades the code for a token and says who it is.
    const first = await check(app, portal.credential, { token: sent.code, return_url: sent.location });
    assert.equal([first.status, first.body.valid, first.body.email, first.body.props], [200, true, "ana@example.org", { role: "user" }], "only the props this app may read");
    assert(typeof first.body.token === "string" && first.body.token !== sent.code && typeof first.body.expires_at === "number");
    assert.equal(first.body.next, `${PORTAL}/inbox?tab=2`, "back to the same address, without the code");
    const maxAge = Number(/Max-Age=(\d+)/.exec(first.body.set_cookie)?.[1]);
    assert.equal(first.body.set_cookie.replace(/Max-Age=\d+/, "Max-Age=N"), `chancela_app_session=${first.body.token}; Path=/; Max-Age=N; HttpOnly; SameSite=Lax; Secure`, "the cookie, ready to send");
    assert(maxAge > 43000 && maxAge <= 43200, `the cookie lasts as long as the session: ${maxAge}`);
    assert(signedOut((await check(app, portal.credential, { token: sent.code })).body, origin, portal.id, `${PORTAL}/`), "the code works once; with no return_url, the way back is the app's front page");

    // 5. From then on the app sends its token.
    const again = await check(app, portal.credential, { token: first.body.token, return_url: `${PORTAL}/inbox` });
    assert.equal(again.body, { valid: true, next: null, email: "ana@example.org", expires_at: first.body.expires_at, props: { role: "user" } });
    assert.equal((await api(app, portal.credential, "POST", "/sessions/check", { token: first.body.token })).body, again.body, "the first name of the route still works");

    // The token opens nothing in Chancela itself.
    assert.equal((await panel(app, `__Host-chancela_session=${first.body.token}`, "GET", "/api/admin/users")).status, 401);
    assert.equal((await app.fetch("/me", { headers: { Cookie: `__Host-chancela_session=${first.body.token}` } })).headers.get("Location"), "/login");

    const log = (await panel(app, root, "GET", "/api/admin/audit?action=login.app")).body.entries;
    assert.equal(log.map((entry: any) => [entry.action, entry.actorType, entry.actor, entry.target]), [
      ["login.app_exchanged", "app", "portal", "ana@example.org"], ["login.app_code", "user", "ana@example.org", "portal"],
    ]);
    const whole = JSON.stringify((await panel(app, root, "GET", "/api/admin/audit")).body);
    assert(!whole.includes(sent.code!) && !whole.includes(first.body.token), "no code or token in the log");
  });

  scenario(tests, "a code or token belongs to one app, and a wrong one is an ordinary answer", async (app, google) => {
    const root = await rootSession(app, google);
    const portal = await makeApp(app, root, "portal", {}, {}, [PORTAL]);
    const other = await makeApp(app, root, "other", {}, {}, ["https://other.example.com"]);

    const sent = await appLogin(app, root, portal.id, `${PORTAL}/`);
    assert.equal((await check(app, other.credential, { token: sent.code })).body.valid, false, "another app cannot use the code");
    const mine = await check(app, portal.credential, { token: sent.code });
    assert.equal([mine.body.valid, mine.body.email], [true, ROOT], "and trying did not spend it");
    assert.equal((await check(app, other.credential, { token: mine.body.token })).body.valid, false, "nor the token");

    const origin = await ownOrigin(app);
    for (const token of [undefined, null, "", "short", "x".repeat(43), 7, { a: 1 }, root.split("=")[1]]) {
      assert(signedOut((await check(app, portal.credential, { token })).body, origin, portal.id, `${PORTAL}/`), `token ${JSON.stringify(token)?.slice(0, 20)}`);
    }
    assert.equal((await check(app, "chk_" + "z".repeat(43), { token: mine.body.token })).status, 401, "without a credential, nothing");
    assert.equal((await api(app, portal.credential, "POST", "/sessions/resolve")).body.error.code, "invalid_body");

    for (const back of ["https://other.example.com/", "https://evil.example/", "/inbox", 7]) {
      const refused = await check(app, portal.credential, { token: mine.body.token, return_url: back });
      assert.equal([refused.status, refused.body.error.code], [422, "return_url_not_allowed"], `return_url ${back}`);
    }

    // On the developer's machine the cookie cannot be `Secure`, or the browser would drop it.
    const local = await makeApp(app, root, "local", {}, {}, ["http://localhost:3000"]);
    const atHome = await check(app, local.credential, { token: (await appLogin(app, root, local.id, "http://localhost:3000/x")).code, return_url: "http://localhost:3000/x" });
    assert.equal([atHome.body.next, atHome.body.set_cookie.includes("Secure"), atHome.body.set_cookie.includes("HttpOnly")], ["http://localhost:3000/x", false, true]);
  });

  scenario(tests, "the app sign-in never sends anyone to an address that is not registered", async (app, google) => {
    const root = await rootSession(app, google);
    const portal = await makeApp(app, root, "portal", {}, {}, [PORTAL]);
    for (const [appId, back, text] of [
      ["app_missing", `${PORTAL}/`, "not registered"], [portal.id, "https://evil.example/", "not registered for it"],
      [portal.id, `${PORTAL}.evil.example/`, "not registered for it"],
    ]) {
      for (const cookie of [root, null]) {
        const response = await app.fetch(`/auth/app/start?${new URLSearchParams({ app: appId, return: back })}`, { headers: { "Accept-Language": "en", ...(cookie ? { Cookie: cookie } : {}) } });
        assert.equal([response.status, response.headers.get("Location")], [400, null], `${appId} ${back}`);
        assert((await response.text()).includes(text));
      }
    }

    // Without `return`, the person lands on the front page of the app's first site.
    const bare = await app.fetch(`/auth/app/start?app=${portal.id}`, { headers: { Cookie: root } });
    assert.equal([bare.status, bare.headers.get("Location")?.split("?chancela_code=")[0]], [302, `${PORTAL}/`]);

    // A forged way back is ignored: the sign-in ends at the start, as always.
    for (const forged of ["https://evil.example/", "//evil.example/", "/auth/app/startx?return=https://evil.example/"]) {
      const signed = await signIn(app, google, ROOT, {}, `__Host-chancela_return=${encodeURIComponent(forged)}`);
      assert.equal(signed.location, "/", forged);
    }
    // And a sign-in begun at the login page forgets a way back left behind.
    const start = await app.fetch("/auth/google/start");
    assert(start.headers.getSetCookie().some((line) => line.startsWith("__Host-chancela_return=;")));
  });

  scenario(tests, "signing out, deactivating or deleting the user ends what the apps were given, at once", async (app, google) => {
    const root = await rootSession(app, google);
    const portal = await makeApp(app, root, "portal", {}, {}, [PORTAL]);
    for (const email of ["ana@example.org", "bia@example.org", "caio@example.org"]) await panel(app, root, "POST", "/api/admin/users", { email });
    const tokenOf = async (email: string) => {
      const { cookie } = await signIn(app, google, email);
      const sent = await appLogin(app, cookie, portal.id, `${PORTAL}/`);
      const answer = await check(app, portal.credential, { token: sent.code });
      assert.equal(answer.body.email, email);
      return { cookie, token: answer.body.token as string };
    };
    const valid = async (token: string) => (await check(app, portal.credential, { token })).body.valid;

    const ana = await tokenOf("ana@example.org");
    const pending = await appLogin(app, ana.cookie, portal.id, `${PORTAL}/`);
    const signedOut = await panel(app, ana.cookie, "POST", "/auth/logout");
    assert.equal(signedOut.status, 204);
    assert.equal(await valid(ana.token), false, "signed out");
    assert.equal(await valid(pending.code!), false, "a code not yet used dies too");

    const bia = await tokenOf("bia@example.org");
    await panel(app, root, "PATCH", "/api/admin/users/bia@example.org", { active: false });
    assert.equal(await valid(bia.token), false, "deactivated");
    await panel(app, root, "PATCH", "/api/admin/users/bia@example.org", { active: true });
    assert.equal(await valid(bia.token), false, "and reactivating does not bring it back");

    const caio = await tokenOf("caio@example.org");
    assert.equal(await valid(caio.token), true);
    await panel(app, root, "DELETE", "/api/admin/users/caio@example.org");
    assert.equal(await valid(caio.token), false, "deleted");

    const mine = await tokenOf(ROOT);
    await app.runCron("2020-01-01T03:00:00Z");
    assert.equal(await valid(mine.token), true, "the daily cleanup keeps what is valid");
    await app.runCron("2099-01-01T03:00:00Z");
    assert.equal(await valid(mine.token), false, "and removes what hung from an expired session");
  });

  scenario(tests, "an app's sites are saved, checked and removed with the app", async (app, google) => {
    const root = await rootSession(app, google);
    const portal = await makeApp(app, root, "portal");
    const path = `/api/admin/apps/${portal.id}`;
    const listed = async () => (await panel(app, root, "GET", "/api/admin/apps")).body;

    assert.equal((await listed()).apps[0].origins, []);
    assert.equal((await check(app, portal.credential, { return_url: `${PORTAL}/` })).status, 422, "no site registered: nowhere to go back to");
    assert.equal((await check(app, portal.credential, {})).body, { valid: false, next: null, login_url: null }, "and no default either");
    assert.equal((await panel(app, root, "PATCH", path, { origins: [`${PORTAL}/some/page`, "http://localhost:3000", PORTAL] })).status, 200);
    const now = await listed();
    assert.equal([now.apps[0].origins, now.apps[0].sharedCookie], [["http://localhost:3000", PORTAL], false], "stored as sites, once each");
    assert.equal([now.sso.cookieName, now.sso.cookieDomain, now.sso.suspicious, now.sso.origin], [SHARED_COOKIE, null, false, await ownOrigin(app)]);

    const bad = await panel(app, root, "PATCH", path, { origins: ["http://portal.example.com"] });
    assert.equal([bad.status, bad.body.error, bad.body.key], [422, "invalid_origin", "http://portal.example.com"]);
    const many = await panel(app, root, "PATCH", path, { origins: Array.from({ length: 11 }, (_item, index) => `https://s${index}.example.com`) });
    assert.equal([many.status, many.body.error], [422, "too_many_origins"]);
    assert.equal((await listed()).apps[0].origins.length, 2, "a refused change writes nothing");
    await panel(app, root, "PATCH", path, { name: "portal 2" });
    assert.equal((await listed()).apps[0].origins.length, 2, "changing something else keeps them");

    const audit = (await panel(app, root, "GET", "/api/admin/audit?action=app.updated")).body.entries;
    assert(audit.some((entry: any) => JSON.stringify(entry.detail.origins) === JSON.stringify(["https://portal.example.com", "http://localhost:3000"])), "the change is in the log");

    const sent = await appLogin(app, root, portal.id, `${PORTAL}/`);
    assert(sent.code);
    assert.equal((await panel(app, root, "DELETE", path)).status, 200);
    assert.equal((await appLogin(app, root, portal.id, `${PORTAL}/`)).status, 400, "the app is gone, and its sites with it");
    const again = await makeApp(app, root, "portal", {}, {}, []);
    assert.equal((await check(app, again.credential, { token: sent.code })).body.valid, false);
  });

  scenario(tests, "one person can be sent to the apps only so many times in ten minutes", async (app, google) => {
    const root = await rootSession(app, google);
    const portal = await makeApp(app, root, "portal", {}, {}, [PORTAL]);
    for (let index = 0; index < 30; index++) assert.equal((await appLogin(app, root, portal.id, `${PORTAL}/`)).status, 302);
    const over = await appLogin(app, root, portal.id, `${PORTAL}/`);
    assert.equal([over.status, over.location], [429, null]);
  });

  // The test runtime answers at 127.0.0.1, where no cookie can be shared, so
  // the shared cookie is followed here on the same functions and a real
  // SQLite database, with Chancela at an address of its own.
  test("an app on the same domain: signing in sets the shared cookie, any app may check it, signing out ends it", async () => {
    const db = memoryDb();
    const now = Date.now();
    await db.batch([
      ["INSERT INTO apps (id, name, key_hash, created_at) VALUES ('app_site', 'site', 'h1', ?)", now],
      ["INSERT INTO apps (id, name, key_hash, created_at) VALUES ('app_far', 'far', 'h2', ?)", now],
      ["INSERT INTO app_origins (app_id, origin) VALUES ('app_site', 'https://site.example.org')"],
      ["INSERT INTO app_origins (app_id, origin) VALUES ('app_far', 'https://portal.example.com')"],
      ["INSERT INTO users (email, created_at, updated_at) VALUES ('ana@example.org', ?, ?)", now, now],
      ["INSERT INTO user_props (email, key, value) VALUES ('ana@example.org', 'role', '\"user\"')"],
      ["INSERT INTO user_props (email, key, value) VALUES ('ana@example.org', 'billing.plan', '\"gold\"')"],
    ]);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = { iss: "https://accounts.google.com", aud: CLIENT_ID, exp: Math.floor(now / 1000) + 300, nonce: "nonce", sub: "sub-ana", email: "ana@example.org", email_verified: true };
    const http: Http = { fetch: async () => Response.json({ id_token: `${encode({})}.${encode(claims)}.signature` }) };
    const config = { ok: true as const, clientId: CLIENT_ID, clientSecret: "secret", rootEmail: ROOT };
    const signInAt = (host: string) => finishGoogle(
      new Request(`https://${host}/auth/google/callback?code=c&state=state`, { headers: { Cookie: "__Host-chancela_oauth=state.nonce.verifier" } }), config, db, http,
    );

    const answer = await signInAt("chancela.example.org");
    assert.equal([answer.status, answer.headers.get("Location")], [302, "/"]);
    const lines = answer.headers.getSetCookie();
    const session = lines.find((line) => line.startsWith("__Host-chancela_session="))!;
    const shared = lines.find((line) => line.startsWith(`${SHARED_COOKIE}=`))!;
    assert(shared, "the shared cookie is set");
    assert.equal(shared.split("; ").slice(1), ["Path=/", "Max-Age=43200", "Secure", "SameSite=Lax", "HttpOnly", "Domain=example.org"]);
    assert(!session.includes("Domain="), "the panel's own cookie stays on Chancela's address alone");
    const token = shared.split(";")[0].split("=")[1];
    assert(token !== session.split(";")[0].split("=")[1], "and it is another token");

    const appRow = (id: string) => ({ id, name: id }) as AppRow;
    const readsRole = new Map([["role", { read: true, write: false }]]);
    const seen = await checkSession(db, token, appRow("app_site"), readsRole, ROOT);
    assert.equal([seen?.email, seen?.props, seen?.token], ["ana@example.org", { role: "user" }, undefined], "who it is, with the props the app may read, and nothing to store");
    assert.equal((await checkSession(db, token, appRow("app_far"), new Map(), ROOT))?.props, {}, "any registered app may check it, each with its own permissions");
    assert.equal(await checkSession(db, session.split(";")[0].split("=")[1], appRow("app_site"), readsRole, ROOT), null, "the panel's token is not accepted from an app");
    assert.equal(await checkSession(db, "x".repeat(43), appRow("app_site"), readsRole, ROOT), null);

    // A code past its minute is refused; one in time works, once.
    const [{ session_hash: sessionHash }] = await db.query<{ session_hash: string }>("SELECT session_hash FROM session_tokens");
    const { sha256Hex } = await import("./security.ts");
    await db.batch([
      ["INSERT INTO login_codes (code_hash, session_hash, app_id, expires_at) VALUES (?, ?, 'app_far', ?)", await sha256Hex("late".repeat(11)), sessionHash, now - 1],
      ["INSERT INTO login_codes (code_hash, session_hash, app_id, expires_at) VALUES (?, ?, 'app_far', ?)", await sha256Hex("good".repeat(11)), sessionHash, now + 60_000],
    ]);
    assert.equal(await checkSession(db, "late".repeat(11), appRow("app_far"), new Map(), ROOT), null, "an expired code");
    const traded = await checkSession(db, "good".repeat(11), appRow("app_far"), new Map(), ROOT);
    assert(traded?.token && traded.email === "ana@example.org");
    assert.equal(await checkSession(db, "good".repeat(11), appRow("app_far"), new Map(), ROOT), null);

    // A user who stops being active is refused at the next check, whatever the session says.
    await db.query("UPDATE users SET active = 0 WHERE email = 'ana@example.org'");
    assert.equal(await checkSession(db, token, appRow("app_site"), readsRole, ROOT), null);
    await db.query("UPDATE users SET active = 1 WHERE email = 'ana@example.org'");
    assert((await checkSession(db, token, appRow("app_site"), readsRole, ROOT)) !== null);

    await endSession(db, new Request("https://chancela.example.org/", { headers: { Cookie: session.split(";")[0] } }));
    assert.equal(await checkSession(db, token, appRow("app_site"), readsRole, ROOT), null, "signed out: the shared token is dead");
    assert.equal(await checkSession(db, traded!.token!, appRow("app_far"), new Map(), ROOT), null, "and so is the app's");
    assert.equal((await db.query("SELECT 1 FROM session_tokens")).length, 0);

    // Where no app shares the domain, no shared cookie is set.
    const elsewhere = await signInAt("chancela.another.net");
    assert(!elsewhere.headers.getSetCookie().some((line) => line.startsWith(`${SHARED_COOKIE}=`)));
  });
}
