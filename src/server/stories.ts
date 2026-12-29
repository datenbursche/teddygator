/** Pure helpers that turn audiobook metadata into episodes, stories and chapters. */

export interface Chapter { title: string; seconds: number }
export interface Story { title: string; seconds: number; chapters: number[] }

const CHAPTER_PREFIX = /^\s*(?:kapitel|chapter|track|teil|part)\s*\d+\s*[:.\-–_]*\s*/i;
const EPISODE_SUFFIX = /\s*[([]\s*(?:folge|episode|ep\.?)\s*\d+\s*[)\]]\s*$/i;
const PART_SUFFIX = /\s*[-–,:]?\s*[([]?\s*(?:teil|part|kapitel|chapter)\s*\d+(?:\s*(?:\/|von|of)\s*\d+)?\s*[)\]]?\s*$/i;

/** "Kapitel 03: The Cave (Folge 9)" -> "The Cave" */
export function storyTitle(raw: string): string {
  const cleaned = raw.replace(CHAPTER_PREFIX, "").replace(EPISODE_SUFFIX, "").replace(PART_SUFFIX, "").trim();
  return cleaned || raw.trim();
}

/** Neighbouring chapters with the same story title form one story. */
export function groupStories(chapters: Chapter[]): Story[] {
  const stories: Story[] = [];
  chapters.forEach((chapter, index) => {
    const title = storyTitle(chapter.title);
    const last = stories.at(-1);
    if (last && last.title === title) {
      last.chapters.push(index);
      last.seconds += chapter.seconds;
    } else stories.push({ title, seconds: chapter.seconds, chapters: [index] });
  });
  return stories;
}

/** Reads the episode number from "Folge 07: x", "07: x", "017/x" or "Folgen 46-48: x". */
export function episodeNumber(title: string): number | null {
  const match = title.match(/^\s*(\d{1,4})\s*[:/]/) ?? title.match(/\b(?:folgen?|episodes?|ep\.?|teil|band|vol\.?)\s*(\d{1,4})/i);
  return match ? Number(match[1]) : null;
}

/** The number of a single episode. "Episodes 1-3" is a bundle, nobody can say what follows it. */
export const singleNumber = (title: string): number | null => (/^\D*\d+\s*(?:[-–—/&+]|bis|to|und|and)\s*\d+/i.test(title) ? null : episodeNumber(title));

/** Splits episodes into groups of `size`. The last group may be incomplete. */
export function groupEpisodes<T>(episodes: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < episodes.length; i += Math.max(1, size)) groups.push(episodes.slice(i, i + Math.max(1, size)));
  return groups;
}

/** "Captain Cork 07". A single audiobook already carries its number in its own title. */
export const nameOf = (item: { title: string; episode: string; parts: { title: string }[] }) => (item.episode && item.title !== item.parts[0]?.title ? `${item.title} ${item.episode}` : item.title);

export function slugify(text: string): string {
  const map: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };
  return text.toLowerCase().replace(/[äöüß]/g, (c) => map[c]!).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "story";
}

/** An audio file in TeddyCloud that is not one of our stories. `file`: nobody knows its title. */
export interface StoredFile { path: string; source: string; model: string; series: string; episode: string; picture: string; tracks: string[]; seconds: number; chips: number; kind: "own" | "bought" | "file" }
/** Its title, or else the file name, unless that is just a number. Empty: nothing is known. */
export const storedName = (file: StoredFile): string => [...new Set([file.series, file.episode])].filter(Boolean).join(" ") || file.model || (/^\d+\.taf$/i.test(file.path.split("/").at(-1)!) ? "" : file.path.split("/").at(-1)!.replace(/\.taf$/i, ""));
