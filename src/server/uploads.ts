/** Own recordings: kept as they came, polished on request, and offered to the shelf like any other source. */
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Book, BookDetail } from "./audiobookshelf.ts";
import { SourceError, type Source } from "./sources.ts";
import { inspect, picture, polish, PRESETS, SoundError, type Preset } from "./sound.ts";
import type { Store } from "./store.ts";

export type UploadProblem = "no-sound" | "no-picture" | "too-big" | "too-long" | "broken" | "too-many-files" | "bad-range" | "nothing-uploaded" | "working" | "on-shelf" | "polish" | "gone";
export class UploadError extends Error { constructor(public code: UploadProblem, detail = "") { super(detail || code); } }

/** `made` is the polished file and what it was made with. Null: the original is played as it is. */
export interface Track { id: string; title: string; ext: string; size: number; seconds: number; peaks: number[]; start: number; end: number | null; made?: { key: string; file: string | null; size: number; seconds: number } }
export interface Upload { id: string; title: string; createdAt: number; preset: Preset; /** Shorten long pauses. */ cut: boolean; /** Counts up with every new picture, 0: none. */ cover: number; tracks: Track[]; state: "draft" | "working" | "done" | "failed"; progress: number; error: string }
export type Side = "before" | "after";
/** How a file arrives: `stop` fires when the connection is gone, `length` is what was announced. */
export interface Arrival { stop?: AbortSignal; length?: number }

export const MAX_BYTES = 1024 ** 3, MAX_FILES = 99;
const PREVIEW_SECONDS = 20, TYPES = new Set("mp3 m4a m4b mp4 aac wav ogg oga opus flac wma aif aiff webm mka caf amr".split(" "));
const FLAC = ["-c:a", "flac", "-sample_fmt", "s16"], MP3 = ["-c:a", "libmp3lame", "-b:a", "128k"];
const newId = () => crypto.randomUUID().slice(0, 8);
export const uploadId = (id: string) => id.match(/^own-([0-9a-f]{8})/)?.[1] ?? "";
export const uploadCover = (upload: Pick<Upload, "id" | "cover">) => `own-${upload.id}-${upload.cover}`;
const keyOf = (upload: Upload, track: Track) => JSON.stringify([upload.preset, upload.preset !== "none" && upload.cut, track.start, track.end]);

export class Uploads implements Source {
  readonly configured = true;
  private queue: Promise<void> = Promise.resolve();
  private runs = new Map<string, AbortController>();
  private previews = new Map<string, AbortController>();
  /** How long a file on its way may say nothing. A phone that loses its Wi-Fi does not say goodbye, and the server would wait for it until its own much longer limit. */
  idleMs = 30_000;
  /** `ready` puts the finished recording on the shelf, `onShelf` tells whether it is there. */
  constructor(private store: Store, private dir: string, private shelf: { ready: (upload: Upload) => Promise<void>; onShelf: (id: string) => boolean }) {
    // Whatever a restart has interrupted can simply be started again.
    for (const upload of store.uploads()) if (upload.state === "working") store.saveUpload({ ...upload, state: "draft", progress: 0 });
  }

  private path = (id: string, name = "") => join(this.dir, id, name);
  need(id: string): Upload { const upload = this.store.uploads().find((entry) => entry.id === id); if (!upload) throw new UploadError("gone"); return upload; }
  /** Nothing is changed while it is being polished. */
  private free(id: string): Upload { const upload = this.need(id); if (upload.state === "working") throw new UploadError("working"); return upload; }
  private change(id: string, edit: (upload: Upload) => Partial<Upload>): Upload { const upload = this.free(id), next: Upload = { ...upload, state: "draft", error: "", ...edit(upload) }; this.store.saveUpload(next); return next; }

  create(recorded: boolean): Upload {
    const upload: Upload = { id: newId(), title: "", createdAt: Date.now(), preset: recorded ? "armchair" : "none", cut: recorded, cover: 0, tracks: [], state: "draft", progress: 0, error: "" };
    this.store.saveUpload(upload);
    return upload;
  }

