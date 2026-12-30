/** The shelf: which stories exist, and the background work that makes them ready for a chip. */
import { isDue, profileOf, troubleAgain } from "./rhythm.ts";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { matchesRule, numberOf, type Book, type BookDetail, type SeriesRule } from "./audiobookshelf.ts";
import { classify } from "./mapping.ts";
import { isArd, isMusic, save, SourceError, type Sources } from "./sources.ts";
import { spokenBy, TONIE_LANGUAGE } from "./language.ts";
import type { Live } from "./live.ts";
import { groupEpisodes, groupStories, slugify } from "./stories.ts";
import type { Item, Part, Series, Store } from "./store.ts";
import { RUID, TeddyCloudError, type CustomTonie, type TeddyCloud } from "./teddycloud.ts";

export const DIR = "teddygator";
/** TeddyCloud takes at most 99 source files for one story. */
export const MAX_CHAPTERS = 99;
/** A finished file may be this much shorter than its source before it is rejected. */
export const TOLERANCE_SECONDS = 1;

export class PrepareError extends Error { constructor(public code: "too-many-chapters" | "nothing-selected" | "too-short" | "chapters-missing" | "download" | "upload" | "too-late" | "split" | "book-changed", detail = "") { super(detail || code); } }
/** Tells how many seconds of sound a file really holds. */
export type Meter = (path: string) => Promise<number>;
export type Splitter = (input: string, chapters: { start: number; end: number }[], outDir: string) => Promise<string[]>;

/**
 * What a source delivers may claim to be anything. A playlist dressed up as an audiobook could make ffmpeg open other files or addresses,
 * so only real sound containers are read, and nothing but the file itself. Wider than the list for own recordings, because music collections hold rarer formats.
 */
export const SOUND_ONLY = ["-protocol_whitelist", "file,pipe", "-format_whitelist", "mp3,aac,mov,ogg,flac,wav,w64,aiff,asf,matroska,caf,amr,ac3,eac3,dts,wv,ape,mpc,mpc8,tta,tak,dsf,iff,rm"];

const newId = () => crypto.randomUUID().slice(0, 8);
const pad = (n: number) => String(n).padStart(2, "0");

/** Cuts one long file into chapters without touching the source. */
export const ffmpegSplit: Splitter = async (input, chapters, outDir) => {
  const names: string[] = [];
  for (const [index, chapter] of chapters.entries()) {
    const name = join(outDir, `cut-${pad(index + 1)}.flac`);
    const run = Bun.spawn(["ffmpeg", "-v", "error", "-y", ...SOUND_ONLY, "-ss", String(chapter.start), "-t", String(chapter.end - chapter.start), "-i", input, "-vn", "-map", "0:a:0", "-c:a", "flac", name], { stdout: "ignore", stderr: "pipe" });
    if (await run.exited) throw new PrepareError("split", (await new Response(run.stderr).text()).slice(0, 300));
    names.push(name);
  }
  return names;
};

/** Decodes the whole file: the length written in its header may be a guess. */
export const ffmpegMeter: Meter = async (path) => {
  const run = Bun.spawn(["ffmpeg", "-v", "error", "-nostats", "-progress", "pipe:1", ...SOUND_ONLY, "-i", path, "-map", "0:a:0", "-f", "null", "-"], { stdout: "pipe", stderr: "ignore" });
  const seconds = Number((await new Response(run.stdout).text()).match(/out_time_us=(\d+)/g)?.at(-1)?.slice(12)) / 1e6;
  if (await run.exited || !(seconds > 0)) throw new PrepareError("download", "The file cannot be played");
  return seconds;
};

const behindOf = (item: Item, chips: number) => (chips ? { behind: chips, behindSince: item.behindSince ?? Date.now() } : { behind: undefined, behindSince: undefined, behindTold: undefined });
interface Loaded { part: Part; book: BookDetail }
/** 1,2,3 is "01–03", but 1,3,5 is "01, 03, 05". */
function episodeLabel(numbers: (number | null)[]): string {
  const known = numbers.filter((n) => n != null);
  if (!known.length) return "";
  const inRow = known.length === numbers.length && known.every((n, i) => n === known[0]! + i);
  return known.length > 1 && inRow ? `${pad(known[0]!)}–${pad(known.at(-1)!)}` : [...new Set(known)].map(pad).join(", ");
}

export class Library {
  private running: Promise<void> | null = null;
  constructor(private store: Store, private cloud: TeddyCloud, private sources: Sources, private workDir: string, private split: Splitter = ffmpegSplit, private measure: Meter = ffmpegMeter) {}

