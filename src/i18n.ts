/**
 * Two-language UI (Korean / English). Strings are written inline as
 * `tr("한국어", "English")` so each call site stays readable; data
 * definitions carry an `en` override block resolved by `loc()`.
 */

/** Supported UI languages. */
export type Lang = "ko" | "en";

const LANG_KEY = "nova-burst.lang.v1";

function detectLang(): Lang {
  try {
    const saved = globalThis.localStorage?.getItem(LANG_KEY);
    if (saved === "ko" || saved === "en") {
      return saved;
    }
  } catch (err) {
    console.warn("Could not read language", err);
  }
  const nav = globalThis.navigator?.language ?? "ko";
  return nav.toLowerCase().startsWith("ko") ? "ko" : "en";
}

let current: Lang = detectLang();

/** Current UI language. */
export function getLang(): Lang {
  return current;
}

/** Change the UI language and remember it for the next visit. */
export function setLang(lang: Lang): void {
  current = lang;
  document.documentElement.lang = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch (err) {
    console.warn("Could not save language", err);
  }
}

/** Pick the string for the current language. */
export function tr(ko: string, en: string): string {
  return current === "en" ? en : ko;
}

/** A definition whose user-facing fields have English overrides. */
export interface Localizable<T> {
  readonly en?: Partial<T>;
}

/** Resolve a definition's text fields for the current language. */
export function loc<T extends Localizable<T>>(def: T): T {
  return current === "en" && def.en ? { ...def, ...def.en } : def;
}
