/** Everything that is done to own recordings: measuring, cutting and polishing. ffmpeg does the work, DeepFilterNet takes the noise out of speech. */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

export const PRESETS = ["none", "level", "armchair", "cassette", "outside"] as const;
export type Preset = (typeof PRESETS)[number];
/** `cut`: shorten long pauses to a good second. `start` and `end` in seconds of the original, `end` null: until it is over. */
export interface Sound { preset: Preset; cut: boolean; start: number; end: number | null }
export class SoundError extends Error { constructor(message: string, public code: "" | "too-long" = "") { super(message); } }
/** Longer than any story. A small file may claim to be days long, and measuring it would keep the server busy for as long. */
export const MAX_SECONDS = 24 * 3600;

/** As loud as bought stories, so nobody has to reach for the ears of the box. */
export const LOUDNESS = -16;
/**
 * Uploaded files may claim to be anything. Playlists could make ffmpeg open other files or addresses,
 * so only real sound containers are read, and nothing but the file itself.
 */
const SAFE = ["-protocol_whitelist", "file,pipe", "-format_whitelist", "mp3,aac,mov,ogg,flac,wav,w64,aiff,asf,matroska,caf,amr,ac3,wv,ape"];
const VOICE: Record<"armchair" | "cassette" | "outside", { low: number; limit: number; shape: string }> = {
  armchair: { low: 75, limit: 100, shape: "equalizer=f=170:t=o:w=1.2:g=2,equalizer=f=3400:t=o:w=1.4:g=1.5,acompressor=threshold=-24dB:ratio=2.5:attack=15:release=200" },
  cassette: { low: 120, limit: 100, shape: "lowpass=f=9000,equalizer=f=1100:t=o:w=1.5:g=2.5,acompressor=threshold=-28dB:ratio=4.5:attack=6:release=140:makeup=2" },
  outside: { low: 90, limit: 12, shape: "acompressor=threshold=-24dB:ratio=2:attack=15:release=220" },
};
/** DeepFilterNet keeps the whole file in memory, so long recordings go through it in pieces. */
const PIECE = 600;

async function run(args: string[], stop?: AbortSignal): Promise<{ out: string; log: string }> {
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", signal: stop });
  const [out, log] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  stop?.throwIfAborted();
  if (await child.exited) throw new SoundError(`${args[0]}: ${log.trim().split("\n").at(-1)?.slice(0, 300)}`);
  return { out, log };
}
const ffmpeg = (args: string[], stop?: AbortSignal) => run(["ffmpeg", "-hide_banner", "-nostats", "-y", ...args], stop);

