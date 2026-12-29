import { useEffect, useRef, useState } from "preact/hooks";
import type { Track } from "../server/listen.ts";
import { api, ApiError } from "./api.ts";
import { t } from "./i18n.ts";
import { Cover, Icon } from "./ui.tsx";

/** What is listened to: a finished file (`file:` and its path) or something a source offers (its id). */
export interface Sound { of: string; name: string; cover: string | null }
interface Now extends Sound { tracks: Track[]; index: number; time: number; state: "loading" | "playing" | "paused" | "failed"; mp3: boolean }

export const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
/** Other places that make sound stop when this one starts. */
export const HUSH = "teddygator-hush";

let now: Now | null = null, audio: HTMLAudioElement | null = null, asked = 0, base = 0, wanted: number | null = null;
const watchers = new Set<() => void>();
const set = (patch: Partial<Now> | null) => { now = patch && ({ ...now, ...patch } as Now); watchers.forEach((tell) => tell()); };

export function close(): void {
  asked++;
  if (audio) { audio.pause(); audio.removeAttribute("src"); audio.load(); }
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
  set(null);
}

function start(): void {
  const mine = asked;
  audio!.play().catch((error) => { if (mine === asked && now && error.name === "NotAllowedError") set({ state: "paused" }); });
}

/** One player for the whole page, so the sound goes on while somebody looks around. */
function element(): HTMLAudioElement {
  if (audio) return audio;
  const player = (audio = new Audio()), silent = () => player.src === SILENCE;
  player.preload = "auto";
  player.addEventListener("loadedmetadata", () => { if (wanted !== null && !silent()) { player.currentTime = wanted; wanted = null; } });
  player.addEventListener("playing", () => { if (now && !silent()) set({ state: "playing" }); });
  player.addEventListener("waiting", () => { if (now && !silent() && now.state === "playing") set({ state: "loading" }); });
  player.addEventListener("pause", () => { if (now && !silent() && !player.ended && now.state !== "failed") set({ state: "paused" }); });
  player.addEventListener("timeupdate", () => {
    if (!now || silent() || wanted !== null) return;
    const at = base + player.currentTime, { tracks } = now, url = tracks[now.index]!.url;
    // Tracks in the same file follow each other without anybody doing anything.
    let index = now.index;
    while (tracks[index + 1]?.url === url && at >= tracks[index + 1]!.start) index++;
    while (index > 0 && tracks[index - 1]!.url === url && at < tracks[index]!.start - 0.5) index--;
    const changed = index !== now.index;
    set({ index, time: Math.max(0, at - tracks[index]!.start) });
    if (changed) announce();
  });
  player.addEventListener("ended", () => {
    if (!now || silent()) return;
    const url = now.tracks[now.index]!.url, next = now.tracks.findIndex((track, i) => i > now!.index && track.url !== url);
    if (next > 0) play(next); else set({ state: "paused", time: now.tracks[now.index]!.seconds });
  });
  player.addEventListener("error", () => {
    if (!now || silent() || !player.getAttribute("src")) return;
    if (now.tracks[now.index]?.mp3 && !now.mp3) { set({ mp3: true }); play(now.index, now.time); }
    else set({ state: "failed" });
  });
  return player;
}

function play(index: number, time = 0): void {
  const track = now!.tracks[index]!, player = element(), at = track.start + time, same = !now!.mp3 && player.getAttribute("src") === track.url && player.readyState > 0;
  set({ index, time, state: "loading" });
  if (same) player.currentTime = at;
  else { base = now!.mp3 ? at : 0; wanted = now!.mp3 || !at ? null : at; player.src = now!.mp3 ? `${track.url}&as=mp3&from=${at}` : track.url; }
  start();
  announce();
}

/** For the lock screen and the buttons of headphones. */
function announce(): void {
  if (!now || !("mediaSession" in navigator)) return;
  const session = navigator.mediaSession, cover = now.cover && new URL(now.cover, location.href).href;
  session.metadata = new MediaMetadata({ title: titleOf(now, now.index), artist: now.name, artwork: cover ? [{ src: cover }] : [] });
  session.setActionHandler("play", toggle); session.setActionHandler("pause", toggle);
  session.setActionHandler("previoustrack", () => step(-1)); session.setActionHandler("nexttrack", () => step(1));
}
const titleOf = ({ tracks, name }: Now, index: number) => tracks[index]?.title || (tracks.length > 1 ? t("listen.track", { n: index + 1 }) : name);

function toggle(): void {
  if (!now?.tracks.length) return;
  if (now.state === "playing" || now.state === "loading") audio!.pause();
  else if (now.state === "failed" || audio!.ended) play(now.state === "failed" ? now.index : 0);
  else { dispatchEvent(new Event(HUSH)); start(); }
}
function step(by: number): void {
  if (!now) return;
  // As everywhere: back means to the start first, and only then to the one before.
  const index = by < 0 && now.time > 3 ? now.index : now.index + by;
  if (now.tracks[index]) play(index); else if (by < 0) play(0);
}

