/** Read-only client for Audiobookshelf. */
import { ask, part, SourceError, type Source } from "./sources.ts";
import { episodeNumber, type Chapter } from "./stories.ts";

export interface Book { id: string; title: string; author: string; path: string; series: string; libraryId: string; seconds: number; addedAt: number; audioFiles: number; /** Its place in the series, if the source says so. */ number?: number | null }
/** The number the library gives an episode counts. Only without one the title is read. */
export const numberOf = (book: Pick<Book, "title" | "number">): number | null => book.number ?? episodeNumber(book.title);
/** `size` is null when the source does not tell it. */
export interface BookFile { ino: string; ext: string; size: number | null; seconds: number; title: string }
export interface BookDetail extends Book { files: BookFile[]; chapters: (Chapter & { start: number; end: number })[]; /** The lengths are only roughly known. */ measure?: boolean }

/** A series can be an Audiobookshelf series, an author, or a plain search: many libraries have no series metadata. A programme belongs to the ARD Audiothek. */
export interface SeriesRule { kind: "series" | "author" | "search" | "programme"; value: string }

export interface LibraryInfo { id: string; name: string; count: number; on: boolean }

export function matchesRule(book: Book, rule: SeriesRule): boolean {
  const value = rule.value.trim().toLowerCase();
  if (!value || rule.kind === "programme") return false;
  if (rule.kind === "author") return book.author.toLowerCase() === value;
  if (rule.kind === "series") return book.series.toLowerCase().replace(/\s*#[\d.]+$/, "") === value;
  const haystack = `${book.title} ${book.author} ${book.series} ${book.path}`.toLowerCase();
  return value.split(/\s+/).every((word) => haystack.includes(word));
}

export class Audiobookshelf implements Source {
  private cache?: { key: string; at: number; content: Promise<Content> };
  /** `libraries`: the ones a person has chosen, null as long as nobody was asked. */
  constructor(private config: () => { url: string; token: string; libraries: string[] | null }) {}

  get configured(): boolean { const { url, token } = this.config(); return !!url && !!token; }

  request(path: string, timeoutMs?: number, range?: string): Promise<Response> {
    const { url, token } = this.config();
    if (!url) return Promise.reject(new SourceError("audiobookshelf", "Audiobookshelf is not set up"));
    return ask("audiobookshelf", url.replace(/\/+$/, "") + path, { headers: { Authorization: `Bearer ${token}`, ...part(range) } }, timeoutMs);
  }

  private content(fresh = false): Promise<Content> {
    const { url, token } = this.config(), key = JSON.stringify([url, token]);
    if (!fresh && this.cache?.key === key && Date.now() - this.cache.at < 60_000) return this.cache.content;
    const content = this.load();
    this.cache = { key, at: Date.now(), content };
    content.catch(() => { if (this.cache?.content === content) this.cache = undefined; });
    return content;
  }
  /** Every book the key may see right now, whatever was chosen. */
  allBooks = async () => (await this.content(true)).books;
  /** The books of the chosen libraries. Everything a person can browse or a series follows goes through here. */
  async books(fresh = false): Promise<Book[]> {
    const { libraries, books } = await this.content(fresh), chosen = this.config().libraries;
    // Several libraries and nobody was asked: better nothing than the wrong thing.
    return chosen ? books.filter((book) => chosen.includes(book.libraryId)) : libraries.length > 1 ? [] : books;
  }
  /** Everything a rule finds, in the order of the episode numbers. */
  async episodes(rule: SeriesRule, fresh = false): Promise<Book[]> {
    return (await this.books(fresh)).filter((book) => matchesRule(book, rule))
      .sort((a, b) => (numberOf(a) ?? 1e6) - (numberOf(b) ?? 1e6) || a.title.localeCompare(b.title, "de", { numeric: true }));
  }
  async libraries(fresh = false): Promise<LibraryInfo[]> {
    const { libraries, books } = await this.content(fresh), chosen = this.config().libraries;
    // With a single library there is nothing to choose.
    return libraries.map(({ id, name }) => ({ id, name, count: books.filter((book) => book.libraryId === id).length, on: chosen ? chosen.includes(id) : libraries.length === 1 }));
  }

  private async load(): Promise<Content> {
    const { libraries: all = [] } = (await (await this.request("/api/libraries")).json()) as { libraries?: { id: string; name: string; mediaType: string }[] };
    const libraries = all.filter((library) => library.mediaType === "book");
    const lists = await Promise.all(libraries.map(async (library) => {
      const { results = [] } = (await (await this.request(`/api/libraries/${library.id}/items?limit=0&minified=1`)).json()) as { results?: any[] };
      return results.map(toBook);
    }));
    return { libraries: libraries.map(({ id, name }) => ({ id, name: String(name ?? "") })), books: lists.flat().filter((book) => book.audioFiles > 0) };
  }

  async detail(id: string): Promise<BookDetail> {
    const item = (await (await this.request(`/api/items/${encodeURIComponent(id)}?expanded=1`)).json()) as any;
    const audio = [...(item.media.audioFiles ?? [])].filter((file: any) => !file.exclude).sort((a: any, b: any) => a.index - b.index);
    const marks = (item.media.chapters ?? []).map((c: any) => ({ title: String(c.title ?? ""), start: c.start, end: c.end, seconds: c.end - c.start }));
    const chapters = audio.length === 1 ? coverWholeFile(marks, audio[0].duration) : marks;
    const files = audio.map((file: any, index: number) => ({
      ino: String(file.ino), ext: safeExt(file.metadata.ext), size: file.metadata.size, seconds: file.duration,
      title: String((chapters.length === audio.length ? chapters[index].title : "") || file.metaTags?.tagTitle || file.metadata.filename),
    }));
    return { ...toBook(item), audioFiles: files.length, files, chapters };
  }

  download = (id: string, ino: string, range?: string) => this.request(`/api/items/${encodeURIComponent(id)}/file/${encodeURIComponent(ino)}/download`, 280_000, range);
  cover = (id: string, width?: number) => this.request(`/api/items/${encodeURIComponent(id)}/cover${width ? `?width=${width}&format=jpeg` : "?raw=1"}`, 60_000);
}

/** Chapter marks may leave gaps or belong to another edition. Cutting along them must not lose a second of the file. */
export function coverWholeFile<T extends { start: number; end: number; seconds: number }>(marks: T[], duration: number): T[] {
  if (!(duration > 0)) return marks;
  const inside = [...marks].sort((a, b) => a.start - b.start).filter((mark, i, all) => mark.start < duration && (i === all.length - 1 || all[i + 1]!.start > mark.start));
  return inside.map((mark, i) => { const start = i ? mark.start : 0, end = inside[i + 1]?.start ?? duration; return { ...mark, start, end, seconds: end - start }; });
}

interface Content { libraries: { id: string; name: string }[]; books: Book[] }

/** The ending becomes part of a file name here, so it is a few letters and digits or nothing the source said. */
export function safeExt(raw: unknown): string {
  const ext = String(raw || ".mp3").replace(/^\./, "").toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : "bin";
}

/** "Captain Cork #12" carries the number in the short list, the full entry has it as `sequence`. */
function sequenceOf(meta: any): number | null {
  const raw = String(meta.seriesName ?? "").match(/#(\d+(?:\.\d+)?)$/)?.[1] ?? (Array.isArray(meta.series) ? meta.series.at(-1)?.sequence : undefined);
  const number = raw === undefined || raw === null || raw === "" ? NaN : Number(raw);
  return Number.isFinite(number) ? number : null;
}

function toBook(item: any): Book {
  const meta = item.media.metadata;
  return {
    number: sequenceOf(meta),
    id: item.id, title: meta.title ?? "", author: meta.authorName ?? "", path: item.relPath ?? "", series: meta.seriesName ?? "", libraryId: item.libraryId,
    seconds: item.media.duration ?? 0, addedAt: item.addedAt ?? 0, audioFiles: item.media.numAudioFiles ?? item.media.audioFiles?.length ?? 0,
  };
}
