/** Endless content: radio stations, music in any order, and random stories. TeddyGator sends the last two itself, as if it were a station. */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { SeriesRule } from "./audiobookshelf.ts";
import { ask, save, SourceError, type Sources } from "./sources.ts";
import { groupStories } from "./stories.ts";
import { SOUND_ONLY } from "./library.ts";
import type { Item, Store } from "./store.ts";
import { VERSION } from "./version.ts";

/** `token` is the only thing that protects the address, because a box cannot sign in. */
export type Live = { token: string } & ({ kind: "station"; url: string } | { kind: "music"; id: string; shuffle: boolean } | { kind: "stories"; rule: SeriesRule });
export interface Station { id: string; name: string; url: string; country: string; detail: string }

export class LiveError extends Error { constructor(public code: "no-stream" | "live-off" | "too-many-listeners" | "live-empty", detail = "") { super(detail || code); } }

/** The directory of stations is run by volunteers and asks every program to say its name. */
const AGENT = { "User-Agent": `TeddyGator/${VERSION}` };
const DIRECTORY = "https://all.api.radio-browser.info/json/servers", FALLBACK = "de1.api.radio-browser.info";
/** Only names of the directory itself are taken from its list. */
export const directoryServers = (list: unknown): string[] => [...new Set((Array.isArray(list) ? list : []).map((entry) => String(entry?.name ?? "").toLowerCase()).filter((name) => /^[a-z0-9-]+\.api\.radio-browser\.info$/.test(name)))];
let servers: { until: number; names: string[] } | null = null;
/** The directory has several servers and asks to spread the questions among them, so its own list is read and one is picked by chance. */
async function directory(): Promise<string> {
  if (!servers || Date.now() > servers.until) {
    const names = directoryServers(await ask("radio", DIRECTORY, { headers: AGENT }, 8_000).then((response) => response.json(), () => null).catch(() => null));
    servers = names.length ? { until: Date.now() + 6 * 3_600_000, names } : { until: Date.now() + 5 * 60_000, names: [FALLBACK] };
  }
  return `https://${servers.names[Math.floor(Math.random() * servers.names.length)]}`;
}
const isHttp = (value: unknown): value is string => { try { return /^https?:$/.test(new URL(String(value)).protocol); } catch { return false; } };

/** Children's stations, or whatever fits the search. The list is a public one that everybody can add to, so nothing in it is taken for granted. */
export async function stations(query: string, api?: string): Promise<Station[]> {
  api ??= await directory();
  const values = new URLSearchParams({ hidebroken: "true", order: "votes", reverse: "true", limit: "80", ...(query ? { name: query } : { tag: "kinder" }) });
  const list = (await (await ask("radio", `${api}/json/stations/search?${values}`, { headers: AGENT })).json().catch(() => null)) as any[] | null;
  if (!Array.isArray(list)) throw new SourceError("radio", "The list of stations sent something unexpected");
  const seen = new Set<string>();
  return list.filter((entry) => entry && !entry.hls && isHttp(entry.url_resolved) && String(entry.name ?? "").trim() && !seen.has(entry.url_resolved) && seen.add(entry.url_resolved)).slice(0, 40)
    .map((entry) => ({ id: String(entry.stationuuid), name: String(entry.name).trim().slice(0, 80), url: entry.url_resolved, country: /^[A-Z]{2}$/.test(entry.countrycode) ? entry.countrycode : "", detail: [entry.codec, entry.bitrate ? `${Number(entry.bitrate)} kbit/s` : ""].filter(Boolean).join(", ").slice(0, 40) }));
}

/** Follows a playlist file to the station behind it and makes sure that sound comes out. Returns the final address. */
export async function findStream(url: string, depth = 0): Promise<string> {
  if (!isHttp(url)) throw new LiveError("no-stream");
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 12_000);
  try {
    const response = await fetch(url, { headers: AGENT, signal: stop.signal }), type = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!response.ok) throw new LiveError("no-stream", `answered ${response.status}`);
    if (!/mpegurl|scpls|xspf/.test(type)) {
      if (!/^audio\/|^application\/ogg/.test(type)) throw new LiveError("no-stream", type);
      return url;
    }
    const reader = response.body!.getReader(), { value } = await reader.read(), text = new TextDecoder().decode(value).slice(0, 20_000);
    const next = text.match(/^(?:File\d+=)?(https?:\/\/\S+)\s*$/im)?.[1];
    // Streams in many small pieces cannot be passed on as one.
    if (/#EXT-X-/.test(text) || !next || depth > 2) throw new LiveError("no-stream", "no plain stream inside");
    return await findStream(next, depth + 1);
  } catch (error) { throw error instanceof LiveError ? error : new LiveError("no-stream", (error as Error).message); }
  finally { clearTimeout(timer); stop.abort(); }
}

