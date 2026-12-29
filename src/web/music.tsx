/** Music from Navidrome: whole albums by artist or title, and a mixtape of single songs. */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Album, AlbumOrder, Artist, Song, SongPlace } from "../server/navidrome.ts";
import { sortAlbums } from "../server/order.ts";
import type { Item } from "../server/store.ts";
import { api } from "./api.ts";
import { clock, minutes, t } from "./i18n.ts";
import { type PageProps, useLoad } from "./pages.tsx";
import { From, Loading, Tabs, useSettled } from "./sources.tsx";
import { Listen } from "./player.tsx";
import { Back, bookCover, Button, Cover, Field, go, Icon, Panel, Pill, Say, Search } from "./ui.tsx";

type MusicProps = PageProps & { rest: string[] };
const number = (n: number) => n.toLocaleString(document.documentElement.lang || undefined);
/** What was searched for and how far somebody got, so that going back leads to the same place. */
const last = { query: "", order: "added" as AlbumOrder, count: 60, artistOrder: "newest" as AlbumOrder, /** Where the open album was tapped. */ from: { path: "/add/music", name: "" } };
const openAlbum = (album: Album, from: { path: string; name: string }) => { last.from = from; go(`/add/music/${album.id}`); };

export function AddMusic({ rest: [page = "", id = ""], ...props }: MusicProps) {
  return page === "artist" ? <ArtistPage {...props} id={id} key={id} /> : page === "albums" ? <AllAlbums {...props} /> : page.startsWith("album-") ? <AlbumPage {...props} id={page} key={page} /> : <Overview {...props} />;
}

const Orders = <T extends AlbumOrder>({ value, options, onChange }: { value: T; options: readonly T[]; onChange: (value: T) => void }) =>
  <div class="wrap" role="group" aria-label={t("sort.name")} style="margin-bottom:18px">{options.map((key) => <Pill key={key} on={value === key} onClick={() => onChange(key)}>{t(`sort.${key}`)}</Pill>)}</div>;
/** `by`: with the artist, where albums of several artists stand together. */
const Tiles = ({ albums, by, facts, onOpen, strip }: { albums: Album[]; by?: boolean; facts?: boolean; onOpen: (album: Album) => void; strip?: boolean }) =>
  <div class={strip ? "strip" : "tiles"}>{albums.map((album) => <button type="button" class="tile" key={album.id} onClick={() => onOpen(album)}><Cover src={bookCover(album.id)} name={album.title} /><b>{album.title}</b>{by && album.by && <span class="by">{album.by}</span>}{!!album.year && <span class="year">{album.year}</span>}{facts && <span class="small muted">{t("music.count", { n: album.count })}, {minutes(album.seconds)}</span>}</button>)}</div>;
const Person = ({ artist }: { artist: Artist }) => <button type="button" class="person" onClick={() => go(`/add/music/artist/${artist.id}`)}><span class="face"><Cover src={artist.cover ? bookCover(artist.cover) : null} name={artist.name} /></span><span class="grow"><b>{artist.name}</b><span class="small muted">{t("music.albumCount", { n: artist.count })}</span></span><Icon name="next" size={20} /></button>;

const letterOf = (name: string) => { const first = name.trim().normalize("NFD").charAt(0).toUpperCase(); return /[A-Z]/.test(first) ? first : "#"; };
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
function Artists({ artists }: { artists: Artist[] }) {
  const groups = new Map<string, Artist[]>();
  for (const artist of artists) { const letter = letterOf(artist.name); groups.set(letter, [...(groups.get(letter) ?? []), artist]); }
  const shown = [...LETTERS, "#"].filter((letter) => groups.has(letter));
  const jump = (letter: string) => { const target = document.getElementById(`letter-${letter}`); target?.scrollIntoView({ block: "start" }); target?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); };
  return <section class="panel"><div class="row" style="margin-bottom:8px"><h2 class="grow">{t("music.artists")}</h2><span class="small muted">{number(artists.length)}</span></div>
    {artists.length > 12 && <div class="letters" role="group" aria-label={t("music.jump")}>{[...LETTERS, ...(groups.has("#") ? ["#"] : [])].map((letter) => <button type="button" key={letter} disabled={!groups.has(letter)} onClick={() => jump(letter)}>{letter}</button>)}</div>}
    {shown.map((letter) => <div class="people" id={`letter-${letter}`} key={letter}><h3>{letter}</h3><ul class="list">{groups.get(letter)!.map((artist) => <li key={artist.id}><Person artist={artist} /></li>)}</ul></div>)}</section>;
}

