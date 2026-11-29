import type { Tests } from "../deps/testing.ts";
import { googlePhotoUrl, PHOTO_MAX_BYTES, photoType } from "./photos.ts";
import { panel, ROOT, rootSession, scenario, signIn } from "./testkit.ts";

// The start of a real file of each kind is enough: the server only looks at it.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const PICTURE = "https://lh3.googleusercontent.com/a/ACg8ocExample=s96-c";

export default function (tests: Tests) {
  const { test, assert } = tests;

  test("the kind of picture is told by its bytes", () => {
    assert.equal(photoType(JPEG), "image/jpeg");
    assert.equal(photoType(PNG), "image/png");
    assert.equal(photoType(WEBP), "image/webp");
    assert.equal(photoType(SVG), null);
    assert.equal(photoType(new Uint8Array()), null);
  });

  test("only Google's picture servers are ever fetched, at the size we keep", () => {
    assert.equal(googlePhotoUrl(PICTURE), "https://lh3.googleusercontent.com/a/ACg8ocExample=s256-c");
    assert.equal(googlePhotoUrl("https://lh3.googleusercontent.com/a/plain"), "https://lh3.googleusercontent.com/a/plain");
    assert.equal(googlePhotoUrl("http://lh3.googleusercontent.com/a/x=s96-c"), null, "not without HTTPS");
    assert.equal(googlePhotoUrl("https://evil.example/a=s96-c"), null);
    assert.equal(googlePhotoUrl("https://googleusercontent.com.evil.example/a"), null);
    assert.equal(googlePhotoUrl("https://evil.example/@lh3.googleusercontent.com"), null);
    assert.equal(googlePhotoUrl("https://lh3.googleusercontent.com@evil.example/a"), null);
    assert.equal(googlePhotoUrl("not an address"), null);
    assert.equal(googlePhotoUrl(42), null);
  });

  scenario(tests, "signing in copies the photo of the Google account, and it shows on every page", async (app, google) => {
    google.photo = JPEG;
    const root = (await signIn(app, google, ROOT, { picture: PICTURE })).cookie!;
    assert.equal(google.photoCalls, ["https://lh3.googleusercontent.com/a/ACg8ocExample=s256-c"], "fetched once, from Google");

    const shown = await app.fetch("/me/photo", { headers: { Cookie: root } });
    assert.equal(shown.status, 200);
    assert.equal(shown.headers.get("Content-Type"), "image/jpeg");
    assert.equal(shown.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal([...new Uint8Array(await shown.arrayBuffer())], [...JPEG], "the same bytes come back");
    assert((await (await app.fetch("/admin/", { headers: { Cookie: root } })).text()).includes('<img class="avatar small" src="/me/photo?v='), "at the top of the panel, right after signing in");
    const profile = await (await app.fetch("/me", { headers: { Cookie: root } })).text();
    assert(profile.includes('<img class="avatar" src="/me/photo?v='), "and on the profile");

    // The next sign-in brings whatever the account has by then.
    google.photo = PNG;
    const again = (await signIn(app, google, ROOT, { picture: PICTURE })).cookie!;
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: again } })).headers.get("Content-Type"), "image/png");
  });

  scenario(tests, "nobody uploads or removes a photo here", async (app, google) => {
    google.photo = JPEG;
    const root = (await signIn(app, google, ROOT, { picture: PICTURE })).cookie!;
    const own = { Cookie: root, "X-Chancela-Request": "1" };
    assert.equal((await app.fetch("/me/photo", { method: "PUT", headers: own, body: PNG })).status, 404);
    assert.equal((await app.fetch("/me/photo", { method: "DELETE", headers: own })).status, 404);
    assert.equal((await app.fetch(`/api/admin/users/${ROOT}/photo`, { method: "DELETE", headers: own })).status, 404);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: root } })).headers.get("Content-Type"), "image/jpeg", "untouched");
    const profile = await (await app.fetch("/me", { headers: { Cookie: root } })).text();
    assert(!profile.includes("<input") && !profile.includes("<form"), "the profile offers nothing to send");
  });

  scenario(tests, "a sign-in never fails because of the photo", async (app, google) => {
    // Without a picture: the person sees their initial.
    const plain = await rootSession(app, google);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: plain } })).status, 404);
    assert((await (await app.fetch("/admin/", { headers: { Cookie: plain } })).text()).includes('<span class="avatar small"'));
    assert.equal(google.photoCalls, [], "nothing to fetch");

    // An address that is not Google's is never called.
    assert((await signIn(app, google, ROOT, { picture: "https://evil.example/me.png" })).cookie);
    assert.equal(google.photoCalls, []);

    // Google's server failing, or answering something that is not a picture or is too large.
    google.photo = JPEG;
    await signIn(app, google, ROOT, { picture: PICTURE });
    for (const bad of [null, SVG, Uint8Array.from({ length: PHOTO_MAX_BYTES + 1 }, (_, i) => JPEG[i] ?? 0)]) {
      google.photo = bad;
      const { cookie } = await signIn(app, google, ROOT, { picture: PICTURE });
      assert(cookie, "signed in all the same");
      assert.equal((await app.fetch("/me/photo", { headers: { Cookie: cookie! } })).headers.get("Content-Type"), "image/jpeg", "the previous copy stays");
    }

    // The account no longer has a picture: ours goes too.
    const { cookie } = await signIn(app, google, ROOT);
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: cookie! } })).status, 404);
  });

  scenario(tests, "an administrator sees anyone's photo; a common user reaches only their own", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    await panel(app, root, "POST", "/api/admin/users", { email: "bia@example.org" });
    google.photo = WEBP;
    const ana = (await signIn(app, google, "ana@example.org", { picture: PICTURE })).cookie!;
    const bia = (await signIn(app, google, "bia@example.org")).cookie!;

    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.photoAt > 0, true);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/bia@example.org")).body.photoAt, null);
    assert.equal((await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: root } })).headers.get("Content-Type"), "image/webp");
    assert.equal((await app.fetch("/api/admin/users/bia@example.org/photo", { headers: { Cookie: root } })).status, 404);
    assert.equal((await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: bia } })).status, 403, "not for a common user");
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: bia } })).status, 404, "Bia's own is still empty");
    assert.equal((await app.fetch("/me/photo", { headers: { Cookie: ana } })).status, 200);
    assert.equal((await app.fetch("/me/photo")).status, 401);
  });

  scenario(tests, "deleting a user deletes the photo: the same e-mail created again starts without one", async (app, google) => {
    const root = await rootSession(app, google);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    google.photo = JPEG;
    await signIn(app, google, "ana@example.org", { picture: PICTURE });
    assert.equal((await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: root } })).status, 200);
    assert.equal((await panel(app, root, "DELETE", "/api/admin/users/ana@example.org")).status, 200);
    await panel(app, root, "POST", "/api/admin/users", { email: "ana@example.org" });
    assert.equal((await app.fetch("/api/admin/users/ana@example.org/photo", { headers: { Cookie: root } })).status, 404);
    assert.equal((await panel(app, root, "GET", "/api/admin/users/ana@example.org")).body.photoAt, null);
  });
}