  /** Takes one file. Its name is only used as a title, never as a path. */
  async add(id: string, name: string, body: Response, arrival: Arrival = {}): Promise<Upload> {
    if (this.free(id).tracks.length >= MAX_FILES) throw new UploadError("too-many-files");
    const track = newId(), found = name.toLowerCase().match(/\.(\w{2,4})$/)?.[1] ?? "", ext = TYPES.has(found) ? found : "bin", path = this.path(id, `${track}.${ext}`), inside = this.path(id, `${track}.jpg`);
    await mkdir(this.path(id), { recursive: true });
    try {
      const size = await this.receive(body, path, arrival), facts = await inspect(path).catch((error) => { throw new UploadError(error instanceof SoundError && error.code === "too-long" ? "too-long" : "no-sound", (error as Error).message); });
      const image = facts.picture && !this.need(id).cover ? await picture(path, inside).then(() => true, () => false) : false;
      const plain = name.replace(/\.\w{2,4}$/, "").replace(/_+/g, " ").trim(), title = (facts.title || plain || "?").slice(0, 120);
      const next = this.change(id, (upload) => {
        if (upload.tracks.length >= MAX_FILES) throw new UploadError("too-many-files");
        return { title: upload.title || (facts.album || title).slice(0, 80), tracks: [...upload.tracks, { id: track, title, ext, size, seconds: facts.seconds, peaks: facts.peaks, start: 0, end: null }] };
      });
      return image && !next.cover ? await this.setCover(id, `${track}.jpg`) : next;
    } catch (error) { await rm(path, { force: true }); throw error; }
    // The picture has its final name by now, or nobody wanted it.
    finally { await rm(inside, { force: true }); }
  }
  private async receive(body: Response, path: string, { stop, length }: Arrival = {}): Promise<number> {
    // The length may be missing or wrong, so it is counted as well.
    let size = 0;
    // Written piece by piece: Bun 1.3 crashes when the body of a request goes through a TransformStream.
    const file = Bun.file(path).writer({ highWaterMark: 1 << 20 });
    const reader = body.body?.getReader();
    let timer: ReturnType<typeof setTimeout> | undefined, lose = (_: Error) => {};
    // A connection that breaks off is not always reported (Bun 1.3.8), so silence and the signal of the request end the waiting as well.
    const lost = new Promise<never>((_, fail) => { lose = fail; }), broken = () => lose(new UploadError("broken", "The connection broke off"));
    lost.catch(() => {});
    stop?.addEventListener("abort", broken, { once: true });
    if (stop?.aborted) broken();
    try {
      for (;;) {
        timer = setTimeout(() => lose(new UploadError("broken", "Nothing arrived any more")), this.idleMs);
        const next = await Promise.race([reader?.read() ?? { done: true as const, value: undefined }, lost]);
        clearTimeout(timer);
        if (next.done) break;
        size += next.value.byteLength;
        if (size > MAX_BYTES) throw new UploadError("too-big");
        file.write(next.value);
        await file.flush();
      }
      // Half a file may still be sound, so one that is shorter than announced is not kept.
      if (stop?.aborted || (length !== undefined && size !== length)) throw new UploadError("broken", `${size} of ${length ?? "?"} bytes`);
    } catch (error) { void reader?.cancel().catch(() => {}); throw error; }
    finally { clearTimeout(timer); stop?.removeEventListener("abort", broken); await file.end(); }
    return size;
  }

  async image(id: string, body: Response, arrival: Arrival = {}): Promise<Upload> {
    const raw = this.path(id, `${newId()}.tmp`), ready = `${newId()}.jpg`;
    this.free(id);
    await mkdir(this.path(id), { recursive: true });
    try {
      await this.receive(body, raw, arrival);
      await picture(raw, this.path(id, ready)).catch((error) => { throw new UploadError("no-picture", (error as Error).message); });
    } finally { await rm(raw, { force: true }); }
    return this.setCover(id, ready);
  }
  private async setCover(id: string, file: string): Promise<Upload> {
    const cover = this.free(id).cover + 1;
    await rename(this.path(id, file), this.path(id, `cover-${cover}.jpg`));
    // Only the picture is new, so a finished recording stays finished.
    const upload = this.need(id);
    this.store.saveUpload({ ...upload, cover });
    return this.need(id);
  }