type Found = { query: string; artists: Artist[]; albums: Album[] };
type Start = { added: Album[]; total: number; artists: Artist[] };
function Overview({ state, run }: PageProps) {
  const [query, setQuery] = useState(last.query), settled = useSettled(query), [order, setOrder] = useState<"newest" | "oldest" | "title">("newest");
  last.query = query;
  const start = useLoad<Start>(() => api("/music/overview"), [], run), result = useLoad<Found | null>(async () => (settled ? { query: settled, ...(await api<Omit<Found, "query">>(`/music/find?q=${encodeURIComponent(settled)}`)) } : null), [settled], run), found = result?.query === settled ? result : null;
  const nothing = !!found && !found.artists.length && !found.albums.length, open = (album: Album) => openAlbum(album, { path: "/add/music", name: "" });
  return <main>
    {settled ? <Say title={t(nothing ? "music.nothing" : "music.found")} text={found ? (nothing ? t("music.nothingText", { q: settled }) : t("music.foundText", { what: [found.artists.length && t("music.artistCount", { n: found.artists.length }), found.albums.length && t("music.albumCount", { n: found.albums.length })].filter(Boolean).join(t("and")), q: settled })) : t("src.loading")} /> : <Say title={t("music.title")} text={t("music.text")} />}
    <Tabs state={state} on="music" />
    <div style="max-width:560px;margin-bottom:22px"><Search label={t("music.search")} value={query} onInput={setQuery} /><From name="Navidrome" /></div>
    {settled ? found && <>
      {!!found.artists.length && <><h2 style="margin-bottom:12px">{t("music.artists")}</h2><ul class="list panel tight" style="max-width:640px;margin-bottom:30px">{found.artists.map((artist) => <li key={artist.id}><Person artist={artist} /></li>)}</ul></>}
      {!!found.albums.length && <><h2 style="margin-bottom:12px">{t("music.albums")}</h2>{found.albums.length > 1 && <Orders value={order} options={["newest", "oldest", "title"] as const} onChange={setOrder} />}<Tiles albums={sortAlbums(found.albums, order)} by onOpen={open} /></>}
    </> : !start ? <Loading /> : !start.total ? <p class="muted">{t("music.none")}</p> : <>
      <div class="row" style="margin-bottom:12px"><h2 class="grow">{t("music.added")}</h2><Button kind="line" onClick={() => go("/add/music/albums")}>{t("music.all")}</Button></div>
      <Tiles albums={start.added} by strip onOpen={open} />
      <Artists artists={start.artists} /></>}
  </main>;
}

function ArtistPage({ id, run }: PageProps & { id: string }) {
  const artist = useLoad<{ name: string; albums: Album[] }>(() => api(`/music/artist/${id}`), [id], run), [order, setOrder] = useState(last.artistOrder);
  return <main><Back to="/add/music">{t("src.music")}</Back>
    {!artist ? <Loading /> : <><Say title={artist.name} text={t("music.artistText", { n: artist.albums.length })} />
      {artist.albums.length > 1 && <Orders value={order} options={["newest", "oldest", "title"] as const} onChange={(key) => { last.artistOrder = key; setOrder(key); }} />}
      <Tiles albums={sortAlbums(artist.albums, order)} facts onOpen={(album) => openAlbum(album, { path: `/add/music/artist/${id}`, name: artist.name })} /></>}
  </main>;
}

