import type { Tests } from "../deps/testing.ts";
import { api, basicSchema, makeApp, panel, ROOT, rootSession, scenario } from "./testkit.ts";

export default function (tests: Tests) {
  const { assert } = tests;

  scenario(tests, "an app reads only the props it may read, and a 404 for an unknown e-mail", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { "backoffice.usertype": "clerk", "billing.plan": "pro" } });
    const backoffice = await makeApp(app, root, "backoffice", { role: { read: true }, "backoffice.usertype": { read: true, write: true } });

    const ana = await api(app, backoffice.credential, "GET", "/users/Ana%40Example.org");
    assert.equal([ana.status, ana.body], [200, { email: "ana@example.org", active: true, props: { role: "user", "backoffice.usertype": "clerk" } }], "billing.plan does not exist for this app");
    assert.equal((await api(app, backoffice.credential, "GET", "/users/nobody@example.org")).body.error.code, "user_not_found");
    assert.equal((await api(app, backoffice.credential, "GET", "/users/not-an-email")).status, 404);
    assert.equal((await api(app, backoffice.credential, "GET", "/nothing")).status, 404);

    const empty = await makeApp(app, root, "empty");
    assert.equal((await api(app, empty.credential, "GET", "/users/ana@example.org")).body, { email: "ana@example.org", active: true, props: {} }, "an app with no permission sees no prop");
  });

  scenario(tests, "an app writes only where allowed, through the schema, all or nothing", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/schema", { key: "backoffice.level", type: "integer" });
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { "billing.plan": "pro" } });
    const backoffice = await makeApp(app, root, "backoffice", {
      role: { read: true }, "backoffice.usertype": { read: true, write: true }, "backoffice.level": { write: true },
    });
    const patch = (props: unknown) => api(app, backoffice.credential, "PATCH", "/users/ana@example.org", { props });
    const stored = async () => (await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.props;

    const readOnly = await patch({ role: "administrator" });
    assert.equal([readOnly.status, readOnly.body.error.code, readOnly.body.error.key], [403, "prop_not_writable", "role"], "it reads role but cannot change it");
    const hidden = await patch({ "billing.plan": "free" });
    assert.equal([hidden.status, hidden.body.error.key], [403, "billing.plan"]);
    assert.equal((await patch({ "does.not.exist": 1 })).status, 403, "an unknown key looks the same as a forbidden one");

    const mixed = await patch({ "backoffice.usertype": "manager", role: "administrator" });
    assert.equal(mixed.status, 403);
    const invalid = await patch({ "backoffice.usertype": "manager", "backoffice.level": "high" });
    assert.equal([invalid.status, invalid.body.error.code, invalid.body.error.key], [422, "invalid_value", "backoffice.level"], "a write still goes through the schema");
    assert.equal(await stored(), { role: "user", "billing.plan": "pro" }, "all or nothing: nothing was written");

    const done = await patch({ "backoffice.usertype": "manager", "backoffice.level": 3 });
    assert.equal([done.status, done.body.props], [200, { role: "user", "backoffice.usertype": "manager" }], "the answer has only what the app may read (level is write-only)");
    assert.equal(await stored(), { role: "user", "billing.plan": "pro", "backoffice.usertype": "manager", "backoffice.level": 3 });
    assert.equal((await patch({ "backoffice.usertype": null })).body.props, { role: "user" }, "null removes an optional key");
    assert.equal((await api(app, backoffice.credential, "PATCH", "/users/ana@example.org", { role: "x" })).status, 400);
    assert.equal((await api(app, backoffice.credential, "PATCH", "/users/nobody@example.org", { props: {} })).status, 404);
  });

  scenario(tests, "two apps writing different keys at the same time do not undo each other", async (app, google) => {
    const root = await rootSession(app, google);
    for (const key of ["a.x", "a.y", "b.x", "b.y"]) await panel(app, root, "POST", "/api/admin/schema", { key, type: "integer" });
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    const first = await makeApp(app, root, "first", { "a.x": { write: true }, "a.y": { write: true } });
    const second = await makeApp(app, root, "second", { "b.x": { write: true }, "b.y": { write: true } });

    const writes = [];
    for (let round = 1; round <= 5; round++) {
      writes.push(api(app, first.credential, "PATCH", "/users/ana@example.org", { props: { "a.x": round, "a.y": round } }));
      writes.push(api(app, second.credential, "PATCH", "/users/ana@example.org", { props: { "b.x": round, "b.y": round } }));
    }
    for (const answer of await Promise.all(writes)) assert.equal(answer.status, 200);
    const props = (await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.props;
    assert.equal(Object.keys(props).sort(), ["a.x", "a.y", "b.x", "b.y"], "the four keys are there");
    assert.equal([props["a.x"], props["b.x"]], [props["a.y"], props["b.y"]], "and each app's pair was written together");
  });

  scenario(tests, "a wrong, revoked or rotated credential is refused", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    const backoffice = await makeApp(app, root, "backoffice");
    const read = (credential: string) => api(app, credential, "GET", "/users/ana@example.org");

    assert.equal((await read(backoffice.credential)).status, 200);
    assert.equal((await read("chk_" + "x".repeat(43))).body.error.code, "unauthorized");
    assert.equal((await app.fetch("/api/v1/users/ana@example.org")).status, 401, "no credential at all");

    const rotated = await panel(app, root, "POST", `/api/admin/apps/${backoffice.id}/rotate`);
    assert.equal((await read(backoffice.credential)).status, 401, "the old credential stops at once");
    assert.equal((await read(rotated.body.credential)).status, 200);

    await panel(app, root, "POST", `/api/admin/apps/${backoffice.id}/revoke`);
    assert.equal((await read(rotated.body.credential)).status, 401, "revoked");
    assert.equal((await panel(app, root, "GET", "/api/admin/apps")).body.apps[0].hasCredential, false);
  });

  scenario(tests, "repeated wrong credentials from one address are slowed down", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    const backoffice = await makeApp(app, root, "backoffice");
    const guess = (address: string) => api(app, "chk_" + "y".repeat(43), "GET", "/users/ana@example.org", undefined, address);

    for (let attempt = 0; attempt < 20; attempt++) assert.equal((await guess("198.51.100.9")).status, 401);
    assert.equal((await guess("198.51.100.9")).body.error.code, "too_many_attempts");
    assert.equal((await api(app, backoffice.credential, "GET", "/users/ana@example.org", undefined, "198.51.100.9")).status, 429, "that address is refused whatever it sends");
    assert.equal((await api(app, backoffice.credential, "GET", "/users/ana@example.org")).status, 200, "other addresses are not affected");
  });

  scenario(tests, "listing, creating, deactivating and removing need their own permission", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    const plain = await makeApp(app, root, "plain", { role: { read: true, write: true } });

    for (const [method, path, body] of [
      ["GET", "/users", undefined], ["POST", "/users", { email: "new@example.org" }],
      ["POST", "/users/ana@example.org/deactivate", undefined], ["DELETE", "/users/ana@example.org", undefined],
    ] as const) {
      const answer = await api(app, plain.credential, method, path, body);
      assert.equal([answer.status, answer.body.error.code], [403, "not_allowed"], `${method} ${path}`);
    }
    assert.equal((await panel(app, root, "GET", "/api/admin/users")).body.users.length, 2, "nothing happened");
  });

  scenario(tests, "an app with the powers lists, creates, deactivates and removes common users only", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/users", { email: "admin@example.org", isAdmin: true });
    const hr = await makeApp(app, root, "hr",
      { role: { read: true }, "backoffice.usertype": { read: true, write: true } },
      { list: true, create: true, deactivate: true, delete: true });

    const forbidden = await api(app, hr.credential, "POST", "/users", { email: "eva@example.org", props: { role: "administrator" } });
    assert.equal([forbidden.status, forbidden.body.error.key], [403, "role"], "it fills only the keys it may write");
    const created = await api(app, hr.credential, "POST", "/users", { email: "Eva@Example.org", isAdmin: true, props: { "backoffice.usertype": "clerk" } });
    assert.equal([created.status, created.body], [201, { email: "eva@example.org", active: true, props: { role: "user", "backoffice.usertype": "clerk" } }], "the other keys get the default");
    assert.equal((await panel(app, root, "GET", "/api/admin/users/eva@example.org")).body.isAdmin, false, "an app never creates an administrator");
    assert.equal((await api(app, hr.credential, "POST", "/users", { email: "eva@example.org" })).body.error.code, "user_exists");
    assert.equal((await api(app, hr.credential, "POST", "/users", { email: "nope" })).body.error.code, "invalid_email");

    for (let index = 0; index < 3; index++) await api(app, hr.credential, "POST", "/users", { email: `user${index}@example.org` });
    const first = await api(app, hr.credential, "GET", "/users?limit=4");
    assert.equal(first.body.users.map((user: any) => user.email), ["admin@example.org", "eva@example.org", ROOT, "user0@example.org"]);
    for (const user of first.body.users) assert.equal(Object.keys(user), ["email", "active", "props"], "an app never sees who administers Chancela");
    const second = await api(app, hr.credential, "GET", `/users?limit=4&cursor=${encodeURIComponent(first.body.next_cursor)}`);
    assert.equal([second.body.users.map((user: any) => user.email), second.body.next_cursor], [["user1@example.org", "user2@example.org"], null], "the list is paginated");

    for (const email of ["admin@example.org", ROOT]) {
      assert.equal((await api(app, hr.credential, "POST", `/users/${email}/deactivate`)).body.error.code, "user_protected", email);
      assert.equal((await api(app, hr.credential, "DELETE", `/users/${email}`)).body.error.code, "user_protected", email);
    }

    assert.equal((await api(app, hr.credential, "POST", "/users/eva@example.org/deactivate")).body, { email: "eva@example.org", active: false, props: {} });
    assert.equal((await api(app, hr.credential, "GET", "/users/eva@example.org")).body, { email: "eva@example.org", active: false, props: {} }, "a deactivated user answers without props");
    assert.equal((await api(app, hr.credential, "PATCH", "/users/eva@example.org", { props: { "backoffice.usertype": "x" } })).body.error.code, "user_inactive");
    assert.equal((await panel(app, root, "GET", "/api/admin/users/eva@example.org")).body.props["backoffice.usertype"], "clerk", "but the props are kept");

    assert.equal((await api(app, hr.credential, "DELETE", "/users/eva@example.org")).body, { email: "eva@example.org", deleted: true });
    assert.equal((await api(app, hr.credential, "GET", "/users/eva@example.org")).status, 404);
  });

  scenario(tests, "an app cannot create a user when a required key without default is left out", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/schema", { key: "team", type: "string", required: true, default: "none" });
    await panel(app, root, "PUT", "/api/admin/schema/team", { type: "string", required: true });
    const hr = await makeApp(app, root, "hr", {}, { create: true });
    const refused = await api(app, hr.credential, "POST", "/users", { email: "eva@example.org" });
    assert.equal([refused.status, refused.body.error.code, refused.body.error.key], [422, "missing_required", "team"]);
  });

  scenario(tests, "an app removes at most 30 users per hour", async (app, google) => {
    const root = await rootSession(app, google);
    const cleaner = await makeApp(app, root, "cleaner", {}, { create: true, delete: true });
    await Promise.all(Array.from({ length: 31 }, (_, index) => api(app, cleaner.credential, "POST", "/users", { email: `user${index}@example.org` })));
    for (let index = 0; index < 30; index++) assert.equal((await api(app, cleaner.credential, "DELETE", `/users/user${index}@example.org`)).status, 200);
    const over = await api(app, cleaner.credential, "DELETE", "/users/user30@example.org");
    assert.equal([over.status, over.body.error.code], [429, "delete_limit"]);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/user30@example.org")).status, 200, "the user is still there");
  });
}
