import type { Tests } from "../deps/testing.ts";
import type { App } from "../deps/testing.ts";
import { PHOTO_MAX_BYTES, photoType } from "./photos.ts";
import { panel, rootSession, scenario, signIn } from "./testkit.ts";

// The start of a real file of each kind is enough: the server only looks at it.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const OWN = { "X-Chancela-Request": "1" };

async function put(app: App, cookie: string | null, body: Uint8Array, headers: Record<string, string> = OWN) {
  const response = await app.fetch("/me/photo", { method: "PUT", headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers }, body });
  return { status: response.status, body: (await response.json().catch(() => null)) as any };
}

export default function (tests: Tests) {
  const { test, assert } = tests;

  test("the kind of picture is told by its bytes", () => {
    assert.equal(photoType(JPEG), "image/jpeg");
    assert.equal(photoType(PNG), "image/png");
    assert.equal(photoType(WEBP), "image/webp");
    assert.equal(photoType(SVG), null);
    assert.equal(photoType(new Uint8Array()), null);
  });

  scenario(tests, "a person sets, sees, replaces and removes their own photo", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    const { cookie } = await signIn(app, google, "ana@example.org");
    const mine = () => app.fetch("/me/photo", { headers: { Cookie: cookie! } });

    assert.equal((await mine()).status, 404, "none at first");
    assert(!(await (await app.fetch("/me", { headers: { Cookie: cookie! } })).text()).includes("<img class=\"avatar\""), "the page shows the initial");

    assert.equal((await put(app, cookie, JPEG)).status, 200);
    const shown = await mine();
    assert.equal(shown.status, 200);
    assert.equal(shown.headers.get("Content-Type"), "image/jpeg");
    assert.equal(shown.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal([...new Uint8Array(await shown.arrayBuffer())], [...JPEG], "the same bytes come back");
    assert((await (await app.fetch("/me", { headers: { Cookie: cookie! } })).text()).includes("<img class=\"avatar\" src=\"/me/photo?v="), "the page shows the photo");

    assert.equal((await put(app, cookie, PNG)).status, 200);
    assert.equal((await mine()).headers.get("Content-Type"), "image/png", "a new photo replaces the old one");

    const removed = await app.fetch("/me/photo", { method: "DELETE", headers: { Cookie: cookie!, ...OWN } });
    assert.equal(removed.status, 200);
    assert.equal((await mine()).status, 404);

    const log = await panel(app, root, "GET", "/api/admin/audit?target=ana@example.org");
    const actions = log.body.entries.map((entry: any) => entry.action);
    assert(actions.includes("user.photo_changed") && actions.includes("user.photo_removed"), "both are in the audit log");
  });

  scenario(tests, "a photo is refused when it is not a picture, is too large, or does not come from our pages", async (app, google) => {
    const root = await rootSession(app, google);
    assert.equal(await put(app, root, SVG), { status: 422, body: { error: "photo_invalid" } });
    assert.equal(await put(app, root, new TextEncoder().encode("hello")), { status: 422, body: { error: "photo_invalid" } });
    const huge = new Uint8Array(PHOTO_MAX_BYTES + 1);
    huge.set(JPEG);
    assert.equal(await put(app, root, huge), { status: 413, body: { error: "photo_too_large" } });
    assert.equal(await put(app, root, JPEG, {}), { status: 403, body: { error: "bad_origin" } });
    assert.equal(await put(app, root, JPEG, { ...OWN, Origin: "https://evil.example" }), { status: 403, body: { error: "bad_origin" } });
    assert.equal(await put(app, null, JPEG), { status: 401, body: { error: "signed_out" } });
    assert.equal((await app.fetch("/me/photo")).status, 401);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: root } })).status, 404, "nothing was stored");
  });

  scenario(tests, "an administrator sees and removes a photo; a common user reaches only their own", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    await panel(app, root, "POST", "/api/admin/users", { email: "bia@example.org" });
    const ana = (await signIn(app, google, "ana@example.org")).cookie;
    const bia = (await signIn(app, google, "bia@example.org")).cookie;
    await put(app, ana, WEBP);

    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.photoAt > 0, true);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/bia@example.org")).body.photoAt, null);
    const seen = await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: root } });
    assert.equal(seen.headers.get("Content-Type"), "image/webp");
    assert.equal((await app.fetch("/api/admin/users/bia@example.org/photo", { headers: { Cookie: root } })).status, 404);

    assert.equal((await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: bia! } })).status, 403, "not for a common user");
    assert.equal((await panel(app, bia, "DELETE", "/api/admin/users/ana@example.org/photo")).status, 403);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: bia! } })).status, 404, "Bia's own is still empty");

    assert.equal((await panel(app, root, "DELETE", "/api/admin/users/ana@example.org/photo")).status, 200);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: ana! } })).status, 404);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.photoAt, null);
    assert.equal((await panel(app, root, "DELETE", "/api/admin/users/nobody@example.org/photo")).status, 404);
  });

  scenario(tests, "deleting a user deletes the photo: the same e-mail created again starts without one", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    await put(app, (await signIn(app, google, "ana@example.org")).cookie, JPEG);
    assert.equal((await panel(app, root, "DELETE", "/api/admin/users/ana@example.org")).status, 200);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    assert.equal((await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: root } })).status, 404);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: (await signIn(app, google, "ana@example.org", { sub: "another" })).cookie ?? "" } })).status, 404);
  });
}