function AllAlbums({ run }: PageProps) {
  const [order, setOrder] = useState(last.order), [count, setCount] = useState(last.count), key = `${order} ${count}`;
  Object.assign(last, { order, count });
  const list = useLoad<{ total: number; albums: Album[] }>(() => api(`/music/albums?sort=${order}&count=${count}`), [key], run);
  return <main><Back to="/add/music">{t("src.music")}</Back>
    <Say title={t("music.all")} text={list ? t("music.allText", { count: number(list.total), n: list.total }) : t("src.loading")} />
    <Orders value={order} options={["added", "newest", "oldest", "title"] as const} onChange={(next) => { setOrder(next); setCount(60); }} />
    {list && <><Tiles albums={list.albums} by onOpen={(album) => openAlbum(album, { path: "/add/music/albums", name: t("music.all") })} />
      {list.albums.length < list.total && <p style="text-align:center;margin-top:24px"><Button kind="line" onClick={() => setCount(count + 60)}>{t("music.more")}</Button></p>}</>}
  </main>;
}

type Inside = { album: Album; songs: Song[] };
function AlbumPage({ id, run, refresh }: PageProps & { id: string }) {
  const data = useLoad<Inside>(() => api(`/music/${id}`), [id], run), [busy, setBusy] = useState(false);
  const add = async () => { setBusy(true); await run(async () => { const item = await api<Item>("/items", "POST", { bookId: id }); await refresh(); go(`/item/${item.id}`); }); setBusy(false); };
  return <main><Back to={last.from.path}>{last.from.name || t("src.music")}</Back>
    {!data ? <Loading /> : <><Say title={data.album.title} text={t("music.albumText")} />
      <div class="cols even"><Panel><div class="row" style="align-items:flex-start;margin-bottom:18px"><span style="width:112px;flex:none"><Cover src={bookCover(id)} name={data.album.title} /></span><div class="grow"><h2 style="overflow-wrap:anywhere">{data.album.title}</h2><p class="muted" style="margin-top:4px">{data.album.by}</p><p class="muted">{[data.album.year || "", t("music.count", { n: data.songs.length }), minutes(data.album.seconds)].filter(Boolean).join(", ")}</p></div></div>
        <div class="stack"><Button full disabled={busy || !data.songs.length} onClick={add}>{t(busy ? "add.putting" : "add.put")}</Button><Button full kind="line" icon="note" onClick={() => go(`/add/mixtape/${id}`)}>{t("music.single")}</Button></div></Panel>
        <Panel title={t("music.songs")}><ol class="songs">{data.songs.map((song, i) => <li key={song.id}><span>{i + 1}</span><b class="grow" style="font-weight:600;overflow-wrap:anywhere">{song.title}</b><span class="small">{clock(song.seconds)}</span><Listen sound={{ of: id, name: data.album.title, cover: bookCover(id) }} at={i} name={song.title} /></li>)}</ol></Panel></div></>}
  </main>;
}

/** The mixtape survives leaving the page, so songs can be collected in several searches. */
interface Tape { name: string; songs: Song[] }
const KEY = "teddygator-mixtape", MAX_SONGS = 99;
let tape: Tape = { name: "", songs: [] };
try { const saved = JSON.parse(localStorage.getItem(KEY) ?? "null"); if (Array.isArray(saved?.songs)) tape = saved; } catch { /* a private window may refuse */ }
function useTape() {
  const [now, set] = useState(tape);
  const change = (patch: Partial<Tape>) => { tape = { ...tape, ...patch }; try { localStorage.setItem(KEY, JSON.stringify(tape)); } catch { /* it still lives as long as the page */ } set(tape); };
  const toggle = (song: Song) => change({ songs: tape.songs.some((entry) => entry.id === song.id) ? tape.songs.filter((entry) => entry.id !== song.id) : [...tape.songs, song] });
  return { ...now, change, toggle };
}
type TapeState = ReturnType<typeof useTape>;
const tapeText = (songs: Song[]) => `${t("music.count", { n: songs.length })}, ${minutes(songs.reduce((sum, song) => sum + song.seconds, 0))}`;

