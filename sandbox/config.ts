import type { Secrets } from "../deps/secrets.ts";
import { normalizeEmail } from "./security.ts";
import { parseOrigin } from "./sso.ts";

// The four values the installation sets (as Secrets, in the Cloudflare
// dashboard or with `npm run secret set`), and one optional: the public
// address, for an installation that people reach through another domain.
// Nothing here ever logs or returns a value: a problem is reported by name only.

export const AUTH_TYPE = "CHANCELA_INTERNAL_AUTH_TYPE";
export const GOOGLE_CLIENT_ID = "CHANCELA_GOOGLE_CLIENT_ID";
export const GOOGLE_CLIENT_SECRET = "CHANCELA_GOOGLE_CLIENT_SECRET";
export const FIRST_ROOT_EMAIL = "CHANCELA_FIRST_ROOT_EMAIL";
export const PUBLIC_ORIGIN = "CHANCELA_PUBLIC_ORIGIN";

export type ConfigProblem = { name: string; problem: "missing" | "invalid" };

export type Config =
  | { ok: true; clientId: string; clientSecret: string; rootEmail: string }
  | { ok: false; problems: ConfigProblem[] };

function read(secrets: Secrets, name: string): string | null {
  try {
    const value = secrets.get(name).trim();
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

export function readConfig(secrets: Secrets): Config {
  const problems: ConfigProblem[] = [];
  const need = (name: string): string => {
    const value = read(secrets, name);
    if (value === null) problems.push({ name, problem: "missing" });
    return value ?? "";
  };

  const authType = need(AUTH_TYPE);
  if (authType !== "" && authType.toLowerCase() !== "google") problems.push({ name: AUTH_TYPE, problem: "invalid" });
  const clientId = need(GOOGLE_CLIENT_ID);
  const clientSecret = need(GOOGLE_CLIENT_SECRET);
  const rawRoot = need(FIRST_ROOT_EMAIL);
  const rootEmail = normalizeEmail(rawRoot);
  if (rawRoot !== "" && rootEmail === null) problems.push({ name: FIRST_ROOT_EMAIL, problem: "invalid" });
  const rawOrigin = read(secrets, PUBLIC_ORIGIN);
  if (rawOrigin !== null && publicOriginOf(rawOrigin) === null) problems.push({ name: PUBLIC_ORIGIN, problem: "invalid" });

  if (problems.length > 0 || rootEmail === null) return { ok: false, problems };
  return { ok: true, clientId, clientSecret, rootEmail };
}

/** The root e-mail alone, for the places that only need to know who is protected. Null if unset or invalid. */
export function readRootEmail(secrets: Secrets): string | null {
  return normalizeEmail(read(secrets, FIRST_ROOT_EMAIL));
}

/** The site alone (`https://id.example.org`), or null when the text is anything else: a path, a query or plain http outside the developer's machine. */
function publicOriginOf(text: string): string | null {
  const origin = parseOrigin(text);
  return origin !== null && (text === origin || text === `${origin}/`) ? origin : null;
}

/**
 * The address people open Chancela at, when the installation sets it. It is
 * for an installation reached through a domain that only forwards to it: the
 * server then sees its own address (say, `workers.dev`), not the one in the
 * browser. Null if unset or invalid.
 */
export function readPublicOrigin(secrets: Secrets): string | null {
  const text = read(secrets, PUBLIC_ORIGIN);
  return text === null ? null : publicOriginOf(text);
}

/** Chancela's own address for this request: the public one when it is set, otherwise the one the request arrived at. */
export function ownOrigin(request: Request, secrets: Secrets): string {
  return readPublicOrigin(secrets) ?? new URL(request.url).origin;
}
