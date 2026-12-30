/**
 * Small copies of the covers from Audiobookshelf, Navidrome and the ARD Audiothek, kept in the data folder.
 * A source may need many seconds for a picture it has not touched for long. Nobody should look at grey tiles meanwhile.
 */
import { mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { SourceError, type Source } from "./sources.ts";

export interface Picture { type: string; data: Uint8Array<ArrayBuffer> }
const FRESH = 10 * 60_000, FORGET = 60 * 86_400_000, AT_ONCE = 6, WARM_AT_ONCE = 2;
/** All small pictures share one size, so that a list and a tile need only one copy. */
const SMALL = 300;
/** Larger ones come in few sizes, so a picture is not kept once for every width of a screen. */
const SIZES = [SMALL, 600, 1000];
const sizeFor = (wanted: number) => SIZES.find((size) => size >= wanted) ?? SIZES.at(-1)!;
const NONE = new Uint8Array(0);

export class Covers {
  private loading = new Map<string, Promise<Picture | null>>();
  private free = AT_ONCE;
  private waiting: (() => void)[] = [];
  private warming: Promise<number> | null = null;
  private stopped = false;

  /** `place` names the server and account an id belongs to: another server may use the same id for something else. */
  constructor(private dir: string, private sourceOf: (id: string) => Source, private place: (id: string) => string, private fresh = FRESH) {}

  private path = (id: string, width: number) => join(this.dir, new Bun.CryptoHasher("sha1").update(JSON.stringify([this.place(id), id, width])).digest("hex"));

  /** What is known comes at once, even if it is old. Then the source is asked in the background. Null: there is no picture. */
  async get(id: string, wanted: number): Promise<Picture | null> {
    const width = sizeFor(wanted), path = this.path(id, width), known = await this.read(path);
    if (!known) return this.load(id, width, path);
    if (Date.now() - known.at > this.fresh) this.load(id, width, path).catch(() => { /* the older picture stays */ });
    return known.picture;
  }

  /** The first line is the type, the rest the picture. An empty type means that the source has none. */
  private async read(path: string): Promise<{ at: number; picture: Picture | null } | null> {
    try {
      const [data, { mtimeMs }] = await Promise.all([Bun.file(path).bytes(), stat(path)]), end = data.indexOf(10);
      if (end < 0) return null;
      const type = new TextDecoder().decode(data.subarray(0, end));
      return { at: mtimeMs, picture: type ? { type, data: data.slice(end + 1) } : null };
    } catch { return null; }
  }

  private load(id: string, width: number, path: string): Promise<Picture | null> {
    const running = this.loading.get(path);
    if (running) return running;
    const answer = this.fetch(id, width, path).finally(() => this.loading.delete(path));
    this.loading.set(path, answer);
    return answer;
  }

  private async fetch(id: string, width: number, path: string): Promise<Picture | null> {
    // A source that is slow already does not get faster by asking for sixty pictures at a time.
    if (this.free > 0) this.free--; else await new Promise<void>((next) => this.waiting.push(next));
    try {
      const picture = await this.ask(id, width);
      if (!this.stopped) await this.write(path, picture).catch((error) => console.error(`A cover could not be kept: ${(error as Error).message}`));
      return picture;
    } finally { const next = this.waiting.shift(); if (next) next(); else this.free++; }
  }

  private async ask(id: string, width: number): Promise<Picture | null> {
    try {
      const response = await this.sourceOf(id).cover(id, width), type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim();
      if (!/^image\/(jpeg|png|webp|avif|gif)$/.test(type)) { await response.body?.cancel(); return null; }
      const data = await response.bytes();
      return data.length ? { type, data } : null;
    } catch (error) {
      if (error instanceof SourceError && error.status === 404) return null;
      // The connection may also break in the middle of a picture.
      throw error instanceof SourceError ? error : new SourceError("audiobookshelf", `A cover did not arrive: ${(error as Error).message}`);
    }
  }

  private async write(path: string, picture: Picture | null): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const draft = `${path}.${crypto.randomUUID().slice(0, 8)}.new`;
    await Bun.write(draft, new Blob([`${picture?.type ?? ""}\n`, picture?.data ?? NONE]));
    await rename(draft, path);
  }

  /** Fetches what is still missing, a few at a time, so that a list is complete when somebody opens it for the first time. */
  warm(ids: string[]): Promise<number> {
    return (this.warming ??= this.warmUp(ids).finally(() => { this.warming = null; }));
  }
  private async warmUp(ids: string[]): Promise<number> {
    const left = [...new Set(ids)];
    let found = 0, failed = 0;
    await Promise.all(Array.from({ length: WARM_AT_ONCE }, async () => {
      // A source that keeps failing is left alone until the next round.
      for (let id = left.shift(); id && failed < 5 && !this.stopped; id = left.shift()) {
        const path = this.path(id, SMALL);
        if (await Bun.file(path).exists()) continue;
        try { await this.load(id, SMALL, path); found++; failed = 0; } catch { failed++; }
      }
    }));
    return found;
  }

  /** Pictures nobody has looked at for two months, and leftovers of a crash. */
  async tidy(ids: string[] = []): Promise<void> {
    const keep = new Set(ids.map((id) => this.path(id, SMALL)));
    for (const name of await readdir(this.dir).catch(() => [])) {
      const path = join(this.dir, name), at = (await stat(path).catch(() => null))?.mtimeMs ?? Date.now();
      if (keep.has(path)) continue;
      if (Date.now() - at > (name.endsWith(".new") ? 3_600_000 : FORGET)) await rm(path, { force: true });
    }
  }
  stop(): void { this.stopped = true; }
  /** Only for tests: lets a picture look older than it is. */
  async age(id: string, wanted: number, ms: number): Promise<void> { const at = new Date(Date.now() - ms); await utimes(this.path(id, sizeFor(wanted)), at, at); }
}