/** One thing that plays from start to end: a song, or a story with all its chapters. */
interface Turn { key: string; bookId: string; files: { ino: string; ext: string; start?: number; seconds?: number }[] }
/** 128 kbit/s. */
const BYTES_PER_SECOND = 16_000;
/** An intro alone is no story, as long as there is something longer. */
const SHORT = 60;

export class Broadcaster {
  private listeners = new Set<AbortController>();
  constructor(private store: Store, private sources: Sources, private workDir: string, private options: { max?: number; /** How much is sent ahead, in seconds. */ ahead?: number; /** The tests do not wait. */ speed?: number } = {}) {}
  get listening(): number { return this.listeners.size; }

  /** What comes next. Nothing repeats before everything had its turn, also across several evenings. */
  private async *turns(item: Item): AsyncGenerator<Turn> {
    const live = item.live!;
    if (live.kind === "station") return;
    if (live.kind === "music") {
      for (;;) {
        // Asked for again every round, so changes of a playlist arrive.
        const { files } = await this.sources.music.detail(live.id);
        if (!files.length) throw new LiveError("live-empty");
        const turn = (file: (typeof files)[number]): Turn => ({ key: file.ino, bookId: live.id, files: [file] });
        if (!this.shuffled(item.id)) { yield* files.map(turn); continue; }
        const heard = new Set(this.store.heard(item.id)), left = files.filter((file) => !heard.has(file.ino));
        if (!left.length) { this.store.forgetHeard(item.id); continue; }
        yield turn(left[Math.floor(Math.random() * left.length)]!);
      }
    }
    for (let missed = 0; ; ) {
      const books = await this.sources.ofRule(live.rule).episodes(live.rule), heard = new Set(this.store.heard(item.id));
      if (!books.length) throw new LiveError("live-empty");
      const left = books.filter((book) => !heard.has(book.id));
      if (!left.length) { this.store.forgetHeard(item.id); continue; }
      const book = left[Math.floor(Math.random() * left.length)]!;
      const detail = await this.sources.of(book.id).detail(book.id).catch((error) => { console.error(`Random story ${book.id} is left out: ${(error as Error).message}`); return null; });
      const one = detail && detail.files.length === 1 && detail.chapters.length > 1, all = detail ? groupStories(one ? detail.chapters : detail.files) : [];
      const long = all.filter((story) => story.seconds >= SHORT), stories = (long.length ? long : all).map((story) => ({ ...story, key: `${book.id}#${story.chapters[0]}` })), open = stories.filter((story) => !heard.has(story.key));
      // Nothing to play in several of them in a row means that the source is down.
      if (!all.length) { if (++missed >= Math.min(5, books.length)) throw new LiveError("live-empty"); if (detail) this.store.addHeard(item.id, book.id); continue; }
      missed = 0;
      const story = open[Math.floor(Math.random() * open.length)];
      // Once its last story was picked, the whole episode counts.
      if (open.length <= 1) this.store.addHeard(item.id, book.id);
      if (!story) continue;
      yield { key: story.key, bookId: book.id, files: story.chapters.map((n) => (one ? { ino: detail!.files[0]!.ino, ext: detail!.files[0]!.ext, start: detail!.chapters[n]!.start, seconds: detail!.chapters[n]!.seconds } : detail!.files[n]!)) };
    }
  }
  /** Somebody may have changed it while it plays. */
  private shuffled = (id: string) => { const live = this.store.item(id)?.live; return live?.kind === "music" && live.shuffle; };

