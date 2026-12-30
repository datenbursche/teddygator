/** What all places that stories come from have in common. The start of an id says which one it belongs to. */
import type { Audiobookshelf, Book, BookDetail, SeriesRule } from "./audiobookshelf.ts";
import type { Ard } from "./ard.ts";
import type { Navidrome } from "./navidrome.ts";
import type { Uploads } from "./uploads.ts";

export type SourceName = "audiobookshelf" | "ard" | "navidrome" | "own" | "radio";
/** `code` tells the page which source did not deliver. */
export class SourceError extends Error {
  constructor(public code: SourceName, message: string, /** What the source answered, if it did. */ public status?: number, /** Nobody answered at all. */ public silent = false) { super(message); }
  /** For the page: whether the address or the key is the problem, where that can be told apart. */
  get shown(): string {
    if (this.silent && this.code !== "own") return `${this.code}-unreachable`;
    if (this.code !== "audiobookshelf" && this.code !== "navidrome") return this.code;
    return this.status === 401 ? `${this.code}-rejected` : this.status === 403 ? `${this.code}-forbidden` : this.status === 404 ? `${this.code}-elsewhere` : this.code;
  }
}

export interface Source {
  readonly configured: boolean;
  episodes(rule: SeriesRule, fresh?: boolean): Promise<Book[]>;
  detail(id: string): Promise<BookDetail>;
  /** `range` asks for a part, for example "bytes=0-99". Not every source can do that. */ download(id: string, ino: string, range?: string): Promise<Response>;
  cover(id: string, width?: number): Promise<Response>;
}

export const isMusic = (id: string) => /^(album|list|song)-/.test(id);
export const isOwn = (id: string) => /^own-/.test(id);
export const isArd = (id: string) => /^(ard|show)-/.test(id);
/** What is on the shelf without belonging to a series, in the order of the shelves. The same words as on the page for adding. */
export const KINDS_ON_SHELF = ["books", "ard", "music", "mixtape", "own", "live"] as const;
export function kindOf(item: { parts: { bookId: string }[]; live?: unknown }): (typeof KINDS_ON_SHELF)[number] {
  const id = item.parts[0]?.bookId ?? "";
  return item.live ? "live" : isOwn(id) ? "own" : isArd(id) ? "ard" : /^song-/.test(id) ? "mixtape" : isMusic(id) ? "music" : "books";
}

export class Sources {
  constructor(readonly books: Audiobookshelf, readonly ard: Ard, readonly music: Navidrome, readonly own: Uploads) {}
  of = (id: string): Source => (isMusic(id) ? this.music : isOwn(id) ? this.own : isArd(id) ? this.ard : this.books);
  ofRule = (rule: SeriesRule): Source => (rule.kind === "programme" ? this.ard : this.books);
}

/** Writes an answer to a file and returns its size. `Bun.write(path, response)` never comes back for many streamed answers (Bun 1.3.8). */
export async function save(response: Response, path: string): Promise<number> {
  const file = Bun.file(path).writer();
  let size = 0;
  try {
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) { size += chunk.byteLength; file.write(chunk); await file.flush(); }
  } finally { await file.end(); }
  return size;
}

export const part = (range?: string): Record<string, string> => (range ? { Range: range } : {});

/** Fetches with a time limit. Whatever goes wrong is reported as a problem of that source. */
export async function ask(code: SourceName, url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (error) { throw new SourceError(code, `${code} did not answer: ${(error as Error).message}`, undefined, true); }
  if (!response.ok) throw new SourceError(code, `${code} answered ${response.status}`, response.status);
  return response;
}
