/** Endless content: choosing it, and its page on the shelf. */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Show } from "../server/ard.ts";
import type { SeriesRule } from "../server/audiobookshelf.ts";
import type { Station } from "../server/live.ts";
import type { Music } from "../server/navidrome.ts";
import type { Item } from "../server/store.ts";
import { api, ApiError, type ShelfItem } from "./api.ts";
import { t } from "./i18n.ts";
import { type PageProps, useLoad } from "./pages.tsx";
import { available, Tabs, useSettled } from "./sources.tsx";
import { close, HUSH } from "./player.tsx";
import { Alert, bookCover, Button, Cover, Field, go, Icon, itemCover, Panel, Pill, Say, Search, Switch } from "./ui.tsx";

type Way = "station" | "stories" | "music";
interface Shelf { choose: boolean; groups: { rule: SeriesRule; name: string; count: number; cover: string }[] }
const Paused = () => <div class="note"><b>{t("live.paused")}</b><p>{t("live.pausedText")} <a href="https://github.com/toniebox-reverse-engineering/teddycloud/issues/606" target="_blank" rel="noreferrer">{t("live.issue")}</a></p></div>;

export function AddLive({ state, run, refresh }: PageProps) {
  const kinds = available(state), ways: Way[] = ["station", ...(kinds.includes("books") || kinds.includes("ard") ? ["stories" as const] : []), ...(kinds.includes("music") ? ["music" as const] : [])];
  const [way, setWay] = useState<Way>("station"), [query, setQuery] = useState(""), settled = useSettled(query), [name, setName] = useState(""), [url, setUrl] = useState(""), [busy, setBusy] = useState(false), q = encodeURIComponent(settled);
  const key = `${way} ${settled}`, tagged = async <T,>(load: Promise<T>) => ({ key, data: await load });
  const radio = useLoad<{ key: string; data: Station[] } | null>(() => (way === "station" ? tagged(api(`/stations?q=${q}`)) : Promise.resolve(null)), [key], run);
  const shelf = useLoad<{ key: string; data: Shelf } | null>(() => (way === "stories" && kinds.includes("books") ? tagged(api(`/books?q=${q}`)) : Promise.resolve(null)), [key], run);
  const shows = useLoad<{ key: string; data: Show[] } | null>(() => (way === "stories" && kinds.includes("ard") ? tagged(api(`/ard?q=${q}`)) : Promise.resolve(null)), [key], run);
  const music = useLoad<{ key: string; data: Music } | null>(() => (way === "music" ? tagged(api(`/music?q=${q}`)) : Promise.resolve(null)), [key], run);
  // An answer to the question before does not belong here.
  const now = <T,>(answer: { key: string; data: T } | null) => (answer?.key === key ? answer.data : null);
  const add = async (input: object) => { setBusy(true); await run(async () => { const item = await api<Item>("/live", "POST", input); await refresh(); go(`/item/${item.id}`); }); setBusy(false); };
  const tiles = (title: string, list: { id: string; name: string; hint: string; cover: string; input: object }[]) => !!list.length && <section style="margin-bottom:34px"><h2 style="margin-bottom:14px">{title}</h2><div class="tiles">{list.map((entry) => <button type="button" class="tile" key={entry.id} disabled={busy} onClick={() => add(entry.input)}><Cover src={bookCover(entry.cover)} name={entry.name} /><b>{entry.name}</b><span class="small muted">{entry.hint}</span></button>)}</div></section>;
  const loading = way === "station" ? !now(radio) : way === "music" ? !now(music) : (kinds.includes("books") && !now(shelf)) || (kinds.includes("ard") && !now(shows));
  const found = way === "station" ? now(radio)?.length : way === "music" ? (now(music)?.playlists.length ?? 0) + (now(music)?.albums.length ?? 0) : (now(shelf)?.groups.length ?? 0) + (now(shows)?.length ?? 0);
  return <main>
    <Say title={t("live.title")} text={t("live.text")} /><Tabs state={state} on="live" />
    {!state.liveChips && <Paused />}
    <div class="wrap" role="group" aria-label={t("live.what")} style="margin:0 0 14px">{ways.map((entry) => <Pill key={entry} on={way === entry} onClick={() => { setWay(entry); setQuery(""); }}>{t(`live.${entry}`)}</Pill>)}</div>
    <p style="max-width:640px;margin-bottom:18px">{t(`live.${way}Text`)}</p>
    <div style="max-width:560px;margin-bottom:22px"><Search label={t(`live.${way}Search`)} value={query} onInput={setQuery} /></div>
    {loading ? <p class="muted" role="status">{t("src.loading")}</p> : !found && !now(shelf)?.choose && <p class="muted" style="margin-bottom:22px">{t("src.none")}</p>}
    {way === "station" && <div class="cols even">
      {!!found && <Panel title={t(settled ? "live.found" : "live.children")}><ul class="list roll">{now(radio)!.map((entry) => <li key={entry.id}><button type="button" class="tick" disabled={busy} onClick={() => add({ kind: "station", name: entry.name, url: entry.url })}><span class="grow name">{entry.name}<br /><span class="small muted" style="font-weight:400">{[entry.country, entry.detail].filter(Boolean).join(", ")}</span></span><Icon name="plus" /></button></li>)}</ul><p class="small muted gap">{t("live.directory")}</p></Panel>}
      <Panel title={t("live.own")}><form class="stack" onSubmit={(event) => { event.preventDefault(); void add({ kind: "station", name, url }); }}><Field label={t("add.name")} value={name} onInput={setName} /><Field label={t("live.address")} type="url" placeholder="https://" value={url} onInput={setUrl} /><p class="small muted">{t("live.addressHint")}</p><Button submit kind="line" disabled={busy || !name.trim() || !url.trim()}>{t(busy ? "live.trying" : "add.put")}</Button></form></Panel></div>}
    {way === "stories" && <>{now(shelf)?.choose && <div class="note"><p>{t("live.choose")} <a href="#/add/books">{t("live.chooseLink")}</a></p></div>}{tiles(t("live.fromBooks"), (now(shelf)?.groups ?? []).map((group) => ({ id: `${group.rule.kind}:${group.rule.value}`, name: group.name, hint: t("add.count", { n: group.count }), cover: group.cover, input: { kind: "stories", name: group.name, rule: group.rule } })))}
      {tiles("ARD Audiothek", (now(shows) ?? []).map((show) => ({ id: show.id, name: show.title, hint: t("add.count", { n: show.count }), cover: show.cover, input: { kind: "stories", name: show.title, rule: { kind: "programme", value: show.id } } })))}</>}
    {way === "music" && (["playlists", "albums"] as const).map((kind) => tiles(t(`music.${kind}`), (now(music)?.[kind] ?? []).map((album) => ({ id: album.id, name: album.title, hint: t("music.count", { n: album.count }), cover: album.id, input: { kind: "music", name: album.title, id: album.id } }))))}
  </main>;
}

