import de from "./locales/de.json";
import en from "./locales/en.json";

const texts: Record<string, Record<string, string>> = { de, en };
let language = "de";

/** What a choice comes to on this device. */
export function languageOf(choice: string): string {
  const wanted = choice === "auto" ? navigator.language.slice(0, 2) : choice;
  return wanted in texts ? wanted : "en";
}
export function setLanguage(choice: string): void {
  language = languageOf(choice);
  document.documentElement.lang = language;
}
/** "story.one" / "story.other" are chosen by `n`. */
export function t(key: string, values: Record<string, string | number> = {}): string {
  const plural = typeof values.n === "number" ? `${key}.${values.n === 1 ? "one" : "other"}` : key;
  const text = texts[language]![plural] ?? texts[language]![key] ?? texts.en![plural] ?? texts.en![key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}
export const minutes = (seconds: number) => t("minutes", { m: Math.max(1, Math.round(seconds / 60)) });
/** For long playing times, where single minutes do not matter. */
export const duration = (seconds: number) => (seconds < 5400 ? minutes(seconds) : t("hours", { h: (Math.round(seconds / 1800) / 2).toLocaleString(document.documentElement.lang || undefined) }));
export const monthOf = (at: number) => new Date(at).toLocaleDateString(document.documentElement.lang || undefined, { month: "long", year: "numeric" });
export const day = (at: number) => new Date(at).toLocaleDateString(document.documentElement.lang || undefined, { weekday: "short", day: "numeric", month: "numeric" });
/** 0 is Sunday. */
export const weekdayName = (weekday: number) => new Date(2024, 0, 7 + weekday).toLocaleDateString(document.documentElement.lang || undefined, { weekday: "long" });
/** The time, and the day as well unless it is today. */
export const moment = (at: number) => { const date = new Date(at), today = date.toDateString() === new Date().toDateString(); return date.toLocaleString(document.documentElement.lang || undefined, today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
