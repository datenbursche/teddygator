/** Own recordings: bringing files along, cutting them, choosing how they should sound. */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Preset } from "../server/sound.ts";
import type { Track, Upload } from "../server/uploads.ts";
import { api, ApiError, type State } from "./api.ts";
import { clock, minutes, t } from "./i18n.ts";
import { type PageProps, useLoad } from "./pages.tsx";
import { Tabs } from "./sources.tsx";
import { close, HUSH, SILENCE } from "./player.tsx";
import { Alert, bookCover, Button, Cover, Dialog, go, Icon, Panel, Say, Switch } from "./ui.tsx";

type View = Omit<Upload, "tracks"> & { tracks: (Omit<Track, "made"> & { polished: number | null })[]; item: string | null };
type Entry = Omit<Upload, "tracks"> & { files: number; seconds: number; item: string | null };
const PRESET_ORDER: Preset[] = ["armchair", "cassette", "outside", "level", "none"];
/** iPhones only offer files whose type or ending they know. */
const SOUNDS = "audio/*,.mp3,.m4a,.m4b,.aac,.wav,.ogg,.oga,.opus,.flac,.wma,.aif,.aiff,.caf,.amr,.mka";
const coverOf = ({ id, cover }: { id: string; cover: number }) => (cover ? bookCover(`own-${id}-${cover}`) : null);

