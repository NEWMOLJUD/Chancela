import type { Tests } from "../deps/testing.ts";
import { parseDefinition, type KeyDef, type Schema } from "./schema.ts";
import { fromJsonSchema, toJsonSchema } from "./schema-json.ts";
import { basicSchema, panel, rootSession, scenario } from "./testkit.ts";

export default function (tests: Tests) {
  const { test, assert } = tests;
  const key = (input: Record<string, unknown>) => parseDefinition(input.key, input) as KeyDef;
  const schemaOf = (...defs: KeyDef[]): Schema => new Map(defs.map((def) => [def.key, def]));

  const sample = schemaOf(
    key({ key: "role", type: "string", required: true, default: "user", allowed: ["user", "administrator"], selfVisible: true, description: "Who the person is" }),
    key({ key: "backoffice.nick", type: "string", maxLength: 12 }),
    key({ key: "age", type: "integer" }),
    key({ key: "score", type: "number", default: 1.5 }),
    key({ key: "vip", type: "boolean", required: true, default: false }),
    key({ key: "tags", type: "string[]", allowed: ["a", "b"], default: ["a"] }),
  );

  test("the export is a JSON Schema of the props, and importing it gives back the same keys, in order", () => {
    const doc = toJsonSchema(sample);
    assert.equal(doc.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal([doc.type, doc.additionalProperties, doc.required], ["object", false, ["role", "vip"]]);
    const properties = doc.properties as Record<string, unknown>;
    assert.equal(properties.role, {
      type: "string", enum: ["user", "administrator"], maxLength: 4000, description: "Who the person is", default: "user", "x-chancela-selfVisible": true,
    }, "the general length limit is written out, so another validator applies it too");
    assert.equal(properties.tags, { type: "array", items: { type: "string", enum: ["a", "b"], maxLength: 4000 }, maxItems: 200, default: ["a"], "x-chancela-selfVisible": false });
    assert.equal(properties.age, { type: "integer", "x-chancela-selfVisible": false });

    const back = JSON.parse(JSON.stringify(doc));
    assert.equal(fromJsonSchema(back), [...sample.values()], "a round trip through text changes nothing");
  });

  test("an import refuses what Chancela could not enforce, instead of ignoring it", () => {
    const doc = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: "object", properties, ...extra });
    assert.equal(fromJsonSchema([]), { code: "invalid_file" });
    assert.equal(fromJsonSchema({ type: "object" }), { code: "invalid_file" }, "there must be a list of properties");
    assert.equal(fromJsonSchema(doc({ name: { type: "string", pattern: "^a" } })), { code: "unsupported_keyword", key: "name", keyword: "pattern" });
    assert.equal(fromJsonSchema(doc({ age: { type: "integer", minimum: 0 } })), { code: "unsupported_keyword", key: "age", keyword: "minimum" });
    assert.equal(fromJsonSchema(doc({ address: { type: "object" } })), { code: "invalid_type", key: "address" }, "nothing nests");
    assert.equal(fromJsonSchema(doc({ name: { type: ["string", "null"] } })), { code: "invalid_type", key: "name" });
    assert.equal(fromJsonSchema(doc({ ids: { type: "array", items: { type: "integer" } } })), { code: "invalid_type", key: "ids" }, "a list holds only texts");
    assert.equal(fromJsonSchema(doc({ tags: { type: "array", items: { type: "string" }, maxItems: 5 } })), { code: "unsupported_keyword", key: "tags", keyword: "maxItems" });
    assert.equal(fromJsonSchema(doc({ tags: { type: "array", items: { type: "string", format: "email" } } })), { code: "unsupported_keyword", key: "tags", keyword: "items.format" });
    assert.equal(fromJsonSchema(doc({ role: { type: "string", enum: [] } })), { code: "invalid_allowed", key: "role" }, "an empty list would accept nothing");
    assert.equal(fromJsonSchema(doc({ age: { type: "integer", enum: [1, 2] } })), { code: "invalid_allowed", key: "age" });
    assert.equal(fromJsonSchema(doc({ role: { type: "string", enum: ["a"], default: "b" } })), { code: "invalid_default", key: "role" });
    assert.equal(fromJsonSchema(doc({ "has space": { type: "string" } })), { code: "invalid_key_name", key: "has space" });
    assert.equal(fromJsonSchema(doc({ role: { type: "string" } }, { required: ["other"] })), { code: "invalid_required", key: "other" });
    assert.equal(fromJsonSchema(doc({}, { additionalProperties: true })), { code: "unsupported_keyword", keyword: "additionalProperties" }, "Chancela always refuses a prop outside the schema");
    assert.equal(fromJsonSchema(doc({}, { allOf: [] })), { code: "unsupported_keyword", keyword: "allOf" });
    assert.equal(fromJsonSchema(doc({ role: { type: "string", maxLength: 4000 } })), [key({ key: "role", type: "string" })], "the general limit reads as no limit of its own");
  });

  scenario(tests, "an administrator exports the schema as a file and imports it back, all or nothing", async (app, google) => {
    const root = await rootSession(app, google);
    await basicSchema(app, root);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org", props: { "billing.plan": "gold" } });

    const response = await app.fetch("/api/admin/schema/export", { headers: { Cookie: root } });
    assert.equal([response.status, response.headers.get("Content-Type"), response.headers.get("Content-Disposition")],
      [200, "application/schema+json; charset=utf-8", 'attachment; filename="chancela-schema.json"']);
    const file: any = await response.json();
    assert.equal(Object.keys(file.properties), ["role", "backoffice.usertype", "billing.plan"]);
    assert.equal((await app.fetch("/api/admin/schema/export")).status, 401, "only an administrator exports");

    const same = await panel(app, root, "POST", "/api/admin/schema/import", file);
    assert.equal(same.body, { ok: true, created: [], updated: [], unchanged: ["role", "backoffice.usertype", "billing.plan"], absent: [], filled: 0 });

    // The file now: a new required key, billing.plan narrowed, backoffice.usertype left out.
    delete file.properties["backoffice.usertype"];
    file.properties["team"] = { type: "string", default: "none" };
    file.required.push("team");
    file.properties["billing.plan"].enum = ["free", "pro"];
    const schemaNow = async () => (await panel(app, root, "GET", "/api/admin/schema")).body.keys;
    const before = await schemaNow();

    const refused = await panel(app, root, "POST", "/api/admin/schema/import", file);
    assert.equal([refused.status, refused.body], [409, { error: "users_would_be_invalid", key: "billing.plan", count: 1, emails: ["ana@example.org"] }]);
    assert.equal(await schemaNow(), before, "nothing was written, not even the new key");

    file.properties["billing.plan"].enum = ["free", "gold", "pro"];
    const preview = await panel(app, root, "POST", "/api/admin/schema/import?dryRun=1", file);
    assert.equal(preview.body, { ok: true, created: ["team"], updated: ["billing.plan"], unchanged: ["role"], absent: ["backoffice.usertype"], filled: 2 }); // the root and Ana
    assert.equal(await schemaNow(), before, "a dry run writes nothing");

    assert.equal((await panel(app, root, "POST", "/api/admin/schema/import", file)).body, preview.body);
    const keys = await schemaNow();
    assert.equal(keys.map((def: KeyDef) => def.key), ["role", "backoffice.usertype", "billing.plan", "team"], "a key left out of the file is kept");
    assert.equal(keys[2].allowed, ["free", "gold", "pro"]);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.props, { role: "user", "billing.plan": "gold", team: "none" }, "the new required key got its default");

    const audit = (await panel(app, root, "GET", "/api/admin/audit?action=schema.")).body.entries.slice(0, 2);
    assert.equal(audit.map((entry: any) => [entry.action, entry.target, entry.detail.imported]), [["schema.key_created", "team", true], ["schema.key_updated", "billing.plan", true]]);

    file.properties["vip"] = { type: "boolean" };
    file.required.push("vip");
    assert.equal((await panel(app, root, "POST", "/api/admin/schema/import", file)).body, { error: "required_needs_default", key: "vip", count: 2 });
    assert.equal((await panel(app, root, "POST", "/api/admin/schema/import", { properties: { x: { type: "string", pattern: "a" } } })).body,
      { error: "unsupported_keyword", key: "x", keyword: "pattern" });
  });
}
