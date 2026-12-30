/** Client for the TeddyCloud HTTP API. TeddyCloud itself stays unmodified. */

import { post, SendTimeout } from "./send.ts";

export interface Box { id: string; name: string; model: string; online: boolean }
export interface ChipContent {
  source: string; tonie_model: string; live: boolean; nocloud: boolean; hide: boolean; claimed: boolean; cloud_auth: string;
}
export interface Tag {
  ruid: string; type: string; valid: boolean; exists: boolean; live: boolean; claimed: boolean; /** Put out of sight by a person in TeddyCloud. */ hide?: boolean; source: string; lengthSeconds?: number;
  tonieInfo?: { model: string; series: string; episode: string; picture: string; tracks: string[] };
}
export interface LibraryFile {
  name: string; size: number; isDir: boolean; tafHeader?: { audioId: number; sha1Hash: string; trackSeconds?: number[]; lengthSeconds?: number };
  tonieInfo?: Tag["tonieInfo"] | null;
}
export interface CustomTonie {
  model: string; audio_id: string[]; hash: string[]; series: string; episodes: string; tracks: string[]; language: string; pic: string;
}

/** While a box is loading, TeddyCloud takes its time with everything it has to look up on the disk. */
const SLOW = 120_000;

export class TeddyCloudError extends Error {
  constructor(public code: "unreachable" | "busy" | "rejected" | "malformed", message: string) { super(message); }
}

const LIBRARY = "special=library&overlay=";
export const RUID = /^[0-9a-f]{16}$/;

/** A real token means the chip belongs to a bought figure, even if it has never been played. */
export const isBought = (chip: ChipContent) => /[1-9a-f]/i.test(chip.cloud_auth);
/**
 * Only a token of zeros proves a blank chip. TeddyCloud names a new chip a moment before it stores the token,
 * and figures it has not seen for long may have none at all: both could be bought.
 */
export const isBlank = (chip: ChipContent) => /^0+$/.test(chip.cloud_auth);

