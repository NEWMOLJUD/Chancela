import { LANGUAGE_NAMES, LANGUAGES, type Language, type Translate } from "./i18n.ts";
import { label } from "./label.ts";
import type { Viewer } from "./sessions.ts";

// The frame every page shares. Pages are built as text, so everything that
// did not come from this code goes through `escape` first.

export function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** JSON to embed in a `<script type="application/json">` block (read by the page's script, never executed). */
export function embed(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export type PageOptions = {
  language: Language; t: Translate; title: string; body: string; path: string;
  viewer?: Viewer | null; nav?: string; scripts?: string[]; status?: number;
};

export function page(options: PageOptions): Response {
  const { language, t, viewer } = options;
  const brand = label(language);
  const languages = LANGUAGES.map((code) =>
    code === language
      ? `<strong aria-current="true">${LANGUAGE_NAMES[code]}</strong>`
      : `<a href="/lang/${code}?back=${encodeURIComponent(options.path)}" hreflang="${code}" lang="${code}">${LANGUAGE_NAMES[code]}</a>`,
  ).join(" ");
  // The person's photo (or their initial) is on every page and leads to the profile.
  const face = !viewer ? "" : viewer.photoAt === null
    ? `<span class="avatar small" aria-hidden="true">${escape(viewer.email.slice(0, 1).toUpperCase())}</span>`
    : `<img class="avatar small" src="/me/photo?v=${viewer.photoAt}" alt="" width="32" height="32">`;
  const account = viewer
    ? `<a class="who" href="/me" title="${escape(t("nav.profile"))}">${face}<span>${escape(viewer.email)}</span></a> <button type="button" id="logout">${escape(t("nav.logout"))}</button>`
    : "";
  const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(options.title)} · ${escape(brand.name)}</title>
<link rel="icon" href="${escape(brand.favicon)}">
<link rel="stylesheet" href="/assets/app.css">
<link rel="stylesheet" href="/label/theme.css">
</head>
<body>
<header class="top">
<a class="brand" href="/"><img src="${escape(brand.logo)}" alt="" width="28" height="28"><span>${escape(brand.name)}</span></a>
<nav class="tabs">${options.nav ?? ""}</nav>
<div class="account">${account}</div>
</header>
<main>
${options.body}
</main>
<footer class="bottom">
<span>${escape(brand.footer)}</span>
<nav class="languages" aria-label="${escape(t("nav.language"))}">${languages}</nav>
</footer>
${(options.scripts ?? []).map((src) => `<script type="module" src="${src}"></script>`).join("\n")}
</body>
</html>`;
  return new Response(html, { status: options.status ?? 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
