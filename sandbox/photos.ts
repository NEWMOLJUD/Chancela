import type { Database } from "../deps/databases.ts";
import type { Handler } from "../deps/server.ts";
import { auditStatement } from "./audit.ts";
import type { Statement } from "./db.ts";
import { clientAddress, isOwnRequest } from "./security.ts";
import { viewerOf } from "./sessions.ts";

// The profile photo. Each person sets and removes their own on /me; an
// administrator can see and remove anyone's in the panel. The picture lives in
// the database (the page shrinks it to a small square before sending), so
// nothing has to be enabled on the hosting account. `users.photo_at` says
// whether there is one, without reading the picture itself.

/** The page sends about 30 KB; this only stops someone sending a huge file by hand. */
export const PHOTO_MAX_BYTES = 512 * 1024;

type Route = (method: "GET" | "PUT" | "DELETE", path: string, handler: Handler) => void;

const fail = (status: number, error: string) => Response.json({ error }, { status });

/**
 * The kind of picture, told by its first bytes and never by what the sender
 * claims. Only JPEG, PNG and WebP: formats a browser shows without running
 * anything (an SVG, for one, may carry scripts).
 */
export function photoType(bytes: Uint8Array): string | null {
  const starts = (at: number, ...expected: number[]) => expected.every((byte, i) => bytes[at + i] === byte);
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

export function setPhotoStatements(email: string, type: string, data: ArrayBuffer): Statement[] {
  const now = Date.now();
  return [
    ["INSERT INTO user_photos (email, type, data) VALUES (?, ?, ?) ON CONFLICT (email) DO UPDATE SET type = excluded.type, data = excluded.data", email, type, data],
    ["UPDATE users SET photo_at = ?, updated_at = ? WHERE email = ?", now, now, email],
  ];
}

export function removePhotoStatements(email: string): Statement[] {
  return [
    ["DELETE FROM user_photos WHERE email = ?", email],
    ["UPDATE users SET photo_at = NULL, updated_at = ? WHERE email = ?", Date.now(), email],
  ];
}

/** The picture as a response, or null when the person has none. */
export async function photoResponse(db: Database, email: string): Promise<Response | null> {
  const [row] = await db.query<{ type: string; data: ArrayBuffer }>("SELECT type, data FROM user_photos WHERE email = ?", email);
  return row ? new Response(row.data, { headers: { "Content-Type": row.type } }) : null;
}

/** The routes each person uses for their own photo. */
export function registerOwnPhoto(route: Route, db: () => Database, rootEmail: () => string | null) {
  route("GET", "/me/photo", async (request) => {
    const viewer = await viewerOf(db(), request, rootEmail());
    if (!viewer) return fail(401, "signed_out");
    return (await photoResponse(db(), viewer.email)) ?? fail(404, "photo_not_found");
  });

  // The body is the picture itself, not JSON.
  route("PUT", "/me/photo", async (request) => {
    if (!isOwnRequest(request)) return fail(403, "bad_origin");
    const viewer = await viewerOf(db(), request, rootEmail());
    if (!viewer) return fail(401, "signed_out");
    if (Number(request.headers.get("Content-Length")) > PHOTO_MAX_BYTES) return fail(413, "photo_too_large");
    const data = await request.arrayBuffer();
    if (data.byteLength > PHOTO_MAX_BYTES) return fail(413, "photo_too_large");
    const type = photoType(new Uint8Array(data));
    if (!type) return fail(422, "photo_invalid");
    await db().batch([
      ...setPhotoStatements(viewer.email, type, data),
      auditStatement({ type: "user", id: viewer.email, ip: clientAddress(request) }, "user.photo_changed", viewer.email),
    ]);
    return Response.json({ email: viewer.email });
  });

  route("DELETE", "/me/photo", async (request) => {
    if (!isOwnRequest(request)) return fail(403, "bad_origin");
    const viewer = await viewerOf(db(), request, rootEmail());
    if (!viewer) return fail(401, "signed_out");
    await db().batch([
      ...removePhotoStatements(viewer.email),
      auditStatement({ type: "user", id: viewer.email, ip: clientAddress(request) }, "user.photo_removed", viewer.email),
    ]);
    return Response.json({ email: viewer.email });
  });
}