export interface Facts { seconds: number; title: string; album: string; picture: boolean; peaks: number[] }
const BARS = 200, VALUES = BARS * 32;
/** One file is measured at a time, so several uploads do not multiply the work. */
let measuring: Promise<unknown> = Promise.resolve();
export const inspect = (path: string, longest = MAX_SECONDS): Promise<Facts> => { const next = measuring.then(() => measure(path, longest)); measuring = next.catch(() => {}); return next; };
/** Decodes the whole file: that proves it is sound, gives its true length and the shape for the picture of it. */
async function measure(path: string, longest: number): Promise<Facts> {
  const { out } = await run(["ffprobe", "-v", "error", ...SAFE, "-show_entries", "stream=codec_type:format=duration:format_tags=title,album", "-of", "json", path]);
  const { streams = [], format = {} } = JSON.parse(out) as { streams?: { codec_type: string }[]; format?: { duration?: string; tags?: Record<string, string> } };
  if (!streams.some((stream) => stream.codec_type === "audio")) throw new SoundError("No sound in this file");
  if (Number(format.duration) > longest) throw new SoundError("This file is longer than a day", "too-long");
  const tags = Object.fromEntries(Object.entries(format.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value.trim()]));
  // 100 values per second are plenty for a picture, and an hour of them is small.
  const child = Bun.spawn(["ffmpeg", "-v", "error", ...SAFE, "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "4000", "-t", String(longest + 1), "-f", "s16le", "-"], { stdout: "pipe", stderr: "ignore" });
  // The header may lie about the length, so the decoder stops by itself, and the values for the picture never grow beyond a fixed number.
  let loud: number[] = [], every = 40;
  let count = 0, peak = 0, half: number | null = null;
  for await (const chunk of child.stdout) for (const byte of chunk) {
    if (half === null) { half = byte; continue; }
    const value = Math.abs(((half | (byte << 8)) << 16) >> 16);
    half = null;
    if (value > peak) peak = value;
    if (++count % every === 0) {
      loud.push(peak); peak = 0;
      if (loud.length >= VALUES * 2) { loud = Array.from({ length: VALUES }, (_, i) => Math.max(loud[i * 2]!, loud[i * 2 + 1]!)); every *= 2; }
    }
  }
  const seconds = count / 4000;
  if (seconds > longest) { await child.exited; throw new SoundError("This file is longer than a day", "too-long"); }
  if (seconds < 0.5) throw new SoundError("Nothing to hear in this file");
  const top = Math.max(1, ...Array.from({ length: BARS }, (_, i) => highest(loud, i))), peaks = Array.from({ length: BARS }, (_, i) => Math.round((highest(loud, i) / top) * 100));
  await child.exited;
  return { seconds, title: tags.title ?? "", album: tags.album ?? "", picture: streams.some((stream) => stream.codec_type === "video"), peaks };
}
function highest(values: number[], bar: number): number {
  let top = 0;
  for (let i = Math.floor((bar * values.length) / BARS), end = Math.max(i + 1, Math.floor(((bar + 1) * values.length) / BARS)); i < end; i++) top = Math.max(top, values[i] ?? 0);
  return top;
}

/** The picture inside a sound file, or one that somebody has chosen, as a plain square-friendly JPEG. */
export const picture = (path: string, target: string) => ffmpeg(["-v", "error", "-protocol_whitelist", "file,pipe", "-format_whitelist", "mp3,mov,ogg,flac,asf,matroska,aiff,image2,jpeg_pipe,png_pipe,webp_pipe,gif,mjpeg", "-i", path, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale='min(1000,iw)':-2", "-pix_fmt", "yuvj420p", "-f", "mjpeg", target]).then(() => {});

const LEVEL = (more = "") => `loudnorm=I=${LOUDNESS}:TP=-1.5:LRA=11${more}`;
async function measured(path: string, chain: string, stop?: AbortSignal): Promise<Record<string, number>> {
  const { log } = await ffmpeg([...SAFE, "-i", path, "-map", "0:a:0", "-af", `${chain}${LEVEL(":print_format=json")}`, "-f", "null", "-"], stop);
  return Object.fromEntries(Object.entries(JSON.parse(log.slice(log.lastIndexOf("{"), log.lastIndexOf("}") + 1)) as Record<string, string>).map(([key, value]) => [key, Number(value)]));
}

/** Writes a polished copy, the original is never touched. `encode` are the output options of ffmpeg. */
export async function polish(input: string, output: string, sound: Sound, work: string, encode: string[], options: { stop?: AbortSignal; progress?: (part: number) => void } = {}): Promise<void> {
  const { stop, progress = () => {} } = options, range = [...(sound.start > 0 ? ["-ss", String(sound.start)] : []), ...(sound.end !== null ? ["-to", String(sound.end)] : [])];
  await mkdir(work, { recursive: true });
  try {
    if (sound.preset === "none") return void (await ffmpeg(["-v", "error", ...SAFE, ...range, "-i", input, "-map", "0:a:0", "-vn", ...encode, output], stop));
    let path = join(work, "raw.wav"), shape = "";
    const voice = sound.preset === "level" ? null : VOICE[sound.preset];
    await ffmpeg(["-v", "error", ...SAFE, ...range, "-i", input, "-map", "0:a:0", ...(voice ? ["-ac", "1", "-af", `highpass=f=${voice.low}`] : []), "-ar", "48000", "-c:a", "pcm_f32le", path], stop);
    // Brought to an even level first, so that noise and pauses are recognised in quiet recordings as well.
    const { input_i: level = -70 } = await measured(path, "", stop), gain = Math.min(45, -23 - level);
    if (!(level > -65)) throw new SoundError("Only silence between start and end");
    progress(0.1);
    if (voice) { path = await denoise(path, work, gain, voice.limit, (part) => progress(0.1 + part * 0.7), stop); shape = `${voice.shape},`; }
    const lift = voice ? "" : `volume=${gain.toFixed(1)}dB,`;
    const pauses = sound.cut ? "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.3:stop_periods=-1:stop_duration=0.6:stop_threshold=-45dB:stop_silence=0.6," : "";
    const chain = `${lift}${pauses}${shape}`, now = await measured(path, chain, stop);
    if (!Number.isFinite(now.input_i)) throw new SoundError("Only silence between start and end");
    progress(0.9);
    await ffmpeg(["-v", "error", "-i", path, "-af", `${chain}${LEVEL(`:measured_I=${now.input_i}:measured_TP=${now.input_tp}:measured_LRA=${now.input_lra}:measured_thresh=${now.input_thresh}:offset=${now.target_offset}:linear=true`)}`, "-ar", "48000", ...encode, output], stop);
    progress(1);
  } finally { await rm(work, { recursive: true, force: true }); }
}

/** Without DeepFilterNet the plain noise filter of ffmpeg steps in. */
async function denoise(path: string, work: string, gain: number, limit: number, progress: (part: number) => void, stop?: AbortSignal): Promise<string> {
  const tool = process.env.DEEP_FILTER || Bun.which("deep-filter"), clean = join(work, "clean.wav"), lift = `volume=${gain.toFixed(1)}dB,alimiter=limit=0.95:level=false`;
  if (!tool) { await ffmpeg(["-v", "error", "-i", path, "-af", `${lift},afftdn=nr=${limit > 20 ? 20 : 8}:nf=-40:tn=1`, "-c:a", "pcm_s16le", clean], stop); return clean; }
  const total = (await Bun.file(path).size) / (48_000 * 4), pieces = Math.max(1, Math.ceil((total - 1) / PIECE)), list: string[] = [];
  for (let i = 0; i < pieces; i++) {
    // Each piece starts a second early, because the filter needs a moment to know the noise.
    const early = i ? 1 : 0, name = `piece-${i}.wav`, from = i * PIECE - early;
    await ffmpeg(["-v", "error", "-ss", String(from), ...(i < pieces - 1 ? ["-t", String(PIECE + early)] : []), "-i", path, "-af", lift, "-c:a", "pcm_s16le", join(work, name)], stop);
    await run([tool, "-D", "-a", String(limit), "-o", join(work, "df"), join(work, name)], stop);
    await ffmpeg(["-v", "error", "-i", join(work, "df", name), "-af", `atrim=start=${early},asetpts=N/SR/TB`, "-c:a", "pcm_s16le", join(work, `done-${i}.wav`)], stop);
    list.push(`file 'done-${i}.wav'`);
    progress((i + 1) / pieces);
  }
  await Bun.write(join(work, "list.txt"), list.join("\n"));
  await ffmpeg(["-v", "error", "-f", "concat", "-i", join(work, "list.txt"), "-c", "copy", clean], stop);
  return clean;
}