const PLACES = ["all", "title", "artist"] as const, song = { query: "", place: "all" as SongPlace };
/** `/add/mixtape`, with the songs of one album behind it, or `tape` for the finished list on a phone. */
export function MixtapePage({ rest: [part = ""], ...props }: MusicProps) {
  const tape = useTape();
  if (part === "tape") return <main><Back to="/add/mixtape">{t("tape.find")}</Back><Say title={t("tape.title")} text={t("tape.order")} /><div style="max-width:640px"><TapePanel {...props} tape={tape} /></div></main>;
  return <Songs {...props} tape={tape} album={part.startsWith("album-") ? part : ""} key={part} />;
}
function Songs({ state, run, refresh, tape, album }: PageProps & { tape: TapeState; album: string }) {
  const [query, setQuery] = useState(album ? "" : song.query), [place, setPlace] = useState(song.place), settled = useSettled(query), key = `${place} ${settled}`;
  if (!album) Object.assign(song, { query, place });
  const inside = useLoad<Inside | null>(async () => (album ? api(`/music/${album}`) : null), [album], run);
  const result = useLoad<{ key: string; songs: Song[] } | null>(async () => (settled ? { key, songs: await api(`/music/songs?in=${place}&q=${encodeURIComponent(settled)}`) } : null), [key], run);
  const ofAlbum = !!album && !settled, songs = ofAlbum ? inside?.songs : settled ? (result?.key === key ? result.songs : undefined) : [];
  const missing = ofAlbum ? (songs ?? []).filter((entry) => !tape.songs.some((one) => one.id === entry.id)) : [];
  return <main>{album && <Back to={`/add/music/${album}`}>{inside?.album.title ?? t("back")}</Back>}
    <Say title={t("tape.title")} text={t("tape.text")} /><Tabs state={state} on="mixtape" />
    <div class="cols"><div>
      <div style="max-width:560px;margin-bottom:14px"><Search label={t("tape.search")} value={query} onInput={setQuery} /><From name="Navidrome" /></div>
      {!ofAlbum && <div class="wrap" role="group" aria-label={t("tape.where")} style="margin-bottom:18px">{PLACES.map((entry) => <Pill key={entry} on={place === entry} onClick={() => setPlace(entry)}>{t(`tape.in.${entry}`)}</Pill>)}</div>}
      {ofAlbum && inside && <div class="row albumhead"><h2 class="grow">{t("tape.from", { name: inside.album.title })}</h2>{!!missing.length && tape.songs.length + missing.length <= MAX_SONGS && <Button kind="line" onClick={() => tape.change({ songs: [...tape.songs, ...missing] })}>{t("tape.all")}</Button>}</div>}
      {!songs ? <Loading /> : !songs.length ? <p class="muted">{t(settled ? "src.none" : "tape.start")}</p> : <ul class="list panel tight">{songs.map((entry) => { const on = tape.songs.some((one) => one.id === entry.id); return <li key={entry.id} class="heard"><button type="button" role="checkbox" aria-checked={on} disabled={!on && tape.songs.length >= MAX_SONGS} class="tick pickrow" onClick={() => tape.toggle(entry)}>
        <span class="pic" style="width:44px"><Cover src={bookCover(entry.id)} name={entry.title} /></span><span class="grow name" style="text-decoration:none;color:var(--color-ink)">{entry.title}<br /><span class="small muted" style="font-weight:400">{entry.by}</span></span><span class="small">{clock(entry.seconds)}</span><span class="add"><Icon name={on ? "ok" : "plus"} size={20} /></span></button><Listen sound={{ of: entry.id, name: entry.title, cover: bookCover(entry.id) }} /></li>; })}</ul>}
      {tape.songs.length >= MAX_SONGS && <p class="small muted gap">{t("tape.full")}</p>}
    </div><div class="wide"><TapePanel state={state} run={run} refresh={refresh} tape={tape} /></div></div>
    {!!tape.songs.length && <button type="button" class="btn main tapebar" onClick={() => go("/add/mixtape/tape")}><span>{t("tape.show")}</span><span style="font-weight:600">{tapeText(tape.songs)}</span></button>}
  </main>;
}