export function LiveItem({ item, state, run, refresh, onMap }: PageProps & { item: ShelfItem; onMap: () => void }) {
  const live = item.live!, player = useRef<HTMLAudioElement | null>(null), [on, setOn] = useState<"" | "wait" | "play">(""), [sure, setSure] = useState(false);
  const stop = () => { const audio = player.current; player.current = null; if (audio) { audio.onerror = audio.onplaying = null; audio.pause(); audio.removeAttribute("src"); audio.load(); } setOn(""); };
  useEffect(() => { addEventListener(HUSH, stop); return () => { removeEventListener(HUSH, stop); stop(); }; }, []);
  const listen = () => {
    if (on) return stop();
    close();
    const audio = (player.current = new Audio(`/api/live/${item.id}/listen`)), failed = () => { if (player.current !== audio) return; stop(); void run(async () => { throw new ApiError("no-stream"); }); };
    audio.onplaying = () => setOn("play"); audio.onerror = failed; audio.onended = stop;
    setOn("wait");
    // It starts inside the tap, otherwise phones stay silent.
    audio.play().catch(failed);
  };
  return <main>
    <Say title={item.title} text={t(`live.${live.kind}About`)} />
    <div class="cols"><Panel><div class="row" style="align-items:flex-start;margin-bottom:18px"><span style="width:112px;flex:none"><Cover src={itemCover(item)} name={item.title} /></span><div class="grow"><h2 style="overflow-wrap:anywhere">{item.title}</h2><p class="muted" style="margin-top:4px">{t(`live.${live.kind}`)}</p><p class="status ok"><Icon name="ok" size={20} />{t("live.ready")}</p></div></div>
      {live.kind === "station" && <p class="small muted" style="overflow-wrap:anywhere;margin-bottom:18px">{live.url}</p>}
      {live.kind === "music" && <div style="margin-bottom:18px"><Switch label={t("live.shuffle")} hint={t("live.shuffleHint")} on={live.shuffle} onChange={(shuffle) => run(async () => { await api(`/live/${item.id}`, "PATCH", { shuffle }); await refresh(); })} /></div>}
      <div class="stack"><Button full icon={on ? "stop" : "play"} onClick={listen}>{t(on === "wait" ? "own.loading" : on ? "own.stop" : "live.listen")}</Button>
        <Button full kind="line" disabled={!state.liveChips} onClick={onMap}>{t("item.map")}</Button><Button full kind="line" icon="print" onClick={() => go(`/labels/${item.id}`)}>{t("item.label")}</Button></div></Panel>
      <div class="stack" style="gap:20px">{!state.liveChips && <Paused />}
        <Panel title={t("live.limits")}><ul class="list small"><li>{t("live.limitNet")}</li><li>{t("live.limitStart")}</li></ul></Panel>
        <Panel>{sure ? <div class="stack"><p>{t("live.removeSure")}</p><Button kind="red" full onClick={async () => { stop(); if (await run(() => api(`/items/${item.id}`, "DELETE"))) { go("/"); await refresh(); } }}>{t("item.remove")}</Button><Button kind="line" full onClick={() => setSure(false)}>{t("cancel")}</Button></div> : <Button kind="line" full onClick={() => setSure(true)}>{t("item.remove")}</Button>}</Panel></div></div>
  </main>;
}