  private async part(bookId: string): Promise<Loaded> {
    const book = await this.sources.of(bookId).detail(bookId);
    const source = book.files.length === 1 && book.chapters.length > 1 ? book.chapters : book.files;
    return { book, part: { bookId, title: book.title, ...(book.addedAt ? { at: book.addedAt } : {}), stories: groupStories(source).map((story) => ({ ...story, on: true })) } };
  }

  async addBook(bookId: string, seriesId: string | null = null, prepare = true): Promise<Item> {
    const existing = this.store.items().find((item) => item.parts.length === 1 && item.parts[0]!.bookId === bookId);
    if (existing && !isMusic(bookId)) return existing;
    const loaded = await this.part(bookId);
    if (!existing) return this.create([loaded], seriesId, prepare);
    // Playlists change. Asking for one again means its present content.
    const item = this.need(existing.id);
    if (item.state === "queued" || item.state === "preparing" || outline(loaded.part) === outline(item.parts[0]!)) return item;
    Object.assign(item, { parts: [keepChoice(loaded.part, item.parts[0]!)], state: "new", error: "" });
    item.seconds = playing(item);
    this.store.saveItem(item);
    return item;
  }

  /** A recording that was polished again replaces what the shelf knows of it. Chips play the older file until the new one is ready. */
  async addOwn(bookId: string, cover: string): Promise<Item> {
    const loaded = await this.part(bookId), before = this.store.items().find((item) => item.parts[0]?.bookId === bookId);
    if (!before) { const item = this.create([loaded], null, true, "queued", [], { title: loaded.book.title, cover }); void this.work(); return item; }
    if (before.state === "preparing" && !this.stop(before.id)) throw new PrepareError("too-late");
    Object.assign(before, { title: loaded.book.title, cover, parts: [keepChoice(loaded.part, before.parts[0]!)], state: "queued", step: "", error: "" });
    before.seconds = playing(before);
    this.store.saveItem(before);
    void this.work();
    return before;
  }

  /** Endless content is ready at once, nothing is converted. */
  addLive(title: string, cover: string, live: Live): Item {
    const item: Item = { id: newId(), seriesId: null, episode: "", title, parts: [], state: "ready", step: "", error: "", source: "", model: "", seconds: 0, createdAt: Date.now(), seen: true, cover, live };
    this.store.saveItem(item);
    return item;
  }
  /** The chip shows name and picture in TeddyCloud like every other. The address depends on where TeddyGator is reached. */
  async registerLive(item: Item, source: string): Promise<Item> {
    const model = item.model || `TG live-${slugify(item.title)}-${item.id}`, picture = item.picture ?? (item.cover ? await this.uploadCover(item.cover, `live-${item.id}`) : "");
    if (!item.model) await this.cloud.upsertTonie({ model, audio_id: [], hash: [], series: item.title, episodes: "", tracks: [], language: TONIE_LANGUAGE[spokenBy(this.store.settings())], pic: picture });
    const next = { ...this.need(item.id), model, picture, source };
    this.store.saveItem(next);
    return next;
  }

  /** Single songs in the order somebody has chosen. */
  async addMixtape(name: string, songs: string[]): Promise<Item> {
    const loaded: Loaded[] = [];
    for (const id of songs) loaded.push(await this.part(id));
    return this.create(loaded, null, false, "new", [], { title: name });
  }

