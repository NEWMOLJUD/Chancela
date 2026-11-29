import raw from "./public/label/label.json" with { type: "json" };
import { isLanguage, type Language } from "./i18n.ts";
import { isObject } from "./security.ts";

// The brand of the installation. An organization changes only the files in
// `sandbox/public/label/` (label.json, theme.css, logo.svg, favicon.svg) and
// no code. The tagline and the footer accept one text, or one per language:
// { "pt": "…", "en": "…", "es": "…" }.

const data: Record<string, unknown> = isObject(raw) ? raw : {};
const text = (value: unknown, fallback: string) => (typeof value === "string" && value !== "" ? value : fallback);
/** A local path such as "/label/logo.svg": never an address on another site. */
const path = (value: unknown, fallback: string) => (typeof value === "string" && /^\/[^/\\]/.test(value) ? value : fallback);

export const DEFAULT_LANGUAGE: Language = isLanguage(data.defaultLanguage) ? data.defaultLanguage : "en";

function perLanguage(value: unknown, language: Language): string {
  if (typeof value === "string") return value;
  if (!isObject(value)) return "";
  return text(value[language], text(value[DEFAULT_LANGUAGE], text(value.en, "")));
}

export function label(language: Language) {
  return {
    name: text(data.name, "Chancela"),
    tagline: perLanguage(data.tagline, language),
    footer: perLanguage(data.footer, language),
    logo: path(data.logo, "/label/logo.svg"),
    favicon: path(data.favicon, "/label/favicon.svg"),
  };
}
