import type { Config } from "./config.ts";
import type { LoginError } from "./google.ts";
import { embed, escape, page } from "./html.ts";
import { TEXTS, type Language, type Translate } from "./i18n.ts";
import { label } from "./label.ts";
import type { KeyDef } from "./schema.ts";
import type { Viewer } from "./sessions.ts";

// The pages. Each one is server-rendered in the person's language.

type Frame = { language: Language; t: Translate; path: string };

const LOGIN_ERRORS: LoginError[] = ["config", "state", "google", "unverified", "no_access", "account_mismatch"];

/** The sign-in page. While a setting is missing it says which one, by name: never a value. */
export function loginPage(frame: Frame, config: Config, error: string | null): Response {
  const { t } = frame;
  const brand = label(frame.language);
  const known = LOGIN_ERRORS.find((code) => code === error);
  const message = known ? `<p class="notice error" role="alert">${escape(t(`login.error.${known}`))}</p>` : "";
  const inside = config.ok
    ? `<p class="muted">${escape(t("login.intro"))}</p>
<p><a class="button primary" href="/auth/google/start">${escape(t("login.google"))}</a></p>`
    : `<div class="notice warn" role="alert"><strong>${escape(t("login.config_title"))}</strong>
<p>${escape(t("login.config_intro"))}</p>
<ul>${config.problems.map((item) => `<li><code>${escape(item.name)}</code> ${escape(t(`login.config.${item.problem}`))}</li>`).join("")}</ul></div>`;
  return page({
    ...frame, title: t("login.title"), status: known === "no_access" ? 403 : 200,
    body: `<section class="card narrow">
<h1>${escape(brand.name)}</h1>
${brand.tagline ? `<p class="tagline">${escape(brand.tagline)}</p>` : ""}
${config.ok ? message : ""}
${inside}
</section>`,
  });
}

function shown(value: unknown): string {
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

/** The person's own profile: read only, and only the props marked as visible to them. */
export function profilePage(frame: Frame, viewer: Viewer, keys: KeyDef[], props: Record<string, unknown>): Response {
  const { t } = frame;
  const yesNo = (value: unknown) => (typeof value === "boolean" ? t(value ? "common.yes" : "common.no") : shown(value));
  const rows = keys
    .filter((def) => def.selfVisible && def.key in props)
    .map((def) => `<tr><th scope="row"><code>${escape(def.key)}</code>${def.description ? `<small>${escape(def.description)}</small>` : ""}</th><td>${escape(yesNo(props[def.key]))}</td></tr>`);
  return page({
    ...frame, viewer, title: t("me.title"), scripts: ["/assets/session.js"],
    body: `<section class="card narrow">
<h1>${escape(t("me.title"))}</h1>
<table class="plain">
<tr><th scope="row">${escape(t("me.email"))}</th><td>${escape(viewer.email)}</td></tr>
<tr><th scope="row">${escape(t("me.role"))}</th><td>${escape(t(`me.role.${viewer.role}`))}</td></tr>
</table>
<h2>${escape(t("me.props"))}</h2>
${rows.length ? `<table class="plain">${rows.join("")}</table>` : `<p class="muted">${escape(t("me.no_props"))}</p>`}
${viewer.role === "user" ? "" : `<p><a class="button" href="/admin/">${escape(t("me.open_admin"))}</a></p>`}
</section>`,
  });
}

/** The frame of the panel. `assets/admin.js` draws the rest, with the texts embedded here. */
export function adminPage(frame: Frame, viewer: Viewer): Response {
  const { t } = frame;
  const tabs = (["users", "schema", "apps", "audit"] as const)
    .map((tab) => `<a href="#${tab}" data-tab="${tab}">${escape(t(`nav.${tab}`))}</a>`).join("");
  return page({
    ...frame, viewer, title: t("admin.title"), scripts: ["/assets/admin.js"],
    nav: `${tabs}<a href="/me">${escape(t("nav.profile"))}</a>`,
    body: `<div id="app"><p class="muted">${escape(t("common.loading"))}</p></div>
<script type="application/json" id="texts">${embed(TEXTS[frame.language])}</script>
<script type="application/json" id="boot">${embed({ lang: frame.language, email: viewer.email, role: viewer.role })}</script>`,
  });
}

export function notFoundPage(frame: Frame): Response {
  const { t } = frame;
  return page({
    ...frame, title: t("notfound.title"), status: 404,
    body: `<section class="card narrow"><h1>${escape(t("notfound.title"))}</h1><p>${escape(t("notfound.text"))}</p>
<p><a class="button" href="/">${escape(t("notfound.home"))}</a></p></section>`,
  });
}
