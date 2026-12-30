/** Listening before a chip is filled: finished files of TeddyCloud, and everything the sources offer. */
import type { Sources } from "./sources.ts";
import type { TeddyCloud } from "./teddycloud.ts";

/** Several tracks may lie in the same file, one after the other. `mp3`: the server can turn it into something every phone plays. */
export interface Track { title: string; url: string; start: number; seconds: number; mp3?: boolean }

/** So much is handed over at once. A player asks for more when it needs it, and a paused one keeps nothing open. */
const PIECE = 2 * 1024 * 1024;
const TYPES: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", m4b: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", wav: "audio/wav" };

export const isFinishedFile = (path: string) => /\.taf$/i.test(path) && !path.split("/").some((part) => part === "" || part === "." || part === "..");

export class Listening {
  constructor(private cloud: TeddyCloud, private sources: Sources) {}

  /** `known` are the titles we gave our own files, in case TeddyCloud has none. */
  async file(path: string, known: string[] = []): Promise<Track[]> {
    const cut = path.lastIndexOf("/"), entry = (await this.cloud.files(cut < 0 ? "" : path.slice(0, cut))).find((file) => file.name === path.slice(cut + 1));
    if (!entry?.tafHeader) return [];
    const length = entry.tafHeader.lengthSeconds ?? 0, starts = entry.tafHeader.trackSeconds?.length ? entry.tafHeader.trackSeconds : [0];
    const titles = [entry.tonieInfo?.tracks ?? [], known].find((list) => list.length === starts.length) ?? [];
    return starts.map((start, i) => ({ title: titles[i] ?? "", url: `/api/sound?file=${encodeURIComponent(path)}`, start, seconds: Math.max(0, (starts[i + 1] ?? length) - start), mp3: true }));
  }

  async source(id: string): Promise<Track[]> {
    const { files, chapters } = await this.sources.of(id).detail(id);
    const url = (file: { ino: string; ext: string }) => `/api/sound?id=${encodeURIComponent(id)}&ino=${encodeURIComponent(file.ino)}&ext=${encodeURIComponent(file.ext)}`;
    if (files.length === 1 && chapters.length > 1) return chapters.map((chapter) => ({ title: chapter.title, url: url(files[0]!), start: chapter.start, seconds: chapter.seconds }));
    return files.map((file) => ({ title: file.title, url: url(file), start: 0, seconds: file.seconds }));
  }

  fileSound = (path: string, range: string | null) => pieceOf((part) => this.cloud.sound(path, part), "audio/ogg", range);
  sourceSound = (id: string, ino: string, ext: string, range: string | null) => pieceOf((part) => this.sources.of(id).download(id, ino, part), TYPES[ext] ?? "audio/mpeg", range);

  /** Older iPhones do not know Ogg. Jumping means asking again with another start. */
  fileAsMp3(path: string, from: number, stop: AbortSignal): Response {
    const run = Bun.spawn(["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "http,https,tcp,tls", "-f", "ogg", "-ss", String(from), "-i", this.cloud.soundUrl(path), "-map", "0:a:0", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "-"], { stdout: "pipe", stderr: "ignore" });
    const end = () => run.kill();
    if (stop.aborted) end(); else stop.addEventListener("abort", end, { once: true });
    return new Response(run.stdout, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
  }
}

/**
 * Answers a player that asks for a part of a sound. Not every source knows parts, and TeddyCloud sends everything if the part starts at zero.
 * iPhones play nothing at all without a proper answer to that, so it is cut here if need be.
 */
export async function pieceOf(load: (range?: string) => Promise<Response>, type: string, range: string | null): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const [, first, last] = range?.match(/^bytes=(\d+)-(\d*)$/) ?? [];
  if (first === undefined) {
    const whole = await load(), length = whole.headers.get("content-length");
    return new Response(whole.body, { headers: length ? { ...headers, "Content-Length": length } : headers });
  }
  const start = Number(first), end = Math.min(last ? Number(last) : Infinity, start + PIECE - 1);
  if (end < start) return new Response(null, { status: 416 });
  const answer = await load(`bytes=${start}-${end}`), partly = answer.status === 206;
  const total = Number(partly ? answer.headers.get("content-range")?.split("/")[1] : answer.headers.get("content-length"));
  if (!(total > 0) && partly) {
    // A part of unknown whole. It is passed on as the part it is, never as if it were everything.
    const bytes = await take(answer, 0, end - start + 1);
    if (!bytes.length) return new Response(null, { status: 416 });
    return new Response(bytes as unknown as BodyInit, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${start + bytes.length - 1}/*`, "Content-Length": String(bytes.length) } });
  }
  if (!(total > 0)) return new Response(answer.body, { headers }); // Nobody knows how long it is, so it can only be played from the start.
  if (start >= total) { await answer.body?.cancel(); return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } }); }
  const until = Math.min(end, total - 1), bytes = await take(answer, partly ? 0 : start, until - start + 1);
  return new Response(bytes as unknown as BodyInit, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${start + bytes.length - 1}/${total}`, "Content-Length": String(bytes.length) } });
}

async function take(answer: Response, skip: number, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length), reader = answer.body!.getReader();
  let at = -skip;
  while (at < length) {
    const { done, value } = await reader.read();
    if (done) break;
    const from = Math.max(0, -at), part = value.subarray(from, from + length - Math.max(0, at));
    if (from < value.length) bytes.set(part, Math.max(0, at));
    at += value.length;
  }
  await reader.cancel().catch(() => {});
  return at >= length ? bytes : bytes.subarray(0, Math.max(0, at));
}