  /** Everything one after the other as one MP3, about as fast as it is heard. It ends when nobody listens any more. */
  stream(item: Item, signal?: AbortSignal): Response {
    if (this.listeners.size >= (this.options.max ?? 4)) throw new LiveError("too-many-listeners");
    const stop = new AbortController(), dir = join(this.workDir, `live-${crypto.randomUUID().slice(0, 8)}`), pieces = this.pieces(item, dir, stop.signal);
    this.listeners.add(stop);
    let ended = false;
    const end = async () => { if (ended) return; ended = true; stop.abort(); this.listeners.delete(stop); await pieces.return(undefined).catch(() => {}); await rm(dir, { recursive: true, force: true }); };
    if (signal?.aborted) void end(); else signal?.addEventListener("abort", () => void end(), { once: true });
    const began = Date.now(), speed = this.options.speed ?? 1, ahead = this.options.ahead ?? 15;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: async (out) => {
        try {
          const { value, done } = await pieces.next();
          if (done || stop.signal.aborted) { await end(); try { out.close(); } catch { /* already gone */ } return; }
          const early = sent / BYTES_PER_SECOND / speed - ahead - (Date.now() - began) / 1000;
          if (early > 0) await pause(early * 1000, stop.signal);
          sent += value.byteLength;
          if (!stop.signal.aborted) out.enqueue(value);
        } catch (error) { console.error(`Live ${item.id} ended: ${(error as Error).message}`); await end(); try { out.close(); } catch { /* already gone */ } }
      },
      cancel: end,
    }, { highWaterMark: 1 });
    return new Response(body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }

  private async *pieces(item: Item, dir: string, stop: AbortSignal): AsyncGenerator<Uint8Array> {
    await mkdir(dir, { recursive: true });
    let n = 0, failed = 0;
    const load = async (turn: Turn, file: Turn["files"][number], before?: { ino: string; path: string }) => {
      if (before?.ino === file.ino) return before;
      const path = join(dir, `${++n}.${file.ext || "bin"}`);
      await save(await this.sources.of(turn.bookId).download(turn.bookId, file.ino), path);
      return { ino: file.ino, path };
    };
    for await (const turn of this.turns(item)) {
      if (stop.aborted) return;
      let source: { ino: string; path: string } | undefined, played = false;
      try {
        for (const file of turn.files) {
          const next = await load(turn, file, source);
          if (source && source !== next) await rm(source.path, { force: true });
          source = next;
          if (stop.aborted) return;
          const run = Bun.spawn(["ffmpeg", "-v", "error", "-nostdin", ...SOUND_ONLY, ...(file.start === undefined ? [] : ["-ss", String(file.start), "-t", String(file.seconds)]), "-i", source.path, "-map", "0:a:0", "-map_metadata", "-1", "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", "pipe:1"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
          const kill = () => run.kill();
          stop.addEventListener("abort", kill, { once: true });
          try {
            const reader = run.stdout.getReader();
            for (let part = await reader.read(); !part.done; part = await reader.read()) {
              if (stop.aborted) return;
              if (!played) { played = true; this.store.addHeard(item.id, turn.key); }
              // In small pieces, so the pace is kept evenly.
              for (let at = 0; at < part.value.length && !stop.aborted; at += 16_384) yield part.value.subarray(at, at + 16_384);
            }
          } finally { stop.removeEventListener("abort", kill); run.kill(); }
        }
      } catch (error) { console.error(`Live ${item.id} skips ${turn.key}: ${(error as Error).message}`); }
      finally { if (source) await rm(source.path, { force: true }); }
      // One broken file is skipped. If nothing plays at all, it does not go on forever.
      if (played) { failed = 0; continue; }
      this.store.addHeard(item.id, turn.key);
      if (++failed >= 5) throw new LiveError("live-empty", "Nothing could be played");
    }
  }
  /** Passes a station on, for the pages: a browser refuses plain http inside https. */
  async relay(url: string, signal?: AbortSignal): Promise<Response> {
    const response = await fetch(url, { headers: AGENT, signal }).catch((error) => { throw new LiveError("no-stream", (error as Error).message); });
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !/^(audio\/|application\/ogg)/i.test(type)) { await response.body?.cancel(); throw new LiveError("no-stream"); }
    return new Response(response.body, { headers: { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }
  stop = () => { for (const listener of this.listeners) listener.abort(); };
}
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((done) => { const end = () => { clearTimeout(timer); signal.removeEventListener("abort", end); done(); }, timer = setTimeout(end, ms); signal.addEventListener("abort", end, { once: true }); });