  private create(books: Loaded[], seriesId: string | null, prepare: boolean, state: Item["state"] = prepare ? "queued" : "new", chosen: Part[] = [], more: Partial<Item> = {}): Item {
    const loaded = books.map(({ book, part }) => { const before = chosen.find((entry) => entry.bookId === book.id); return { book, part: before ? keepChoice(part, before) : part }; });
    const first = loaded[0]!.book, episode = more.title || isMusic(first.id) ? "" : episodeLabel(loaded.map(({ book }) => numberOf(book)));
    const series = seriesId ? this.store.series().find((entry) => entry.id === seriesId) : null;
    // Name and picture come from the earliest episode, whichever plays first.
    if (series?.latestFirst && loaded.length > 1) { more = { cover: first.id, ...more }; loaded.reverse(); }
    const item: Item = {
      id: newId(), seriesId, episode,
      // Without a number, only its own title tells an episode from the others.
      title: series ? (episode ? series.name : first.title) : first.series.replace(/\s*#[\d.]+$/, "") || first.title, parts: loaded.map(({ part }) => part), state, step: "", error: "", source: "", model: "",
      seconds: 0, createdAt: Date.now(), seen: false, ...more,
    };
    item.seconds = playing(item);
    this.store.saveItem(item);
    return item;
  }

  /** `take`: put all known episodes on the shelf, only follow new ones from now on, or keep one story with the newest. */
  async addSeries(name: string, rule: SeriesRule, perChip: number, auto: boolean, take: "all" | "new" | "newest" | string[], latestFirst = false, rhythm: Pick<Series, "every" | "weekday"> = {}, /** Whether a chip that is not full yet waits for the next ones. */ wait = true): Promise<Series> {
    const series: Series = { id: newId(), name, rule, perChip: Math.min(9, Math.max(1, Math.round(perChip))), auto, createdAt: Date.now(), skipped: [], latestFirst };
    if (take === "newest") {
      Object.assign(series, { newest: true, ...rhythm });
      this.store.saveSeries(series);
      try { await this.refresh(series); } catch (error) { this.store.removeSeries(series.id); throw error; }
      return series;
    }
    const books = await this.episodes(rule);
    const wanted = take === "all" ? books : take === "new" ? [] : books.filter((book) => take.includes(book.id));
    // Everything else counts as known, so only later arrivals are picked up.
    series.skipped = books.filter((book) => !wanted.includes(book)).map((book) => book.id);
    this.store.saveSeries(series);
    try { await this.addEpisodes(series, wanted, auto, wait); }
    catch (error) {
      for (const item of this.store.items()) if (item.seriesId === series.id) this.store.removeItem(item.id);
      this.store.removeSeries(series.id);
      throw error;
    }
    return series;
  }

  /** Taken off the shelf means: do not bring it back by yourself. The file stays, chips may still play it. */
  remove(id: string): void {
    const item = this.need(id), series = this.store.series().find((entry) => entry.id === item.seriesId);
    if (series?.newest) this.store.removeSeries(series.id);
    else if (series) this.store.saveSeries({ ...series, skipped: [...new Set([...series.skipped, ...item.parts.map((part) => part.bookId)])] });
    this.store.removeItem(id);
  }

  episodes = (rule: SeriesRule, fresh = false): Promise<Book[]> => this.sources.ofRule(rule).episodes(rule, fresh);

  /** Fills the one story of a "newest" series with the latest episodes. Returns whether something changed. */
  async refresh(series: Series, byItself = false): Promise<boolean> {
    const find = () => this.store.items().find((item) => item.seriesId === series.id), busy = (item?: Item) => item?.state === "queued" || item?.state === "preparing";
    const all = await this.episodes(series.rule, true), latest = all.slice(-series.perChip), before = find();
    // From here on in playing order.
    if (series.latestFirst) latest.reverse();
    /* While a new file is being made the trouble stays noted, so the count of tries goes on. */ const looked = (making = false) => { const now = this.store.series().find((entry) => entry.id === series.id); if (now) this.store.saveSeries({ ...now, checkedAt: Date.now(), changed: undefined, held: byItself ? now.held : undefined, profile: profileOf(all.map((book) => ({ at: book.addedAt, seconds: book.seconds }))), trouble: making ? now.trouble : undefined }); };
    if (!latest.length) { if (!before) throw new PrepareError("nothing-selected", "The programme has no episodes"); looked(); return false; }
    if (before?.parts.map((part) => part.bookId).join() === latest.map((book) => book.id).join()) {
      if (before.parts.some((part) => !part.at)) this.store.saveItem({ ...before, parts: before.parts.map((part, i) => ({ ...part, at: latest[i]!.addedAt || undefined })) });
      const again = before.state === "failed";
      if (again) this.store.saveItem({ ...this.need(before.id), state: "queued", step: "", error: "" });
      looked(again || busy(before));
      return again;
    }
    if (byItself && !series.changed && before && series.held === all.at(-1)!.id) { looked(before.state === "failed"); return false; }
    const loaded: Loaded[] = [], parts: Part[] = [];
    // Episodes that are already there need not be asked for again. A run compares them with the source anyway.
    for (const book of latest) {
      const known = before?.parts.find((part) => part.bookId === book.id);
      if (known) { parts.push({ ...known, at: known.at ?? (book.addedAt || undefined) }); continue; }
      const one = await this.part(book.id);
      loaded.push(one); parts.push(one.part);
    }
    // Somebody may have dropped the series or started the story while the episodes were loading.
    const now = this.store.series().find((entry) => entry.id === series.id);
    // Whoever changed the settings again in the meantime brings the right episodes along.
    if (!now || now.perChip !== series.perChip || !!now.latestFirst !== !!series.latestFirst) return false;
    const item = find();
    if (before && !item) return false;
    // A run that is just being finished is followed by the next one, see drain.
    if (item?.state === "preparing" && !this.stop(item.id)) return false;
    if (!item) { looked(true); this.create(series.latestFirst ? loaded.reverse() : loaded, series.id, true, "queued", [], { title: series.name, rolling: true, cover: `show-${series.rule.value}` }); return true; }
    if (item.state === "ready" && item.source && !item.made?.parts) item.made = madeOf(item);
    Object.assign(item, { parts, state: "queued", step: "", error: "" });
    item.seconds = playing(item);
    if (item.source && item.made?.key === contentOf(item)) Object.assign(item, { state: "ready", seconds: item.made.seconds });
    looked(item.state === "queued");
    this.store.saveItem(item);
    return true;
  }

  /** Chips with an older file of a rolling story get the current one. Files nobody plays any more are removed after a while. */
  async follow(item: Item): Promise<void> {
    if (!item.rolling || !item.source || !item.old?.length) return;
    const old = new Set(item.old.map((entry) => entry.source)), needed = new Set<string>(), late = new Set<string>(), boxes = await this.cloud.boxes();
    if (!boxes.length) return;
    let chips = 0;
    for (const box of boxes) for (const tag of await this.cloud.tags(box.id)) {
      chips++;
      if (!old.has(tag.source) || !RUID.test(tag.ruid)) continue;
      try {
        const chip = await this.cloud.chip(tag.ruid, box.id);
        if (!old.has(chip.source)) continue;
        if (classify(chip) !== "used") { needed.add(chip.source); continue; }
        await this.cloud.writeChip(tag.ruid, box.id, { source: item.source, tonie_model: item.model, live: false, nocloud: true, hide: chip.hide, claimed: true });
      } catch (error) { needed.add(tag.source); late.add(tag.ruid); console.error(`Chip ${tag.ruid} keeps the older episode: ${(error as Error).message}`); }
    }
    const left: NonNullable<Item["old"]> = [];
    for (const entry of item.old) {
      const path = entry.source.replace(/^lib:\/\//, "");
      // A list without a single chip says nothing about who plays what: the folder of the chips may just be out of reach.
      if (!chips || needed.has(entry.source) || Date.now() - entry.since < this.keepOldMs || !/^teddygator\/[^/\\]+\.taf$/.test(path) || path.includes("..")) left.push(entry);
      else await this.cloud.deleteFile(path).catch(() => left.push(entry));
    }
    const now = this.store.item(item.id);
    if (now) this.store.saveItem({ ...now, ...behindOf(now, late.size), old: [...left, ...(now.old ?? []).filter((entry) => !old.has(entry.source))] });
  }
  /** TeddyCloud did not even tell which chips there are. It is tried again with the next look. */
  private behind(id: string, message: string): void {
    console.error(message);
    const item = this.store.item(id);
    if (item?.old?.length) this.store.saveItem({ ...item, ...behindOf(item, item.behind || 1) });
  }
  /** A box may still be loading the older file, or somebody is just putting it on a chip. */
  keepOldMs = 60 * 60_000;

  /** Only chosen libraries are visible. What already lies in a newly chosen one is not news for followed series. */
  async chooseLibraries(ids: string[]): Promise<void> {
    const before = this.store.settings().audiobookshelfLibraries, added = before ? ids.filter((id) => !before.includes(id)) : [];
    if (added.length) {
      const books = (await this.sources.books.allBooks()).filter((book) => added.includes(book.libraryId));
      for (const series of this.store.series()) {
        const old = books.filter((book) => matchesRule(book, series.rule)).map((book) => book.id);
        if (old.length) this.store.saveSeries({ ...series, skipped: [...new Set([...series.skipped, ...old])] });
      }
    }
    this.store.saveSettings({ audiobookshelfLibraries: ids });
  }

  private async addEpisodes(series: Series, books: Book[], prepare: boolean, wait = true): Promise<void> {
    if (!books.length) return;
    const waiting = () => this.store.items().find((item) => item.seriesId === series.id && item.state === "waiting");
    const loaded = new Map<string, Loaded>(), load = async (id: string) => { if (!loaded.has(id)) loaded.set(id, await this.part(id)); };
    for (const book of books) await load(book.id);
    for (let open = waiting(); open?.parts.some((part) => !loaded.has(part.bookId)); open = waiting()) for (const part of open.parts) await load(part.bookId);
    // Nothing waits from here on, so nobody can start or change the open group in between.
    const open = waiting(), kept = open?.parts.map((part) => part.bookId) ?? [], ids = [...(series.latestFirst ? kept.reverse() : kept), ...books.map((book) => book.id)];
    for (const group of groupEpisodes(ids, series.perChip))
      this.create(group.map((id) => loaded.get(id)!), series.id, prepare, wait && group.length < series.perChip ? "waiting" : undefined, open?.parts);
    if (open) this.store.removeItem(open.id);
  }

  /** Which episode plays first. A story that follows the programme is prepared again, others keep their order. */
  setOrder(series: Series, latestFirst: boolean): void {
    if (!!series.latestFirst === latestFirst) return;
    series.latestFirst = latestFirst;
    for (const item of this.store.items()) if (item.seriesId === series.id && item.state === "waiting") this.store.saveItem({ ...item, parts: [...item.parts].reverse() });
  }

  /** Looks for new episodes of all watched series. Returns how many were found. */
  async watch(): Promise<number> {
    let found = 0;
    // One source that does not answer must not keep the others waiting.
    const attempt = async (what: string, work: () => Promise<void>) => { try { await work(); } catch (error) { console.error(`${what}: ${(error as Error).message}`); } };
    for (const series of this.store.series().filter((entry) => (entry.auto || (entry.newest && entry.changed)) && this.sources.ofRule(entry.rule).configured)) await attempt(`Looking for news of ${series.id} failed`, async () => {
      if (series.newest && !isDue(series)) return;
      if (series.newest) {
        try { if (await this.refresh(series, true)) found++; } catch (error) { this.trouble(series.id, errorCode(error)); throw error; }
        return;
      }
      const known = new Set([...series.skipped, ...this.store.items().flatMap((item) => item.parts.map((part) => part.bookId))]);
      // Only the latest episodes of a programme are listed. An old one that moves up into the list is no news.
      const fresh = (await this.episodes(series.rule, true)).filter((book) => !known.has(book.id) && (series.rule.kind !== "programme" || book.addedAt > series.createdAt));
      await this.addEpisodes(series, fresh, true);
      found += fresh.length;
    });
    for (const item of this.store.items().filter((entry) => entry.old?.length)) await attempt(`Tidying up after ${item.id} failed`, () => this.follow(item).catch((error) => { this.behind(item.id, `Chips of ${item.id} follow later`); throw error; }));
    // During a run its own file is on the list as well.
    if (!this.running) await attempt("Removing unfinished files failed", () => this.tidy());
    await attempt("Looking for new covers failed", () => this.renewCovers());
    return found;
  }

  toggleStory(id: string, part: number, story: number, on: boolean): Item {
    const item = this.need(id);
    const entry = item.parts[part]?.stories[story];
    if (!entry) throw new Error("Unknown story");
    if (item.state === "queued" || item.state === "preparing") throw new Error("Already being prepared");
    entry.on = on;
    item.seconds = playing(item);
    if (item.state === "ready" || item.state === "failed") { item.state = "new"; item.error = ""; }
    this.store.saveItem(item);
    return item;
  }

  prepare(id: string): Item {
    const item = this.need(id);
    if (item.state === "ready" || item.state === "queued" || item.state === "preparing") return item;
    if (!selected(item).length) throw new PrepareError("nothing-selected");
    Object.assign(item, { state: "queued", error: "", step: "" });
    this.store.saveItem(item);
    void this.work();
    return item;
  }

  need(id: string): Item { const item = this.store.item(id); if (!item) throw new Error("Unknown story"); return item; }

  /** One story at a time: encoding is the slow part and TeddyCloud runs on small machines. */
  work(): Promise<void> {
    return (this.running ??= this.drain().finally(() => { this.running = null; }));
  }
  private async drain(): Promise<void> {
    for (;;) {
      const item = this.store.items().filter((entry) => entry.state === "queued").at(-1);
      if (!item) return;
      try {
        await this.run(item);
        // Settings that changed meanwhile do not wait for the next look.
        const series = this.store.series().find((entry) => entry.id === item.seriesId);
        if (series?.newest && series.changed) await this.refresh(series).catch((error) => { this.trouble(series.id, errorCode(error)); });
      } catch (error) {
        // The story already has other episodes and its new state.
        if (error instanceof Stopped) continue;
        console.error(`Preparing ${item.id} failed: ${(error as Error).message}`);
        this.store.saveItem({ ...item, state: "failed", step: "", error: errorCode(error) });
        if (item.rolling) this.trouble(item.seriesId, errorCode(error));
      }
    }
  }

  private trouble(id: string | null, code: string | null): void {
    const series = this.store.series().find((entry) => entry.id === id);
    if (series?.newest) this.store.saveSeries({ ...series, trouble: code ? troubleAgain(code, series.trouble) : undefined });
  }

  /** The run in progress, as long as it can still be given up. */
  private current: { id: string; stop: AbortController } | null = null;
  private stop(id: string): boolean {
    if (this.current?.id !== id) return false;
    this.current.stop.abort();
    return true;
  }

  /** Gives up a preparation. The chip keeps what it plays, so a rolling story goes back to that, along with the settings it was made with. */
  cancel(id: string): void {
    const item = this.need(id), made = item.made;
    if (item.state !== "queued" && !(item.state === "preparing" && this.stop(id))) throw new PrepareError("too-late");
    const series = item.rolling ? this.store.series().find((entry) => entry.id === item.seriesId) : undefined;
    if (series) this.store.saveSeries({ ...series, held: (series.latestFirst ? item.parts[0] : item.parts.at(-1))!.bookId, changed: undefined, trouble: undefined, ...(made?.parts ? { perChip: made.parts.length, latestFirst: made.latestFirst } : {}) });
    Object.assign(item, { state: "new", step: "", error: "" }, item.source && made?.parts ? { state: "ready", parts: made.parts, seconds: made.seconds } : {});
    this.store.saveItem(item);
  }

  private async run(item: Item): Promise<void> {
    const stop = new AbortController(), current = { id: item.id, stop }, check = () => { if (stop.signal.aborted) throw new Stopped(); };
    this.current = current;
    try { await this.make(item, stop.signal, check, () => { check(); this.current = null; }); }
    catch (error) { check(); throw error; }
    finally { if (this.current === current) this.current = null; }
  }

  /** `check` throws once the run is given up. From `settle` on it is finished in any case. */
  private async make(item: Item, stop: AbortSignal, check: () => void, settle: () => void): Promise<void> {
    const step = (name: string) => { check(); const saved = this.store.item(item.id); item.seen = saved?.seen ?? item.seen; item.old = saved?.old; item.frozen = saved?.frozen; item.title = saved?.title ?? item.title; item.state = "preparing"; item.step = name; this.store.saveItem(item); };
    const chapters = selected(item).reduce((sum, story) => sum + story.chapters.length, 0);
    if (!chapters) throw new PrepareError("nothing-selected");
    if (chapters > MAX_CHAPTERS) throw new PrepareError("too-many-chapters", `${chapters} chapters`);
    // The id names a folder that is emptied before and after the run. It must never lead out of the work folder.
    if (!/^[\w-]+$/.test(item.id)) throw new PrepareError("download", "The story has an id that is no name for a folder");

    const local = join(this.workDir, item.id), remote = `${DIR}/tmp-${item.id}`;
    const base = `${slugify(item.title)}${item.episode ? `-${slugify(item.episode)}` : ""}-${newId()}`, target = `${DIR}/${base}.taf`;
    const uploaded: string[] = [];
    let finished = false;
    // From here on the story counts as busy and cannot be removed any more.
    step("fetching");
    await this.sweep(remote);
    this.store.unfinished.add(target);
    await rm(local, { recursive: true, force: true });
    await mkdir(local, { recursive: true });
    try {
      step("fetching");
      const { files, seconds } = await this.fetchChapters(item, local, check);

      step("uploading");
      await this.cloud.ensureDir(DIR);
      await this.cloud.ensureDir(remote);
      const sizes = new Map<string, number>();
      for (const [index, path] of files.entries()) {
        check();
        const name = `${pad(index + 1)}.${path.split(".").pop()}`, file = Bun.file(path);
        uploaded.push(name); sizes.set(name, file.size);
        await this.cloud.upload(remote, name, file);
      }
      const there = new Map((await this.cloud.files(remote)).map((file) => [file.name, file.size]));
      for (const [name, size] of sizes) if (there.get(name) !== size) throw new PrepareError("upload", `${name}: ${there.get(name)} of ${size} bytes`);

      step("encoding");
      await this.cloud.encode(uploaded.map((name) => `${remote}/${name}`), target, stop);

      step("checking");
      const made = (await this.cloud.files(DIR)).find((file) => file.name === `${base}.taf`), header = made?.tafHeader;
      if (!header) throw new PrepareError("chapters-missing", "The finished file is missing");
      if (header.trackSeconds?.length !== files.length) throw new PrepareError("chapters-missing", `${header.trackSeconds?.length ?? "unknown"} of ${files.length} chapters`);
      const actual = await this.cloud.playingSeconds(target, made?.size);
      // Converting rounds every chapter down to whole Opus frames. 15 songs lost 1.3 s that way.
      if (seconds - actual > Math.max(TOLERANCE_SECONDS, files.length * 0.12)) throw new PrepareError("too-short", `${(seconds - actual).toFixed(1)} s missing`);

      settle();
      step("registering");
      // A rolling story keeps its entry and picture in TeddyCloud, otherwise every day would add one.
      const model = (item.rolling && item.model) || `TG ${base}`;
      const picture = (item.rolling && (this.store.item(item.id)?.picture ?? item.picture)) || await this.uploadCover(coverOf(item), base);
      await this.cloud.upsertTonie({
        model, audio_id: [String(header.audioId)], hash: [header.sha1Hash], series: item.title, episodes: item.episode ? `${spokenBy(this.store.settings()) === "en" ? "Episode" : "Folge"} ${item.episode}` : "",
        tracks: selected(item).map((story) => story.title), language: TONIE_LANGUAGE[spokenBy(this.store.settings())], pic: picture,
      });
      if (item.rolling && item.source) item.old = [...(this.store.item(item.id)?.old ?? []), { source: item.source, since: Date.now() }];
      Object.assign(item, { state: "ready", step: "", error: "", source: `lib://${target}`, model, picture, seconds: actual, ...(item.rolling ? { renewedAt: Date.now(), made: { ...madeOf(item), seconds: actual } } : {}) });
      this.store.unfinished.remove(target);
      this.store.saveItem(item);
      finished = true;
      if (item.rolling) this.trouble(item.seriesId, null);
      await this.follow(item).catch((error) => this.behind(item.id, `Chips of ${item.id} follow later: ${(error as Error).message}`));
    } finally {
      await rm(local, { recursive: true, force: true });
      // Only files created in this run are removed again.
      for (const name of uploaded) await this.cloud.deleteFile(`${remote}/${name}`).catch(() => {});
      await this.cloud.deleteDir(remote).catch(() => {});
      if (!finished) await this.tidy().catch(() => {});
    }
  }

  /** Removes audio files that never passed the checks. TeddyCloud may still be writing one when it answers again, so each is remembered for a day. */
  async tidy(): Promise<void> {
    const list = this.store.unfinished.all();
    if (!list.length) return;
    const there = new Set((await this.cloud.files(DIR)).map((file) => `${DIR}/${file.name}`)), used = new Set(this.store.items().flatMap((item) => [item.source, ...(item.old ?? []).map((entry) => entry.source)]));
    for (const { path, since } of list) {
      if (used.has(`lib://${path}`)) { this.store.unfinished.remove(path); continue; }
      if (there.has(path)) await this.cloud.deleteFile(path).catch(() => {});
      else if (Date.now() - since > 86_400_000) this.store.unfinished.remove(path);
    }
  }

  /** What an interrupted run of the same story left behind. Both names contain ids that only we use. */
  private async sweep(remote: string): Promise<void> {
    await this.tidy().catch(() => {});
    if (!(await this.cloud.files(DIR).catch(() => [])).some((file) => `${DIR}/${file.name}` === remote)) return;
    for (const file of await this.cloud.files(remote)) if (!file.isDir) await this.cloud.deleteFile(`${remote}/${file.name}`).catch(() => {});
  }

  private async fetchChapters(item: Item, dir: string, check: () => void): Promise<{ files: string[]; seconds: number }> {
    const files: string[] = [];
    let seconds = 0;
    for (const [index, part] of item.parts.entries()) {
      const wanted = part.stories.filter((story) => story.on).flatMap((story) => story.chapters);
      if (!wanted.length) continue;
      check();
      const { part: now, book } = await this.part(part.bookId);
      if (outline(now) !== outline(part)) {
        // Chapter numbers would point to other audio. Show the new list and let the person look at it.
        item.parts[index] = keepChoice(now, part);
        throw new PrepareError("book-changed");
      }
      const load = async (file: BookDetail["files"][number], name: string) => {
        const path = join(dir, name), response = await this.sources.of(book.id).download(book.id, file.ino), announced = file.size ?? (Number(response.headers.get("content-length")) || null);
        const size = await save(response, path).catch((error) => { throw new PrepareError("download", (error as Error).message); });
        if (!size || (announced && size !== announced)) throw new PrepareError("download", `${size} of ${announced} bytes`);
        return path;
      };
      if (book.files.length === 1 && book.chapters.length > 1) {
        const cuts = join(dir, `book-${index}`);
        await mkdir(cuts);
        const input = await load(book.files[0]!, `book-${index}.${book.files[0]!.ext}`);
        const chapters = wanted.map((n) => book.chapters[n]!);
        files.push(...(await this.split(input, chapters, cuts)));
        seconds += chapters.reduce((sum, chapter) => sum + chapter.seconds, 0);
      } else for (const n of wanted) {
        const file = book.files[n];
        if (!file) throw new PrepareError("download", "The audiobook changed in the meantime");
        const path = await load(file, `${index}-${pad(n + 1)}.${file.ext}`);
        files.push(path);
        seconds += book.measure ? await this.measure(path) : file.seconds;
      }
    }
    return { files, seconds };
  }

  /** The name tells what the picture looks like. A changed cover gets a new address, so no browser goes on showing the old one. */
  private async uploadCover(bookId: string, base: string, before = ""): Promise<string> {
    const image = await this.sources.of(bookId).cover(bookId, 800).then((response) => response.blob()).catch((error) => { if (before) throw error; return null; });
    if (!image?.size || !image.type.startsWith("image/")) return before;
    const name = `${base}-${fingerprint(await image.arrayBuffer())}.${image.type.includes("png") ? "png" : image.type.includes("webp") ? "webp" : "jpg"}`, path = `/library/coverart/${name}`;
    if (path === before) return before;
    await this.cloud.ensureDir("coverart");
    await this.cloud.upload("coverart", name, image);
    return path;
  }

  /** TeddyCloud holds a copy of every cover. It is replaced when the source has another one by now; the sound stays as it is. */
  async renewCovers(): Promise<void> {
    const silent = new Set<unknown>();
    let entries: CustomTonie[] | null = null;
    for (const { id } of this.store.items()) {
      // Whatever is being prepared brings its cover along.
      if (this.running) return;
      const item = this.store.item(id), cover = item && coverOf(item);
      if (!item?.model || !item.picture || !cover || isArd(cover) || silent.has(this.sources.of(cover))) continue;
      try {
        const picture = await this.uploadCover(cover, item.model.replace(/^TG /, ""), item.picture);
        if (picture === item.picture) continue;
        const entry = (entries ??= await this.cloud.customTonies()).find((one) => one.model === item.model), now = this.store.item(id);
        if (!entry || now?.model !== item.model || this.running) { await this.dropCover(picture); continue; }
        await this.cloud.upsertTonie({ ...entry, pic: picture });
        this.store.saveItem({ ...(this.store.item(id) ?? now), picture });
        await this.dropCover(item.picture);
        console.log(`New cover for ${item.model}`);
      } catch (error) {
        console.error(`The cover of ${item.model} stays as it is: ${(error as Error).message}`);
        if (error instanceof TeddyCloudError) return;
        if (error instanceof SourceError && error.message.includes("did not answer")) silent.add(this.sources.of(cover));
      }
    }
  }
  private async dropCover(picture: string): Promise<void> {
    if (picture.startsWith("/library/coverart/") && !this.store.items().some((item) => item.picture === picture)) await this.cloud.deleteFile(picture.slice("/library/".length)).catch(() => {});
  }

  /** Leftovers of a crash. */
  async cleanWorkDir(): Promise<void> {
    await mkdir(this.workDir, { recursive: true });
    for (const name of await readdir(this.workDir)) await rm(join(this.workDir, name), { recursive: true, force: true });
  }
}

class Stopped extends Error {}
export const fingerprint = (data: ArrayBuffer) => new Bun.CryptoHasher("sha1").update(data).digest("hex").slice(0, 10);
const contentOf = (item: Item) => JSON.stringify(item.parts.map((part) => [part.bookId, part.stories.map((story) => [story.on, story.chapters])]));
const madeOf = (item: Item) => ({ key: contentOf(item), seconds: item.seconds, parts: item.parts, latestFirst: item.parts.length > 1 && (item.parts[0]!.at ?? 0) > (item.parts.at(-1)!.at ?? 0) });
const outline = (part: Part) => JSON.stringify(part.stories.map((story) => [story.title, Math.round(story.seconds), story.chapters]));
const keepChoice = (part: Part, before: Part): Part => ({ ...part, stories: part.stories.map((story) => ({ ...story, on: before.stories.find((entry) => entry.title === story.title)?.on ?? true })) });
const errorCode = (error: unknown) => (error instanceof PrepareError ? error.code : error instanceof TeddyCloudError ? `teddycloud-${error.code}` : error instanceof SourceError ? error.shown : "unknown");

/** The picture of a group is that of its first part. */
export const coverOf = (item: Pick<Item, "cover" | "parts">) => item.cover ?? item.parts[0]?.bookId ?? "";
const playing = (item: Item) => selected(item).reduce((sum, story) => sum + story.seconds, 0);
export const selected = (item: Item) => item.parts.flatMap((part) => part.stories.filter((story) => story.on));
