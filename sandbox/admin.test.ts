import type { Tests } from "../deps/testing.ts";
import { checkValue, parseDefinition, planProps, type KeyDef, type Schema } from "./schema.ts";
import { basicSchema, makeApp, panel, ROOT, rootSession, scenario, signIn } from "./testkit.ts";

export default function (tests: Tests) {
  const { test, assert } = tests;
  const key = (input: Record<string, unknown>) => parseDefinition(input.key, input) as KeyDef;

  test("values are checked against the type, the allowed list and the length", () => {
    const role = key({ key: "role", type: "string", allowed: ["user", "administrator"] });
    assert.equal(checkValue(role, "user"), null);
    assert.equal(checkValue(role, "owner"), "not_allowed");
    assert.equal(checkValue(role, 1), "wrong_type");
    assert.equal(checkValue(key({ key: "nick", type: "string", maxLength: 3 }), "abcd"), "too_long");
    assert.equal(checkValue(key({ key: "age", type: "integer" }), 1.5), "wrong_type");
    assert.equal(checkValue(key({ key: "age", type: "integer" }), 42), null);
    assert.equal(checkValue(key({ key: "score", type: "number" }), 1.5), null);
    assert.equal(checkValue(key({ key: "score", type: "number" }), "1.5"), "wrong_type");
    assert.equal(checkValue(key({ key: "vip", type: "boolean" }), "true"), "wrong_type");
    assert.equal(checkValue(key({ key: "tags", type: "string[]", allowed: ["a", "b"] }), ["a", "b"]), null);
    assert.equal(checkValue(key({ key: "tags", type: "string[]", allowed: ["a", "b"] }), ["a", "c"]), "not_allowed");
    assert.equal(checkValue(key({ key: "tags", type: "string[]" }), "a"), "wrong_type");
  });

  test("a key definition is validated", () => {
    assert.equal(parseDefinition("1bad", { type: "string" }), "invalid_key_name");
    assert.equal(parseDefinition("has space", { type: "string" }), "invalid_key_name");
    assert.equal(parseDefinition("trailing.", { type: "string" }), "invalid_key_name");
    assert.equal(typeof parseDefinition("backoffice.user-type_2", { type: "string" }), "object", "dots, dashes and underscores are part of the name");
    assert.equal(parseDefinition("k", { type: "object" }), "invalid_type");
    assert.equal(parseDefinition("k", { type: "integer", allowed: ["1"] }), "invalid_allowed");
    assert.equal(parseDefinition("k", { type: "string", allowed: ["a"], default: "b" }), "invalid_default");
    assert.equal(parseDefinition("k", { type: "boolean", default: "yes" }), "invalid_default");
  });

  test("props: unknown keys are refused, null removes, and the size is limited", () => {
    const schema: Schema = new Map([key({ key: "role", type: "string", required: true }), key({ key: "bio", type: "string", maxLength: 4000 }), key({ key: "tags", type: "string[]" })].map((def) => [def.key, def]));
    assert.equal(planProps(schema, { role: "user" }, { other: 1 }), { ok: false, code: "unknown_prop", key: "other" });
    assert.equal(planProps(schema, { role: "user" }, { role: null }), { ok: false, code: "required_prop", key: "role" });
    assert.equal(planProps(schema, {}, { bio: "x" }), { ok: false, code: "missing_required", key: "role" });
    assert.equal(planProps(schema, { role: "user", bio: "x" }, { bio: null, role: "user" }), { ok: true, next: { role: "user" }, changes: { bio: { from: "x", to: null } } });
    const big = Array.from({ length: 20 }, (_, index) => `${index}`.padEnd(3999, "x"));
    assert.equal(planProps(schema, { role: "user" }, { tags: big }), { ok: false, code: "props_too_large" });
  });

  scenario(tests, "an administrator creates, edits, deactivates and deletes users", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);

    assert.equal((await panel(app, root, "POST", "/api/admin/users", { email: "not-an-email" })).status, 422);
    assert.equal((await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { role: "owner" } })).body, { error: "invalid_value", key: "role", problem: "not_allowed" });
    assert.equal((await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { unknown: 1 } })).body.error, "unknown_prop");
    assert.equal((await panel(app, root, "POST", "/api/admin/users", { email: " Ana@Example.org ", props: { "billing.plan": "pro" } })).status, 201);
    assert.equal((await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" })).body.error, "user_exists");

    let ana = (await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body;
    assert.equal([ana.email, ana.isAdmin, ana.active, ana.root], ["ana@example.org", false, true, null]);
    assert.equal(ana.props, { role: "user", "billing.plan": "pro" }, "the required key got its default");

    assert.equal((await panel(app, root, "PATCH", "/api/admin/users/ana@example.org", { props: { role: "administrator", "billing.plan": null } })).status, 200);
    assert.equal((await panel(app, root, "PATCH", "/api/admin/users/ana@example.org", { props: { role: null } })).body.error, "required_prop");
    await panel(app, root, "PATCH", "/api/admin/users/ana@example.org", { active: false });
    ana = (await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body;
    assert.equal([ana.active, ana.props], [false, { role: "administrator" }], "deactivating keeps the props");
    await panel(app, root, "PATCH", "/api/admin/users/ana@example.org", { active: true });

    await panel(app, root, "POST", "/api/admin/users", { email: "bob@example.org" });
    const found = (await panel(app, root, "GET", "/api/admin/users?q=BOB")).body;
    assert.equal(found.users.map((user: any) => user.email), ["bob@example.org"]);
    assert.equal((await panel(app, root, "GET", "/api/admin/users?q=%25")).body.users, [], "a search is text, not a pattern");

    assert.equal((await panel(app, root, "DELETE", "/api/admin/users/ana@example.org")).status, 200);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).status, 404);
  });

  scenario(tests, "the root cannot be deleted, deactivated or demoted; nobody removes themself", async (app, google) => {
    const root = await rootSession(app, google);
    assert.equal((await panel(app, root, "DELETE", `/api/admin/users/${ROOT}`)).body.error, "root_protected");
    assert.equal((await panel(app, root, "PATCH", `/api/admin/users/${ROOT}`, { active: false })).body.error, "root_protected");

    await panel(app, root, "POST", "/api/admin/users", { email: "admin@example.org", isAdmin: true });
    const admin = (await signIn(app, google, "admin@example.org")).cookie;
    assert.equal((await panel(app, admin, "DELETE", `/api/admin/users/${ROOT}`)).body.error, "root_protected", "not even another administrator");
    assert.equal((await panel(app, admin, "PATCH", `/api/admin/users/${ROOT}`, { active: false })).body.error, "root_protected");
    assert.equal((await panel(app, admin, "PATCH", `/api/admin/users/${ROOT}`, { convertRoot: true })).body.error, "not_stale_root");
    assert.equal((await panel(app, admin, "PATCH", "/api/admin/users/admin@example.org", { isAdmin: false })).body.error, "cannot_change_self");
    assert.equal((await panel(app, admin, "DELETE", "/api/admin/users/admin@example.org")).body.error, "cannot_change_self");
    assert.equal((await panel(app, root, "GET", "/api/admin/users")).body.users.length, 2, "everybody is still there");

    // An administrator has the same powers as the root over users, schema and apps.
    assert.equal((await panel(app, admin, "POST", "/api/admin/schema", { key: "team", type: "string" })).status, 201);
    assert.equal((await panel(app, admin, "POST", "/api/admin/apps", { name: "portal" })).status, 201);
    assert.equal((await panel(app, admin, "POST", "/api/admin/users", { email: "other@example.org", isAdmin: true })).status, 201);
  });

  scenario(tests, "a new required key needs a default, which is written to every user", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    assert.equal((await panel(app, root, "POST", "/api/admin/schema", { key: "role", type: "string", required: true })).body.error, "required_needs_default");
    const made = await panel(app, root, "POST", "/api/admin/schema", { key: "role", type: "string", required: true, default: "user" });
    assert.equal([made.status, made.body.filled], [201, 2]);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.props, { role: "user" });
    assert.equal((await panel(app, root, "GET", `/api/admin/users/${ROOT}`)).body.props, { role: "user" });
    assert.equal((await panel(app, root, "POST", "/api/admin/schema", { key: "role", type: "string" })).body.error, "key_exists");
  });

  scenario(tests, "a schema change is refused while a user would become invalid", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/schema", { key: "level", type: "string" });
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { level: "gold" } });
    await panel(app, root, "POST", "/api/admin/users", { email: "bob@example.org", props: { level: "silver" } });
    await panel(app, root, "POST", "/api/admin/users", { email: "cid@example.org" });

    const narrowed = await panel(app, root, "PUT", "/api/admin/schema/level", { type: "string", allowed: ["gold"] });
    assert.equal([narrowed.status, narrowed.body], [409, { error: "users_would_be_invalid", count: 1, emails: ["bob@example.org"] }]);
    assert.equal((await panel(app, root, "PUT", "/api/admin/schema/level", { type: "integer" })).body.count, 2, "changing the type");
    assert.equal((await panel(app, root, "PUT", "/api/admin/schema/level", { type: "string", required: true })).body, { error: "required_needs_default", count: 2 });
    assert.equal((await panel(app, root, "GET", "/api/admin/schema")).body.keys[0].allowed, null, "nothing was changed");

    const preview = await panel(app, root, "PUT", "/api/admin/schema/level?dryRun=1", { type: "string", required: true, default: "bronze" });
    assert.equal(preview.body, { ok: true, filled: 2 }, "the panel can ask first who would be affected");
    assert.equal((await panel(app, root, "GET", "/api/admin/users/cid@example.org")).body.props, {}, "a dry run writes nothing");

    await panel(app, root, "PATCH", "/api/admin/users/bob@example.org", { props: { level: "gold" } });
    assert.equal((await panel(app, root, "PUT", "/api/admin/schema/level", { type: "string", allowed: ["gold", "bronze"], required: true, default: "bronze" })).status, 200);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/cid@example.org")).body.props, { level: "bronze" });
    assert.equal((await panel(app, root, "PUT", "/api/admin/schema/missing", { type: "string" })).status, 404);
  });

  scenario(tests, "removing a key erases its values and the apps' permissions on it", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { "billing.plan": "pro" } });
    const backoffice = await makeApp(app, root, "backoffice", { "billing.plan": { read: true }, role: { read: true } });

    assert.equal((await panel(app, root, "GET", "/api/admin/schema/billing.plan/impact")).body, { exists: true, users: 1, apps: 1 });
    assert.equal((await panel(app, root, "DELETE", "/api/admin/schema/billing.plan")).status, 200);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.props, { role: "user" });
    const [listed] = (await panel(app, root, "GET", "/api/admin/apps")).body.apps;
    assert.equal([listed.id, listed.permissions], [backoffice.id, { role: { read: true, write: false } }]);
    assert.equal((await panel(app, root, "DELETE", "/api/admin/schema/billing.plan")).status, 404);
  });

  scenario(tests, "an app starts with nothing allowed, and its credential is shown only once", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    const created = await panel(app, root, "POST", "/api/admin/apps", { name: "backoffice" });
    assert(/^chk_[A-Za-z0-9_-]{43}$/.test(created.body.credential), "a long random credential");
    assert.equal((await panel(app, root, "POST", "/api/admin/apps", { name: "backoffice" })).body.error, "app_exists");
    assert.equal((await panel(app, root, "POST", "/api/admin/apps", { name: " " })).body.error, "invalid_name");

    const listing = await panel(app, root, "GET", "/api/admin/apps");
    const [listed] = listing.body.apps;
    assert.equal(listed.powers, { list: false, create: false, deactivate: false, delete: false }, "the four powers come unticked");
    assert.equal(listed.permissions, {}, "no prop is readable or writable");
    assert.equal(listed.keyPrefix, created.body.credential.slice(0, 10));
    assert(!JSON.stringify(listing.body).includes(created.body.credential), "the credential is never shown again");

    assert.equal((await panel(app, root, "PATCH", `/api/admin/apps/${listed.id}`, { permissions: { nope: { read: true } } })).body.error, "unknown_prop");
    await panel(app, root, "PATCH", `/api/admin/apps/${listed.id}`, { permissions: { role: { read: true }, "backoffice.usertype": { read: true, write: true }, "billing.plan": {} }, powers: { list: true } });
    const [changed] = (await panel(app, root, "GET", "/api/admin/apps")).body.apps;
    assert.equal(changed.permissions, { role: { read: true, write: false }, "backoffice.usertype": { read: true, write: true } });
    assert.equal(changed.powers, { list: true, create: false, deactivate: false, delete: false });

    assert.equal((await panel(app, root, "DELETE", `/api/admin/apps/${listed.id}`)).status, 200);
    assert.equal((await panel(app, root, "GET", "/api/admin/apps")).body.apps, []);
  });
}