/** `at`: the track to start with. The same one again pauses it or lets it go on. */
export function listen(sound: Sound, at = 0): void {
  if (now?.of === sound.of && now.tracks.length && (now.index === at || !now.tracks[at])) return toggle();
  dispatchEvent(new Event(HUSH));
  if (now?.of === sound.of && now.tracks.length) return play(at);
  const mine = ++asked, player = element();
  // Phones only let sound start right after a tap, so it starts silent and gets its sound later.
  player.src = SILENCE; void player.play().catch(() => {});
  now = null; set({ ...sound, tracks: [], index: at, time: 0, state: "loading", mp3: false });
  api<Track[]>(`/listen?${sound.of.startsWith("file:") ? `file=${encodeURIComponent(sound.of.slice(5))}` : `id=${encodeURIComponent(sound.of)}`}`)
    .then((tracks) => { if (mine !== asked) return; if (!tracks.length) throw new ApiError("not-found"); set({ tracks }); play(tracks[at] ? at : 0); })
    .catch(() => { if (mine === asked) set({ state: "failed" }); });
}

export function useNow(): Now | null {
  const [, tell] = useState(0);
  useEffect(() => { const change = () => tell((n) => n + 1); watchers.add(change); return () => { watchers.delete(change); }; }, []);
  return now;
}

/** With text on the page of a story, round and small in a list. */
export function Listen({ sound, at, big, name }: { sound: Sound; /** Only this track of it. */ at?: number; big?: boolean; /** What the track is called. */ name?: string }) {
  const playing = useNow(), mine = playing?.of === sound.of && (at === undefined || playing.index === at) && playing.state !== "failed", on = mine && playing!.state !== "paused";
  const click = () => (at === undefined && playing?.of === sound.of && playing.tracks.length ? toggle() : listen(sound, at));
  return big ? <button type="button" class="btn line full" onClick={click}><Icon name={on ? "pause" : "play"} size={22} />{t(on ? "listen.pause" : mine ? "listen.resume" : "listen.play")}</button>
    : <button type="button" class={`round hear${mine ? " on" : ""}`} aria-label={t(on ? "listen.pauseOf" : "listen.playOf", { name: name ?? sound.name })} onClick={click}><Icon name={on ? "pause" : "play"} size={20} /></button>;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
export function PlayerBar() {
  const it = useNow(), [open, setOpen] = useState(false), [drag, setDrag] = useState<number | null>(null), list = useRef<HTMLOListElement>(null);
  useEffect(() => { if (!it) setOpen(false); }, [!it]);
  useEffect(() => { if (open) list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [open, it?.index]);
  if (!it) return null;
  const track = it.tracks[it.index], length = track?.seconds ?? 0, time = Math.min(drag ?? it.time, length || Infinity), on = it.state === "playing" || it.state === "loading", many = it.tracks.length > 1, title = titleOf(it, it.index);
  return <section class="player" aria-label={t("listen.play")}>
    {open && many && <ol class="queue" ref={list}>{it.tracks.map((entry, i) => <li key={i}><button type="button" aria-current={i === it.index ? "true" : undefined} onClick={() => play(i)}><span class="small">{i + 1}</span><span class="grow">{titleOf(it, i)}</span><span class="small">{clock(entry.seconds)}</span></button></li>)}</ol>}
    <div class="playrow"><span class="pic"><Cover src={it.cover} name={it.name} /></span>
      <div class="grow what"><b>{title}</b><span class="small muted" role="status">{it.state === "failed" ? t("listen.failed") : it.state === "loading" ? t("listen.loading") : title === it.name ? "" : it.name}</span></div>
      {many && <button type="button" class="round extra" aria-label={t("listen.back")} onClick={() => step(-1)}><Icon name="prev" /></button>}
      <button type="button" class="round main" disabled={!it.tracks.length} aria-label={t(on ? "listen.pause" : "listen.resume")} onClick={toggle}><Icon name={on ? "pause" : "play"} /></button>
      {many && <button type="button" class="round extra" aria-label={t("listen.next")} disabled={!it.tracks[it.index + 1]} onClick={() => step(1)}><Icon name="skip" /></button>}
      {many && <button type="button" class="round" aria-label={t("listen.tracks")} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="list" /></button>}
      <button type="button" class="round" aria-label={t("listen.close")} onClick={close}><Icon name="close" /></button></div>
    <div class="playrow time"><span class="small">{clock(time)}</span>
      <input class="slide grow" type="range" min={0} max={Math.max(1, Math.floor(length))} step={1} value={Math.floor(time)} disabled={!length} aria-label={t("listen.at")} aria-valuetext={t("listen.of", { time: clock(time), all: clock(length) })}
        onInput={(event) => setDrag(Number(event.currentTarget.value))} onChange={(event) => { play(it.index, Number(event.currentTarget.value)); setDrag(null); }} />
      <span class="small">{clock(length)}</span></div>
  </section>;
}
