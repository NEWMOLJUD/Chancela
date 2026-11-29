import type { Database } from "../deps/databases.ts";
import type { Http } from "../deps/http.ts";
import type { Statement } from "./db.ts";

// The profile photo is the one of the person's Google account: Chancela copies
// it at every sign-in, and nobody uploads or edits it here. The copy lives in
// the database, so pages show it from this same site (nothing is loaded from
// Google while browsing). `users.photo_at` says whether there is one, without
// reading the picture itself.

/** Google sends a few KB; this only refuses an answer that is clearly not a profile photo. */
export const PHOTO_MAX_BYTES = 512 * 1024;
const PHOTO_SIZE = 256;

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

/**
 * The address to fetch for the `picture` Google sent, or null. Only HTTPS on
 * Google's own picture servers is accepted, so a forged value can never make
 * this server call somewhere else. The size at the end (`=s96-c`) is replaced
 * by the one we keep.
 */
export function googlePhotoUrl(picture: unknown): string | null {
  if (typeof picture !== "string" || !URL.canParse(picture)) return null;
  const url = new URL(picture);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".googleusercontent.com") || url.username || url.port) return null;
  return url.href.replace(/=s\d+(-c)?$/, `=s${PHOTO_SIZE}-c`);
}

/**
 * What a sign-in does to the photo: store the one Google has now, or remove
 * ours when the account has none. If the picture cannot be fetched, nothing
 * changes (the previous copy stays) and the sign-in goes on.
 */
export async function googlePhotoStatements(http: Http, email: string, picture: unknown): Promise<Statement[]> {
  const now = Date.now();
  if (picture === undefined || picture === null || picture === "") {
    return [["DELETE FROM user_photos WHERE email = ?", email], ["UPDATE users SET photo_at = NULL WHERE email = ? AND photo_at IS NOT NULL", email]];
  }
  const url = googlePhotoUrl(picture);
  if (!url) return [];
  const answer = await http.fetch(url).catch(() => null);
  if (!answer || !answer.ok) return [];
  const data = await answer.arrayBuffer().catch(() => null);
  if (!data || data.byteLength > PHOTO_MAX_BYTES) return [];
  const type = photoType(new Uint8Array(data));
  if (!type) return [];
  return [
    ["INSERT INTO user_photos (email, type, data) VALUES (?, ?, ?) ON CONFLICT (email) DO UPDATE SET type = excluded.type, data = excluded.data", email, type, data],
    ["UPDATE users SET photo_at = ? WHERE email = ?", now, email],
  ];
}

/** The picture as a response, or null when the person has none. */
export async function photoResponse(db: Database, email: string): Promise<Response | null> {
  const [row] = await db.query<{ type: string; data: ArrayBuffer }>("SELECT type, data FROM user_photos WHERE email = ?", email);
  return row ? new Response(row.data, { headers: { "Content-Type": row.type } }) : null;
}
