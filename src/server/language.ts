/** The language of what is written for a box. "Like the device" is decided in a browser, and the server remembers what it came to there. */
export type Spoken = "de" | "en";
export const spokenBy = (settings: { language: string; spoken: string }): Spoken => ((settings.language === "auto" ? settings.spoken : settings.language) === "en" ? "en" : "de");
/** How TeddyCloud names the language of a figure. */
export const TONIE_LANGUAGE: Record<Spoken, string> = { de: "de-de", en: "en-us" };