  edit(id: string, input: { title?: unknown; preset?: unknown; cut?: unknown; tracks?: unknown }): Upload {
    return this.change(id, (upload) => {
      const patch: Partial<Upload> = {};
      if (typeof input.title === "string" && input.title.trim()) patch.title = input.title.trim().slice(0, 80);
      if (PRESETS.includes(input.preset as Preset)) patch.preset = input.preset as Preset;
      if (typeof input.cut === "boolean") patch.cut = input.cut;
      // The list brings the order along. Files it leaves out stay at the end, nothing disappears by accident.
      if (Array.isArray(input.tracks)) {
        const wanted = input.tracks.flatMap((entry: any) => {
          const track = upload.tracks.find((one) => one.id === entry?.id);
          if (!track) return [];
          const start = entry.start === undefined ? track.start : Number(entry.start), end = entry.end === undefined ? track.end : entry.end === null ? null : Number(entry.end);
          if (!(start >= 0) || !((end ?? track.seconds) <= track.seconds + 0.5) || !((end ?? track.seconds) - start >= Math.min(1, track.seconds))) throw new UploadError("bad-range");
          return [{ ...track, start, end, title: typeof entry.title === "string" && entry.title.trim() ? entry.title.trim().slice(0, 120) : track.title }];
        });
        patch.tracks = [...new Map([...wanted, ...upload.tracks.filter((track) => !wanted.some((one) => one.id === track.id))].map((track) => [track.id, track])).values()];
      }
      return patch;
    });
  }

  async drop(id: string, trackId: string): Promise<Upload> {
    const track = this.free(id).tracks.find((entry) => entry.id === trackId), next = this.change(id, (upload) => ({ tracks: upload.tracks.filter((entry) => entry.id !== trackId) }));
    if (track) for (const name of [`${track.id}.${track.ext}`, track.made?.file]) if (name) await rm(this.path(id, name), { force: true });
    return next;
  }
  async remove(id: string): Promise<void> {
    this.free(id);
    if (this.shelf.onShelf(id)) throw new UploadError("on-shelf");
    this.store.removeUpload(id);
    await rm(this.path(id), { recursive: true, force: true });
  }

  /** A few seconds as they are, or as they will sound. The next question ends the one before. */
  async listen(id: string, trackId: string, side: Side, from: number, preset: Preset, cut: boolean, to = Infinity): Promise<Uint8Array<ArrayBuffer>> {
    const track = this.need(id).tracks.find((entry) => entry.id === trackId);
    if (!track) throw new UploadError("gone");
    this.previews.get(id)?.abort();
    const stop = new AbortController(), work = this.path(id, `listen-${newId()}`), start = Math.max(0, Math.min(from, track.seconds - 1)), out = `${work}.mp3`;
    this.previews.set(id, stop);
    try {
      await polish(this.path(id, `${track.id}.${track.ext}`), out, { preset: side === "before" ? "none" : preset, cut, start, end: Math.max(start + 0.5, Math.min(track.seconds, start + PREVIEW_SECONDS, to)) }, work, MP3, { stop: stop.signal });
      return await Bun.file(out).bytes();
    } catch (error) { throw new UploadError("polish", (error as Error).message); }
    finally { await rm(out, { force: true }); if (this.previews.get(id) === stop) this.previews.delete(id); }
  }

