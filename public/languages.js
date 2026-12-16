export const LANGUAGES = Object.freeze(["az", "en", "tr", "es", "ru"]);
export const DEFAULT_LANGUAGE = "az";
const locales = Object.freeze({ az: "az-AZ", en: "en-US", tr: "tr-TR", es: "es-ES", ru: "ru-RU" });

export function isLanguage(code) {
  return LANGUAGES.includes(code);
}

export function normalizeLanguage(code) {
  return isLanguage(code) ? code : DEFAULT_LANGUAGE;
}

export function localeFor(code) {
  return locales[normalizeLanguage(code)];
}

export function nextLanguage(code) {
  return LANGUAGES[(LANGUAGES.indexOf(code) + 1) % LANGUAGES.length];
}
