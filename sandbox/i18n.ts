import en, { type Texts } from "./i18n/en.ts";
import es from "./i18n/es.ts";
import pt from "./i18n/pt.ts";
import { readCookie } from "./security.ts";

// The interface exists in English, Portuguese and Spanish. No visible text
// lives in the pages: they ask for it here by key.

export const LANGUAGES = ["en", "pt", "es"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", pt: "Português", es: "Español" };
export const TEXTS: Record<Language, Texts> = { en, pt, es };
export const LANGUAGE_COOKIE = "chancela_lang";

export const isLanguage = (value: unknown): value is Language => LANGUAGES.includes(value as Language);

/**
 * The language to answer in: what the person chose in the selector (kept in a
 * cookie); otherwise the first language of the browser that we have;
 * otherwise the default of the installation.
 */
export function pickLanguage(request: Request, fallback: Language): Language {
  const chosen = readCookie(request, LANGUAGE_COOKIE);
  if (isLanguage(chosen)) return chosen;
  const wanted = (request.headers.get("Accept-Language") ?? "")
    .split(",")
    .map((part) => {
      const [tag, ...options] = part.trim().split(";");
      const quality = options.map((option) => option.trim()).find((option) => option.startsWith("q="));
      return { language: tag.trim().toLowerCase().split("-")[0], quality: quality ? Number(quality.slice(2)) : 1 };
    })
    .filter((entry) => entry.quality > 0)
    .sort((a, b) => b.quality - a.quality);
  for (const { language } of wanted) if (isLanguage(language)) return language;
  return fallback;
}

export type Translate = (key: keyof Texts, vars?: Record<string, string | number>) => string;

export function translator(language: Language): Translate {
  return (key, vars = {}) => {
    let text: string = TEXTS[language][key];
    for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
    return text;
  };
}