  /** Polishes everything that has changed since the last time, one recording after the other. */
  finish(id: string): Upload {
    const upload = this.free(id);
    if (!upload.tracks.length) throw new UploadError("nothing-uploaded");
    const next: Upload = { ...upload, state: "working", progress: 0, error: "" }, stop = new AbortController();
    this.store.saveUpload(next);
    this.runs.set(id, stop);
    this.queue = this.queue.then(() => this.work(id, stop.signal)).catch((error) => {
      const now = this.store.uploads().find((entry) => entry.id === id);
      if (!stop.signal.aborted) console.error(`Polishing ${id} failed: ${(error as Error).message}`);
      if (now) this.store.saveUpload({ ...now, progress: 0, ...(stop.signal.aborted ? { state: "draft" } : { state: "failed", error: error instanceof UploadError ? error.code : "polish" }) });
    }).finally(() => { this.runs.delete(id); });
    return next;
  }
  stop(id: string): void { this.runs.get(id)?.abort(); }
  /** Only for tests: everything that was started has come to an end. */
  idle = () => this.queue;

  private async work(id: string, stop: AbortSignal): Promise<void> {
    const upload = this.need(id), all = upload.tracks.reduce((sum, track) => sum + track.seconds, 0), left: string[] = [];
    let done = 0;
    try {
     for (const track of upload.tracks) {
      stop.throwIfAborted();
      const key = keyOf(upload, track), source = this.path(id, `${track.id}.${track.ext}`);
      const show = (part: number) => this.store.saveUpload({ ...upload, progress: Math.min(0.99, (done + part * track.seconds) / all) });
      if (track.made?.key !== key) {
        if (track.made?.file) left.push(track.made.file);
        if (upload.preset === "none" && !track.start && track.end === null) track.made = { key, file: null, size: track.size, seconds: track.seconds };
        else {
          const file = `${track.id}-${newId()}.flac`, target = this.path(id, file);
          try {
            await polish(source, target, { preset: upload.preset, cut: upload.cut, start: track.start, end: track.end }, this.path(id, `work-${track.id}`), FLAC, { stop, progress: show });
            track.made = { key, file, size: Bun.file(target).size, seconds: (await inspect(target)).seconds };
          } catch (error) { await rm(target, { force: true }); throw error; }
        }
      }
      done += track.seconds;
      show(0);
     }
     stop.throwIfAborted();
     const finished: Upload = { ...upload, state: "done", progress: 1 };
     this.store.saveUpload(finished);
     await this.shelf.ready(finished);
    } finally {
      // Also when it stops halfway: what was replaced by then is not needed any more.
      const used = new Set(this.store.uploads().find((entry) => entry.id === id)?.tracks.map((track) => track.made?.file));
      for (const file of left) if (!used.has(file)) await rm(this.path(id, file), { force: true });
    }
  }

  // From here on: what the shelf asks every source.
  private made(id: string): Upload {
    const upload = this.store.uploads().find((entry) => entry.id === uploadId(id));
    if (!upload?.tracks.length || upload.tracks.some((track) => !track.made)) throw new SourceError("own", "This recording is not there or not finished");
    return upload;
  }
  async detail(id: string): Promise<BookDetail> {
    const upload = this.made(id), files = upload.tracks.map((track) => ({ ino: track.id, ext: track.made!.file ? "flac" : track.ext, size: track.made!.size, seconds: track.made!.seconds, title: track.title }));
    return { id: `own-${upload.id}`, title: upload.title, author: "", path: "", series: "", libraryId: "", addedAt: 0, seconds: files.reduce((sum, file) => sum + file.seconds, 0), audioFiles: files.length, files, chapters: [] };
  }
  async download(id: string, ino: string): Promise<Response> {
    const upload = this.made(id), track = upload.tracks.find((entry) => entry.id === ino), file = track && Bun.file(this.path(upload.id, track.made!.file ?? `${track.id}.${track.ext}`));
    if (!file || !(await file.exists())) throw new SourceError("own", "The file of this recording is missing");
    return new Response(file.stream(), { headers: { "Content-Length": String(file.size) } });
  }
  async cover(id: string): Promise<Response> {
    const upload = this.store.uploads().find((entry) => entry.id === uploadId(id)), file = Bun.file(this.path(upload?.id ?? "none", `cover-${upload?.cover}.jpg`));
    return upload?.cover && (await file.exists()) ? new Response(file, { headers: { "Content-Type": "image/jpeg" } }) : new Response(null, { status: 404 });
  }
  /** Nobody follows own recordings. */
  episodes = async (): Promise<Book[]> => [];
}