/** With fetch nobody learns how far a large file has got. */
function send<T>(path: string, file: File, onProgress: (part: number) => void): Promise<T> {
  return new Promise((done, fail) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api${path}`);
    request.setRequestHeader("x-teddygator", "1");
    request.setRequestHeader("content-type", "application/octet-stream");
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    request.onerror = () => fail(new ApiError("offline"));
    request.onload = () => { let data: any = {}; try { data = JSON.parse(request.responseText); } catch { /* a proxy answered */ } request.status < 300 ? done(data) : fail(new ApiError(data.error ?? (request.status === 413 ? "too-big" : "unknown"))); };
    request.send(file);
  });
}
/** Files that were refused, shown on the page of the recording they were meant for. */
const refused = new Map<string, { name: string; code: string }[]>();
interface Sending { name: string; n: number; of: number; part: number }
async function sendAll(id: string, files: File[], show: (now: Sending | null) => void): Promise<void> {
  const bad: { name: string; code: string }[] = [];
  for (const [i, file] of files.entries()) {
    const now = { name: file.name, n: i + 1, of: files.length };
    show({ ...now, part: 0 });
    try { await send(`/uploads/${id}/tracks?name=${encodeURIComponent(file.name)}`, file, (part) => show({ ...now, part })); }
    catch (error) { const code = (error as Error).message; if (code === "login") throw error; bad.push({ name: file.name, code }); }
  }
  refused.set(id, bad);
  show(null);
}
const Files = ({ label, main, onFiles }: { label: string; main?: boolean; onFiles: (files: File[]) => void }) =>
  <label class={`btn ${main ? "main" : "line"} filebtn`}><Icon name="plus" size={22} />{label}<input type="file" multiple accept={SOUNDS} onChange={(event) => { const input = event.currentTarget, files = [...(input.files ?? [])]; input.value = ""; if (files.length) onFiles(files); }} /></label>;
const Bar = ({ label, part }: { label: string; part: number }) => <div role="status"><p style="overflow-wrap:anywhere">{label}</p><div class="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}><i style={`width:${Math.max(3, part * 100)}%`} /></div></div>;
const Uploading = ({ now }: { now: Sending }) => <Bar label={now.part < 1 ? t("own.sending", { name: now.name, i: now.n, of: now.of }) : t("own.reading", { name: now.name })} part={now.part} />;

export function AddOwn({ state, run }: PageProps) {
  const [now, setNow] = useState<Sending | null>(null), list = useLoad<Entry[]>(() => api("/uploads"), [], run);
  const start = (recorded: boolean) => (files: File[]) => run(async () => {
    const { id } = await api<View>("/uploads", "POST", { recorded });
    try { await sendAll(id, files, setNow); } finally { setNow(null); }
    // Nothing of it was sound: then there is nothing to edit either.
    if (!(await api<View>(`/uploads/${id}`)).tracks.length) { const code = refused.get(id)?.[0]?.code; refused.delete(id); await api(`/uploads/${id}`, "DELETE"); throw new ApiError(code ?? "no-sound"); }
    go(`/own/${id}`);
  });
  return <main>
    <Say title={t("own.title")} text={t("own.text")} /><Tabs state={state} on="own" />
    {now ? <div style="max-width:640px"><Panel><Uploading now={now} /><p class="small muted gap">{t("own.stay")}</p></Panel></div>
      : <div class="cols even"><Panel title={t("own.recorded")}><p style="margin-bottom:18px">{t("own.recordedText")}</p><Files main label={t("own.choose")} onFiles={start(true)} /></Panel>
        <Panel title={t("own.finished")}><p style="margin-bottom:18px">{t("own.finishedText")}</p><Files label={t("own.choose")} onFiles={start(false)} /></Panel></div>}
    {!!list?.length && <section style="margin-top:34px"><h2 style="margin-bottom:14px">{t("own.list")}</h2><div class="tiles">{list.map((entry) => <a class="tile" key={entry.id} href={`#/own/${entry.id}`}><Cover src={coverOf(entry)} name={entry.title || "?"} /><b>{entry.title || t("own.untitled")}</b><span class="small muted">{t("own.files", { n: entry.files })}, {minutes(entry.seconds)}<br />{t(entry.state === "working" ? "own.working" : entry.item && entry.state === "done" ? "own.onShelf" : "own.draft")}</span></a>)}</div></section>}
  </main>;
}

/** One player for the whole page. Phones only let sound start right after a tap, so it starts silent and gets its sound later. */
function usePlayer(run: PageProps["run"]) {
  const audio = useRef<HTMLAudioElement | null>(null), asked = useRef(0), [on, setOn] = useState<{ key: string; loading: boolean } | null>(null);
  const stop = () => { asked.current++; const player = audio.current; if (player) { player.pause(); if (player.src.startsWith("blob:")) URL.revokeObjectURL(player.src); player.removeAttribute("src"); } setOn(null); };
  useEffect(() => { addEventListener(HUSH, stop); return () => { removeEventListener(HUSH, stop); stop(); }; }, []);
  const play = (key: string, path: string) => {
    const again = on?.key === key;
    stop();
    if (again) return;
    close();
    const player = (audio.current ??= new Audio()), mine = asked.current;
    player.onended = null; player.src = SILENCE; void player.play().catch(() => {});
    setOn({ key, loading: true });
    void run(async () => {
      try {
        const response = await fetch(`/api${path}`);
        if (!response.ok) throw new ApiError((await response.json().catch(() => ({}))).error ?? "unknown");
        const sound = await response.blob();
        if (mine !== asked.current) return;
        player.src = URL.createObjectURL(sound); player.onended = stop;
        await player.play(); setOn({ key, loading: false });
      } catch (error) { if (mine === asked.current) { stop(); throw error; } }
    });
  };
  return { on, play, stop };
}
type Player = ReturnType<typeof usePlayer>;
const Listen = ({ player, name, label, path }: { player: Player; name: string; label: string; path: string }) => { const mine = player.on?.key === name; return <Button kind="line" icon={mine ? "stop" : "play"} onClick={() => player.play(name, path)}>{mine ? t(player.on!.loading ? "own.loading" : "own.stop") : label}</Button>; };

/** Saves when the field is left, so typing is never interrupted by an answer. */
function Named({ label, value, onSave }: { label: string; value: string; onSave: (value: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <label class="field">{label}<input value={text} autocomplete="off" onInput={(event) => setText(event.currentTarget.value)} onChange={() => (text.trim() ? text.trim() !== value && onSave(text.trim()) : setText(value))} /></label>;
}
function Cut({ track, upload, player, onSave }: { track: View["tracks"][number]; upload: View; player: Player; onSave: (range: { start: number; end: number | null }) => void }) {
  const [range, setRange] = useState({ start: track.start, end: track.end ?? track.seconds });
  useEffect(() => setRange({ start: track.start, end: track.end ?? track.seconds }), [track.start, track.end]);
  const limit = (side: "start" | "end", value: number) => (side === "start" ? { ...range, start: Math.min(Math.max(0, value), range.end - 1) } : { ...range, end: Math.max(Math.min(track.seconds, value), range.start + 1) });
  const save = (next: typeof range) => { setRange(next); onSave({ start: next.start, end: next.end >= track.seconds - 0.05 ? null : next.end }); };
  const path = (from: number, to: number) => `/uploads/${upload.id}/tracks/${track.id}/listen?side=before&preset=none&from=${from}&to=${to}`;
  return <div class="stack" style="gap:16px">
    <svg class="wave" viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true">{track.peaks.map((peak, i) => { const at = (i / track.peaks.length) * track.seconds, height = Math.max(2, peak * 0.56); return <rect key={i} x={i + 0.15} y={30 - height / 2} width="0.7" height={height} class={at >= range.start && at <= range.end ? "in" : ""} />; })}</svg>
    {(["start", "end"] as const).map((side) => { const value = range[side], label = t(`own.${side}`); return <div key={side}><div class="row"><b class="grow" style="font-weight:600">{label}</b><output>{clock(value)}</output></div>
      <div class="row"><button type="button" class="round" aria-label={t("own.earlier", { what: label })} onClick={() => save(limit(side, value - 1))}><Icon name="minus" /></button><input class="slide grow" type="range" min={0} max={track.seconds} step={0.1} value={value} aria-label={label} aria-valuetext={clock(value)} onInput={(event) => setRange(limit(side, Number(event.currentTarget.value)))} onChange={(event) => save(limit(side, Number(event.currentTarget.value)))} /><button type="button" class="round" aria-label={t("own.later", { what: label })} onClick={() => save(limit(side, value + 1))}><Icon name="plus" /></button></div></div>; })}
    <div class="wrap"><Listen player={player} name={`${track.id}-start`} label={t("own.hearStart")} path={path(range.start, range.end)} /><Listen player={player} name={`${track.id}-end`} label={t("own.hearEnd")} path={path(Math.max(range.start, range.end - 8), range.end)} /></div>
  </div>;
}

export function OwnPage({ id, run, refresh }: PageProps & { id: string }) {
  const [upload, setUpload] = useState<View | null>(null), [open, setOpen] = useState<string | null>(null), [now, setNow] = useState<Sending | null>(null), [sure, setSure] = useState<"all" | string | null>(null), [bad, setBad] = useState(refused.get(id) ?? []), player = usePlayer(run);
  const load = () => run(async () => setUpload(await api(`/uploads/${id}`)));
  useEffect(() => { void load(); }, [id]);
  useEffect(() => { if (upload?.state !== "working") return; const timer = setInterval(() => void load(), 1000); return () => clearInterval(timer); }, [upload?.state]);
  if (!upload) return <main />;
  const busy = upload.state === "working", { tracks } = upload, shown = tracks.length === 1 ? tracks[0]!.id : open;
  const save = (patch: object) => run(async () => { try { setUpload(await api(`/uploads/${id}`, "PATCH", patch)); } catch (error) { await load(); throw error; } });
  const move = (from: number, to: number) => { const ids = tracks.map((track) => ({ id: track.id })); ids.splice(to, 0, ...ids.splice(from, 1)); void save({ tracks: ids }); };
  const sample = tracks.find((track) => track.id === shown) ?? tracks[0], length = sample ? (sample.end ?? sample.seconds) - sample.start : 0;
  // The very beginning is often silence, so the comparison starts a little later.
  const compare = (side: string) => sample && `/uploads/${id}/tracks/${sample.id}/listen?side=${side}&preset=${upload.preset}&cut=${upload.cut ? 1 : 0}&from=${(sample.start + Math.min(30, length * 0.1)).toFixed(1)}&to=${sample.end ?? sample.seconds}`;
  const finish = () => { player.stop(); return run(async () => setUpload(await api(`/uploads/${id}/finish`, "POST"))); };
  const total = tracks.reduce((sum, track) => sum + (track.end ?? track.seconds) - track.start, 0);
  return <main>
    <Say title={upload.title || t("own.untitled")} text={t(busy ? "own.busyText" : upload.state === "done" && upload.item ? "own.doneText" : "own.editText")}><Button kind="line" icon="back" onClick={() => go("/add/own")}>{t("back")}</Button>{upload.item && upload.state === "done" && <Button onClick={async () => { await refresh(); go(`/item/${upload.item}`); }}>{t("own.toStory")}</Button>}</Say>
    {bad.length > 0 && <div style="margin-bottom:20px"><Alert><b>{t("own.refused")}</b>{bad.map((file, i) => <span key={i} style="display:block;overflow-wrap:anywhere">{file.name}: {t(`err.${file.code}`)}</span>)}<div style="margin-top:10px"><Button kind="edge" onClick={() => { refused.delete(id); setBad([]); }}>{t("ok")}</Button></div></Alert></div>}
    {busy ? <div style="max-width:640px"><Panel><Bar label={t("own.polishing")} part={upload.progress} /><p class="small muted" style="margin:10px 0 16px">{t("own.leave")}</p><Button kind="line" full onClick={() => run(async () => { await api(`/uploads/${id}/stop`, "POST"); await load(); })}>{t("cancel")}</Button></Panel></div> : <div class="cols">
      <Panel title={t("own.tracks", { n: tracks.length })}><p class="small muted" style="margin-bottom:12px">{t("own.tracksHint")}</p>
        <ol class="takes">{tracks.map((track, i) => <li key={track.id}>
          {tracks.length > 1 && <div class="row"><button type="button" class="row grow take" aria-expanded={shown === track.id} onClick={() => { player.stop(); setOpen(shown === track.id ? null : track.id); }}><span class="grow"><b>{track.title}</b><br /><span class="small muted">{clock((track.end ?? track.seconds) - track.start)}</span></span><Icon name={shown === track.id ? "up" : "down"} /></button></div>}
          {shown === track.id && <div class="stack" style="gap:18px;padding:10px 0 14px"><Named label={t("own.trackName")} value={track.title} onSave={(title) => save({ tracks: tracks.map((one) => ({ id: one.id, ...(one.id === track.id ? { title } : {}) })) })} />
            <Cut track={track} upload={upload} player={player} onSave={(range) => save({ tracks: tracks.map((one) => ({ id: one.id, ...(one.id === track.id ? range : {}) })) })} />
            {tracks.length > 1 && <div class="wrap"><Button kind="line" icon="up" disabled={!i} onClick={() => move(i, i - 1)}>{t("own.up")}</Button><Button kind="line" icon="down" disabled={i === tracks.length - 1} onClick={() => move(i, i + 1)}>{t("own.down")}</Button><Button kind="line" icon="close" onClick={() => setSure(track.id)}>{t("own.drop")}</Button></div>}</div>}</li>)}</ol>
        <div class="gap">{now ? <Uploading now={now} /> : <Files label={t("own.more")} onFiles={(files) => run(async () => { try { await sendAll(id, files, setNow); } finally { setNow(null); setBad(refused.get(id) ?? []); await load(); } })} />}</div></Panel>
      <div class="stack" style="gap:20px">
        <Panel title={t("own.name")}><div class="row" style="align-items:flex-start"><span style="width:96px;flex:none"><Cover src={coverOf(upload)} name={upload.title || "?"} /></span><div class="grow stack"><Named label={t("add.name")} value={upload.title} onSave={(title) => save({ title })} />
          <label class="btn line filebtn">{t(upload.cover ? "own.otherPicture" : "own.picture")}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const input = event.currentTarget, file = input.files?.[0]; input.value = ""; if (file) void run(async () => setUpload(await send(`/uploads/${id}/cover`, file, () => {}))); }} /></label></div></div></Panel>
        <Panel title={t("own.sound")}><div class="stack" style="gap:10px" role="group" aria-label={t("own.sound")}>{PRESET_ORDER.map((preset) => <button type="button" class="plan" key={preset} aria-pressed={upload.preset === preset} onClick={() => { player.stop(); if (upload.preset !== preset) void save({ preset, ...(preset === "none" ? { cut: false } : upload.preset === "none" && preset !== "level" ? { cut: true } : {}) }); }}><span class="check"><Icon name="ok" size={20} /></span><span class="grow"><b>{t(`preset.${preset}`)}</b><span class="small muted">{t(`preset.${preset}Text`)}</span></span></button>)}</div>
          {upload.preset !== "none" && <><div style="margin:10px 0"><Switch label={t("own.pauses")} hint={t("own.pausesHint")} on={upload.cut} onChange={(cut) => { player.stop(); void save({ cut }); }} /></div>
            {sample && <><div class="wrap"><Listen player={player} name="before" label={t("own.before")} path={compare("before")!} /><Listen player={player} name="after" label={t("own.after")} path={compare("after")!} /></div><p class="small muted" style="margin-top:10px">{t("own.compare")}</p></>}</>}</Panel>
        <Panel>{upload.state === "failed" && <div style="margin-bottom:14px"><Alert>{t(`err.${upload.error}`)}</Alert></div>}<div class="stack"><p class="muted">{t("own.total", { n: tracks.length, time: minutes(total) })}</p><Button full disabled={!tracks.length || !!now} onClick={finish}>{t(upload.item ? "own.again" : "own.put")}</Button>{!upload.item && <Button full kind="line" onClick={() => setSure("all")}>{t("own.delete")}</Button>}</div></Panel>
      </div></div>}
    {sure && <Dialog title={t(sure === "all" ? "own.deleteSure" : "own.dropSure")} onClose={() => setSure(null)}><p class="muted" style="margin-bottom:18px">{t("own.deleteText")}</p><div class="stack"><Button kind="red" full onClick={() => { const what = sure; setSure(null); player.stop(); void run(async () => { if (what === "all") { await api(`/uploads/${id}`, "DELETE"); go("/add/own"); } else setUpload(await api(`/uploads/${id}/tracks/${what}`, "DELETE")); }); }}>{t(sure === "all" ? "own.delete" : "own.drop")}</Button><Button kind="line" full onClick={() => setSure(null)}>{t("cancel")}</Button></div></Dialog>}
  </main>;
}