/** TeddyCloud 0.7 answers with an error when the slash of a path arrives as %2F. */
const escapePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export class TeddyCloud {
  constructor(private baseUrl: () => string) {}

  get url(): string { return this.baseUrl().replace(/\/+$/, ""); }

  async request(path: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(this.url + path, { ...init, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new TeddyCloudError((error as Error).name === "TimeoutError" ? "busy" : "unreachable", `TeddyCloud did not answer: ${(error as Error).message}`);
    }
    if (!response.ok) throw new TeddyCloudError("rejected", `${path.split("?")[0]} answered ${response.status}`);
    return response;
  }

  private async json<T>(path: string, timeoutMs?: number): Promise<T> {
    const text = await (await this.request(path, {}, timeoutMs)).text();
    try { return JSON.parse(text) as T; } catch { throw new TeddyCloudError("malformed", `${path.split("?")[0]} sent no JSON`); }
  }

  private setting = async (id: string, box: string) => (await (await this.request(`/api/settings/get/${id}?overlay=${box}`)).text()).trim();

  /** Names always come from TeddyCloud. Nothing about a box is configured in TeddyGator. */
  async boxes(): Promise<Box[]> {
    const { boxes = [] } = await this.json<{ boxes?: { ID: string; boxName?: string; commonName?: string; boxModel?: string }[] }>("/api/getBoxes");
    return Promise.all(boxes.map(async (box) => ({
      id: box.ID, name: box.boxName || box.commonName || box.ID, model: box.boxModel ?? "",
      online: (await this.setting("internal.online", box.ID).catch(() => "false")) === "true",
    })));
  }

  /** The chip that was placed last. It only changes when a different chip is placed. */
  async lastChip(box: string): Promise<string | null> {
    const ruid = (await this.setting("internal.last_ruid", box)).toLowerCase();
    return RUID.test(ruid) && !/^(0+|f+)$/.test(ruid) ? ruid : null;
  }

  /** When it was placed, in milliseconds. TeddyCloud does not say whether it is still there. */
  async lastChipAt(box: string): Promise<number | null> {
    const seconds = Number(await this.setting("internal.last_ruid_time", box).catch(() => ""));
    return seconds > 0 ? seconds * 1000 : null;
  }

  async chip(ruid: string, box: string): Promise<ChipContent> {
    if (!RUID.test(ruid)) throw new TeddyCloudError("malformed", "Invalid chip id");
    const raw = await this.json<Partial<ChipContent>>(`/content/json/get/${ruid}?overlay=${box}`);
    // Without these fields we cannot tell an empty chip from a bought figure, so we refuse to guess.
    if (typeof raw.source !== "string" || typeof raw.tonie_model !== "string" || typeof raw.cloud_auth !== "string")
      throw new TeddyCloudError("malformed", "Chip data is incomplete");
    return { source: raw.source, tonie_model: raw.tonie_model, cloud_auth: raw.cloud_auth, live: !!raw.live, nocloud: !!raw.nocloud, hide: !!raw.hide, claimed: !!raw.claimed };
  }

  /** The last line of defence: whoever calls this, only proven blank chips are written. */
  async writeChip(ruid: string, box: string, content: Omit<ChipContent, "cloud_auth">): Promise<void> {
    if (!isBlank(await this.chip(ruid, box))) throw new TeddyCloudError("rejected", "Only proven blank chips are written");
    const body = new URLSearchParams(Object.entries(content).map(([key, value]) => [key, String(value)]));
    await this.request(`/content/json/set/${ruid}?overlay=${box}`, { method: "POST", body });
    const now = await this.chip(ruid, box);
    if (now.source !== content.source || now.tonie_model !== content.tonie_model)
      throw new TeddyCloudError("rejected", "TeddyCloud did not keep the new chip content");
  }

  /** An answer without the list is no empty household: files are removed by what this says, so it has to be a real list. */
  tags = async (box: string) => {
    const { tags } = await this.json<{ tags?: Tag[] }>(`/api/getTagIndex?overlay=${box}`, SLOW);
    if (!Array.isArray(tags)) throw new TeddyCloudError("malformed", "The list of chips is missing");
    return tags;
  };
  /** A sound file can lie right next to a chip's entry, without the entry naming it. Such a chip looks blank and still plays something. */
  async holdsSound(ruid: string, box: string): Promise<boolean> {
    const tag = (await this.tags(box)).find((entry) => entry.ruid?.toLowerCase() === ruid);
    return !!tag && (!!tag.exists || !!tag.valid);
  }
  customTonies = () => this.json<CustomTonie[]>("/api/toniesCustomJson");

  async files(path: string): Promise<LibraryFile[]> {
    return (await this.json<{ files?: LibraryFile[] }>(`/api/fileIndexV2?path=${escapePath(path)}&${LIBRARY}`, SLOW)).files ?? [];
  }

  /** All finished audio files of the library, folder by folder. */
  async audioFiles(path = "", depth = 0): Promise<(LibraryFile & { path: string })[]> {
    const found: (LibraryFile & { path: string })[] = [];
    for (const file of await this.files(path)) {
      if (file.name === ".." || file.name === ".") continue;
      const full = path ? `${path}/${file.name}` : file.name;
      if (!file.isDir) { if (file.tafHeader) found.push({ ...file, path: full }); }
      else if (depth < 5) found.push(...(await this.audioFiles(full, depth + 1)));
    }
    return found;
  }

  async ensureDir(path: string): Promise<void> {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const name = path.slice(path.lastIndexOf("/") + 1);
    if ((await this.files(parent)).some((file) => file.isDir && file.name === name)) return;
    await this.request(`/api/dirCreate?${LIBRARY}`, { method: "POST", body: path });
  }

  /** Piece by piece, so a long audiobook does not have to fit into memory. */
  async upload(dir: string, name: string, data: Blob, timeoutMs = 280_000): Promise<void> {
    const path = "/api/fileUpload", border = `teddygator-${crypto.randomUUID()}`, field = name.replace(/["\r\n]/g, encodeURIComponent);
    const head = new TextEncoder().encode(`--${border}\r\nContent-Disposition: form-data; name="${field}"; filename="${field}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const tail = new TextEncoder().encode(`\r\n--${border}--\r\n`);
    const body = async function* () { yield head; yield* data.stream() as unknown as AsyncIterable<Uint8Array>; yield tail; };
    let status: number;
    try { status = await post(`${this.url}${path}?path=${escapePath(dir)}&${LIBRARY}`, `multipart/form-data; boundary=${border}`, head.length + data.size + tail.length, body(), timeoutMs); }
    catch (error) { throw new TeddyCloudError(error instanceof SendTimeout ? "busy" : "unreachable", `TeddyCloud did not take the file: ${(error as Error).message}`); }
    if (status > 299) throw new TeddyCloudError("rejected", `${path} answered ${status}`);
  }

  /** TeddyCloud goes on when nobody waits any more. It stops at the next source that is gone. */
  async encode(sources: string[], target: string, stop?: AbortSignal): Promise<void> {
    const body = new URLSearchParams();
    for (const source of sources) body.append("source", source);
    body.append("target", target);
    try { await this.request(`/api/fileEncode?${LIBRARY}`, { method: "POST", body, timeout: false, signal: stop } as RequestInit, 60 * 60_000); } // long stories on small machines
    finally { this.filesChanged?.(); }
  }

  /** Called whenever we have added or removed a finished file ourselves, so lists of them are read anew. */
  filesChanged?: () => void;
  deleteFile = async (path: string) => { try { await this.request(`/api/fileDelete?${LIBRARY}`, { method: "POST", body: path }); } finally { this.filesChanged?.(); } };
  deleteDir = async (path: string) => void (await this.request(`/api/dirDelete?${LIBRARY}`, { method: "POST", body: path }));

  /** Real playing time, read from the last Ogg page of the finished file (Opus always counts in 48 kHz). */
  async playingSeconds(path: string, size?: number): Promise<number> {
    const url = `/content/${escapePath(path)}?ogg=true&${LIBRARY}`;
    // Only the end is needed. Whoever knows the size asks for just that, and a server that sends everything anyway is read without keeping it.
    const end = size && size > TAIL ? await this.request(url, { headers: { Range: `bytes=${size - TAIL}-` } }, 120_000).catch(() => null) : null;
    if (end) try { return oggSeconds(await lastBytes(end, TAIL)); } catch { /* an answer to the part that is of no use: the whole file tells it for sure */ }
    return oggSeconds(await lastBytes(await this.request(url, {}, 120_000), TAIL));
  }

  /** The finished file as plain Ogg. */
  soundUrl = (path: string) => `${this.url}/content/${escapePath(path)}?ogg=true&${LIBRARY}`;
  sound = (path: string, range?: string) => this.request(`/content/${escapePath(path)}?ogg=true&${LIBRARY}`, { headers: range ? { Range: range } : {} }, 60_000);

  async upsertTonie(entry: CustomTonie): Promise<void> {
    await this.request("/api/toniesCustomJsonUpsert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(entry) });
  }
}

/** An Ogg page is 65 KB at most, so the last one always starts inside this. */
const TAIL = 256 * 1024;
/** The end of an answer, however long it is, without holding more than that in memory. */
async function lastBytes(response: Response, length: number): Promise<Uint8Array> {
  let kept: Uint8Array[] = [], size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    kept.push(chunk); size += chunk.byteLength;
    while (kept.length > 1 && size - kept[0]!.byteLength >= length) size -= kept.shift()!.byteLength;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of kept) { all.set(chunk, at); at += chunk.byteLength; }
  return all.subarray(Math.max(0, size - length));
}

export function oggSeconds(bytes: Uint8Array): number {
  for (let i = bytes.length - 14; i >= 0; i--)
    if (bytes[i] === 0x4f && bytes[i + 1] === 0x67 && bytes[i + 2] === 0x67 && bytes[i + 3] === 0x53)
      return Number(new DataView(bytes.buffer, bytes.byteOffset).getBigInt64(i + 6, true)) / 48_000;
  throw new TeddyCloudError("malformed", "The finished file contains no audio pages");
}