function TapePanel({ run, refresh, tape }: PageProps & { tape: TapeState }) {
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await run(async () => { const item = await api<Item>("/items", "POST", { name: tape.name, songs: tape.songs.map((entry) => entry.id) }); tape.change({ name: "", songs: [] }); await refresh(); go(`/item/${item.id}`); });
    setBusy(false);
  };
  return <Panel><div class="stack"><Field label={t("add.name")} placeholder={t("tape.example")} value={tape.name} onInput={(name) => tape.change({ name })} />
    {!tape.songs.length ? <p class="muted">{t("tape.empty")}</p> : <><p class="small muted">{tapeText(tape.songs)}</p><Reel tape={tape} /></>}
    {!!tape.songs.length && !tape.name.trim() && <p class="small muted">{t("tape.needName")}</p>}
    <Button full disabled={busy || !tape.name.trim() || !tape.songs.length} onClick={save}>{busy ? t("add.putting") : t("add.put")}</Button></div></Panel>;
}
/** Drag by the grip. A tap on it brings two buttons for the same, and the arrow keys work as well. */
function Reel({ tape }: { tape: TapeState }) {
  const list = useRef<HTMLOListElement>(null), drag = useRef<{ id: string; y: number; moved: boolean } | null>(null), [held, setHeld] = useState(""), [open, setOpen] = useState("");
  const move = (id: string, to: number) => { const songs = [...now.current], from = songs.findIndex((entry) => entry.id === id); if (from < 0 || to < 0 || to >= songs.length || to === from) return; songs.splice(to, 0, ...songs.splice(from, 1)); now.current = songs; tape.change({ songs }); };
  const now = useRef(tape.songs); now.current = tape.songs;
  useEffect(() => { if (open && !tape.songs.some((entry) => entry.id === open)) setOpen(""); }, [tape.songs]);
  const over = (y: number) => [...list.current!.children].findIndex((row) => y < row.getBoundingClientRect().bottom);
  return <ol class="reel" ref={list}>{tape.songs.map((entry, i) => <li key={entry.id} class={held === entry.id ? "held" : ""}>
    <button type="button" class="round grip" aria-expanded={open === entry.id} aria-label={t("tape.move", { name: entry.title })}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: entry.id, y: event.clientY, moved: false }; }}
      onPointerMove={(event) => { const one = drag.current; if (!one || (!one.moved && Math.abs(event.clientY - one.y) < 6)) return; if (!one.moved) { one.moved = true; setHeld(one.id); setOpen(""); } const to = over(event.clientY); move(one.id, to < 0 ? now.current.length - 1 : to); }}
      onPointerUp={() => setHeld("")} onPointerCancel={() => { drag.current = null; setHeld(""); }}
      onClick={() => { const moved = drag.current?.moved; drag.current = null; if (!moved) setOpen(open === entry.id ? "" : entry.id); }}
      onKeyDown={(event) => { const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0; if (step) { event.preventDefault(); move(entry.id, i + step); } }}><Icon name="grip" /></button>
    <span class="grow"><b>{entry.title}</b><br /><span class="small muted">{[entry.by, clock(entry.seconds)].filter(Boolean).join(", ")}</span></span>
    <button type="button" class="round" aria-label={t("tape.drop", { name: entry.title })} onClick={() => tape.toggle(entry)}><Icon name="close" size={20} /></button>
    {open === entry.id && <span class="steps2"><Button kind="line" icon="up" disabled={!i} onClick={() => move(entry.id, i - 1)}>{t("tape.up")}</Button><Button kind="line" icon="down" disabled={i === tape.songs.length - 1} onClick={() => move(entry.id, i + 1)}>{t("tape.down")}</Button></span>}</li>)}</ol>;
}
