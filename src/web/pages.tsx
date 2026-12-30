import { useEffect, useMemo, useState } from "preact/hooks";
import { isMusic, isOwn, KINDS_ON_SHELF, kindOf } from "../server/sources.ts";
import { needed, plans, profileOf, suggest, type Plan, type Profile, type Rhythm, type Trouble } from "../server/rhythm.ts";
import { storedName, type StoredFile } from "../server/stories.ts";
import type { Item } from "../server/store.ts";
import { api, ApiError, type Chip, type Placed, type ShelfItem, type State } from "./api.ts";
import { clock, minutes, moment, t, day, weekdayName, duration, monthOf } from "./i18n.ts";
import { BookPicker } from "./books.tsx";
import { LiveItem } from "./live.tsx";
import { NotifySettings } from "./notify.tsx";
import { isForeign, sheetsAsPdf, shrinksPages } from "./paper.ts";
import { From, SourceSettings, Tabs, useSettled } from "./sources.tsx";
import { Listen } from "./player.tsx";
import { Alert, Back, Button, bookCover, chipPicture, Cover, Dialog, Field, go, Icon, itemCover, itemName, labelsOf, Panel, Pill, Reload, Say, Search, Select, Stepper, Switch } from "./ui.tsx";

export interface PageProps { state: State; refresh: () => Promise<void>; run: (work: () => Promise<unknown>) => Promise<boolean> }

export const useLoad = <T,>(load: () => Promise<T>, deps: unknown[], fail: PageProps["run"]): T | null => {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => { let live = true; void fail(async () => { const result = await load(); if (live) setData(() => result); }); return () => { live = false; }; }, deps);
  return data;
};
export const startMapping = (run: PageProps["run"], items: { id: string }[]) => run(async () => { await api("/mapping", "POST", { items: items.map((item) => item.id) }); go("/map"); });
const working = (item: Item) => item.state === "queued" || item.state === "preparing";

const fileName = (file: StoredFile) => storedName(file) || t("file.unknown", { time: minutes(file.seconds) });
const FileCover = ({ file }: { file: StoredFile }) => <Cover src={chipPicture(file.picture)} name={storedName(file) || "?"} />;
/** Files that were in TeddyCloud before or come from bought figures, on shelves of their own. */
function shelvesOf(files: StoredFile[]): { id: string; name: string; files: StoredFile[] }[] {
  const own = files.filter((file) => file.kind === "own"), names = [...new Set(own.map((file) => file.series))].sort((a, b) => a.localeCompare(b));
  const sorted = (list: StoredFile[]) => list.sort((a, b) => Number(!storedName(a)) - Number(!storedName(b)) || storedName(a).localeCompare(storedName(b), undefined, { numeric: true }));
  return [...names.map((name) => ({ id: `own:${name}`, name: name || t("file.other"), files: sorted(own.filter((file) => file.series === name)) })),
    { id: "bought", name: t("file.bought"), files: sorted(files.filter((file) => file.kind === "bought")) }, { id: "files", name: t("file.files"), files: sorted(files.filter((file) => file.kind === "file")) }].filter((shelf) => shelf.files.length);
}
export function Shelf({ state, run }: PageProps) {
  const files = useLoad<StoredFile[]>(() => api("/library"), [state.box, state.items.length], run);
  const [query, setQuery] = useState(""), [filter, setFilter] = useState<"all" | "new" | "free">("all"), [open, setOpen] = useState<string[]>([]);
  const { items, series } = state;
  if (!files && !items.length) return <main />;
  if (!items.length && !series.length && !files?.length) return <main><Say title={t("shelf.empty")} text={t("shelf.emptyText")}><Button icon="plus" onClick={() => go("/add")}>{t("shelf.emptyButton")}</Button></Say></main>;
  const waiting = items.filter((item) => item.state === "ready" && !item.onChip && (!item.live || state.liveChips)).reverse(), busy = items.filter(working).length;
  // A short outage repairs itself, so only what lasts is brought up here.
  const stuck = items.find((item) => { const entry = series.find((one) => one.id === item.seriesId); return troubled(item, entry) && !working(item) && (!!item.behind || item.state === "failed" || Date.now() - entry!.trouble!.since > 3 * 3_600_000); });
  const fresh = waiting.find((item) => !item.seen && item.seriesId);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((item) => (filter === "all" || (filter === "new" ? !item.seen && !item.onChip : !item.onChip)) && words.every((word) => `${itemName(item)} ${item.parts.flatMap((part) => [part.title, ...part.stories.map((story) => story.title)]).join(" ")}`.toLowerCase().includes(word)));
  const shelves = [...series.map((entry) => ({ id: entry.id, name: entry.name, auto: entry.auto, whole: true, items: shown.filter((item) => item.seriesId === entry.id) })), ...single(shown, series).map((shelf) => ({ ...shelf, auto: false, whole: false }))]
    .filter((shelf) => shelf.items.length || (shelf.whole && filter === "all" && !words.length));
  const stored = shelvesOf((files ?? []).filter((file) => (filter === "all" || (filter === "free" && !file.chips)) && words.every((word) => [storedName(file), ...file.tracks].join(" ").toLowerCase().includes(word))));
  return <main>
    {stuck && <div style="margin-bottom:22px"><Alert><b>{t("trouble.shelf", { name: itemName(stuck) })}</b><br />{t("trouble.shelfText")}<div style="margin-top:10px"><Button kind="line" onClick={() => go(`/item/${stuck.id}`)}>{t("trouble.look")}</Button></div></Alert></div>}
    <Say title={fresh ? t("shelf.new", { name: series.find((entry) => entry.id === fresh.seriesId)?.name ?? fresh.title }) : t("shelf.hello")} text={busy ? t("shelf.preparing", { n: busy }) : waiting.length ? t("shelf.waiting", { n: waiting.length }) : t("shelf.allDone")}>
      {waiting.length > 0 && <Button onClick={() => startMapping(run, waiting)}>{t("shelf.mapAll", { n: waiting.length })}</Button>}
      {(items.some((item) => item.state === "ready") || !!files?.length) && <Button kind="line" icon="print" onClick={() => go(labelsOf(waiting.map((item) => item.id)))}>{t("shelf.labels")}</Button>}
    </Say>
    <div class="shelfbar stack" style="margin-bottom:28px">
      <Search label={t("shelf.search")} value={query} onInput={setQuery} />
      <div class="wrap" role="group" aria-label={t("shelf.filter")}>{(["all", "new", "free"] as const).map((key) => <Pill key={key} on={filter === key} onClick={() => setFilter(key)}>{t(`filter.${key}`)}</Pill>)}</div>
      <span style="justify-self:end"><Button icon="plus" kind={waiting.length ? "line" : "main"} onClick={() => go("/add")}>{t("shelf.add")}</Button></span>
    </div>
    {!shelves.length && !stored.length && <p class="muted">{t("shelf.none")}</p>}
    {shelves.map((shelf) => {
      const all = open.includes(shelf.id), list = all ? shelf.items : shelf.items.slice(0, 6);
      return <section class="shelf" key={shelf.id}>
        <div class="shelfhead"><div class="grow"><h2>{shelf.name}</h2><p class="small muted">{t("shelf.count", { n: shelf.items.length, chips: shelf.items.filter((item) => item.onChip).length })}{shelf.auto && ` · ${t("shelf.auto")}`}</p></div>
          {shelf.items.length > 6 && <Button kind="line" onClick={() => setOpen(all ? open.filter((id) => id !== shelf.id) : [...open, shelf.id])}>{all ? t("shelf.showLess") : t("shelf.showAll", { n: shelf.items.length })}</Button>}</div>
        <div class="board">{list.map((item) => <Book key={item.id} item={item} short={shelf.whole} stuck={troubled(item, series.find((entry) => entry.id === shelf.id))} />)}</div>
      </section>;
    })}
    {stored.map((shelf) => { const all = open.includes(shelf.id); return <section class="shelf" key={shelf.id}>
      <div class="shelfhead"><div class="grow"><h2>{shelf.name}</h2><p class="small muted">{t("shelf.count", { n: shelf.files.length, chips: shelf.files.filter((file) => file.chips).length })}</p></div>
        {shelf.files.length > 6 && <Button kind="line" onClick={() => setOpen(all ? open.filter((id) => id !== shelf.id) : [...open, shelf.id])}>{all ? t("shelf.showLess") : t("shelf.showAll", { n: shelf.files.length })}</Button>}</div>
      <div class="board">{(all ? shelf.files : shelf.files.slice(0, 6)).map((file) => <a class="book" key={file.path} href={`#/file/${encodeURIComponent(file.path)}`}><span class="label"><span>{shelf.id.startsWith("own:") && file.series && file.episode ? file.episode : fileName(file)}</span></span><span class="pic"><FileCover file={file} />{file.chips > 0 && <span class="done"><Icon name="ok" size={18} /><span class="sr">{t("onChip")}</span></span>}</span></a>)}</div>
    </section>; })}
  </main>;
}
export function FilePage({ path, state, run }: PageProps & { path: string }) {
  const file = useLoad<StoredFile[]>(() => api("/library"), [state.box], run)?.find((entry) => entry.path === path);
  if (!file) return <main />;
  return <main>
    <Say title={fileName(file)} text={t(`file.${file.kind}Text`)}><Button kind="line" icon="back" onClick={() => go("/")}>{t("map.toShelf")}</Button></Say>
    <div class="cols"><section class="panel"><div class="row" style="align-items:flex-start;margin-bottom:18px"><span style="width:112px;flex:none"><FileCover file={file} /></span><div class="grow"><h2 style="overflow-wrap:anywhere">{fileName(file)}</h2><p class="muted" style="margin-top:4px">{minutes(file.seconds)}</p><p class={`status ${file.chips ? "ok" : ""}`}>{t("file.chips", { n: file.chips })}</p></div></div>
      <div style="margin-bottom:22px"><Listen big sound={{ of: `file:${file.path}`, name: fileName(file), cover: chipPicture(file.picture) }} /></div>
      {file.tracks.length > 0 && <><h3 style="margin-bottom:8px">{t("chip.tracks")}</h3><ul class="list">{file.tracks.map((track, i) => <li key={i} style="padding:6px 0">{track}</li>)}</ul></>}
      {file.kind !== "bought" && <div class="gap"><Button full onClick={() => startMapping(run, [{ id: `file:${file.path}` }])}>{t("item.map")}</Button></div>}
      <div class="gap"><Button full kind="line" icon="print" onClick={() => go(labelsOf([`file:${file.path}`]))}>{t("item.label")}</Button></div></section></div>
  </main>;
}
function Book({ item, short, stuck }: { item: ShelfItem; short: boolean; stuck: boolean }) {
  const badge = item.state === "failed" || (stuck && !working(item)) ? "failed" : working(item) ? "working" : item.state === "waiting" ? "waiting" : item.live ? "live" : !item.seen && !item.onChip ? "new" : null;
  return <a class="book" href={`#/item/${item.id}`}><span class="label"><span>{short && item.rolling && !item.frozen ? t("newest") : short && item.episode ? t("episode", { e: item.episode }) : itemName(item)}</span></span><span class="pic"><Cover src={itemCover(item)} name={item.title} />{badge && <span class="mini">{t(`badge.${badge}`)}</span>}
    {item.onChip && <span class="done"><Icon name="ok" size={18} /><span class="sr">{t("onChip")}</span></span>}</span></a>;
}

/** Everything without a series, on one shelf for each kind. */
const single = <T extends ShelfItem>(items: T[], series: { id: string }[]) => KINDS_ON_SHELF.map((kind) => ({ id: kind, name: t(kind === "books" ? "add.books" : `src.${kind}`), items: items.filter((item) => kindOf(item) === kind && !series.some((entry) => entry.id === item.seriesId)) }));

interface Library { id: string; name: string; count: number; on: boolean }
/** Which Audiobookshelf libraries may be seen at all. The same list is used while browsing and in the settings. */
function LibraryPicker({ run, onSaved }: { run: PageProps["run"]; onSaved: () => unknown }) {
  const loaded = useLoad<Library[]>(() => api("/libraries"), [], run), [changed, setChanged] = useState<string[] | null>(null), [busy, setBusy] = useState(false);
  const on = changed ?? loaded?.filter((library) => library.on).map((library) => library.id) ?? [];
  const save = async () => { setBusy(true); if (await run(() => api("/libraries", "PUT", { ids: on }))) await onSaved(); setBusy(false); };
  return <div class="stack"><ul class="list">{loaded?.map((library) => { const ticked = on.includes(library.id); return <li key={library.id}><button type="button" role="checkbox" aria-checked={ticked} class="tick" onClick={() => setChanged(ticked ? on.filter((id) => id !== library.id) : [...on, library.id])}><span class="check"><Icon name="ok" size={20} /></span><span class="grow name" style="text-decoration:none">{library.name}</span><span class="small">{t("lib.count", { n: library.count })}</span></button></li>; })}</ul>
    <p class="small muted">{t("lib.hint")}</p><Button full disabled={busy || !on.length} onClick={save}>{t("set.save")}</Button></div>;
}

interface Found { choose: boolean; libraries: string[]; more: boolean; total: number; groups: { rule: { kind: string; value: string }; name: string; count: number; cover: string }[]; books: { id: string; title: string; by: string; seconds: number }[] }
export function Add({ state, run, refresh }: PageProps) {
  const [query, setQuery] = useState(""), settled = useSettled(query), [picked, setPicked] = useState<{ rule: any; name: string } | null>(null), [choosing, setChoosing] = useState(false);
  const ready = !!state.settings.audiobookshelfUrl && state.settings.hasAudiobookshelfToken;
  const found = useLoad<Found | null>(async () => (ready ? api(`/books?q=${encodeURIComponent(settled)}`) : null), [settled, ready, state.settings.audiobookshelfLibraries?.join()], run);
  if (!ready) return <main><Say title={t("add.setup")} text={t("add.setupText")}><Button onClick={() => go("/settings")}>{t("add.setupButton")}</Button></Say></main>;
  if (found?.choose) return <main><Say title={t("lib.title")} text={t("lib.text")} /><Tabs state={state} on="books" /><div style="max-width:560px"><Panel><LibraryPicker run={run} onSaved={refresh} /></Panel></div></main>;
  if (picked) return <BookPicker {...picked} run={run} refresh={refresh} onBack={() => setPicked(null)} />;
  const add = (id: string) => run(async () => { const item = await api<Item>("/items", "POST", { bookId: id }); await refresh(); go(`/item/${item.id}`); });
  return <main>
    <Say title={t("add.title")} text={t("add.text")} /><Tabs state={state} on="books" />
    <div style="max-width:560px;margin-bottom:22px"><Search label={t("add.search")} value={query} onInput={setQuery} />
      <div class="row source"><From name={["Audiobookshelf", found?.libraries.join(", ")].filter(Boolean).join(": ")} />{found?.more && <Button kind="line" onClick={() => setChoosing(true)}>{t("lib.change")}</Button>}</div></div>
    {choosing && <Dialog title={t("lib.name")} onClose={() => setChoosing(false)}><LibraryPicker run={run} onSaved={async () => { await refresh(); setChoosing(false); }} /></Dialog>}
    {settled && found && found.total > 1 && <button type="button" class="panel row full" style="margin-bottom:28px" onClick={() => setPicked({ rule: { kind: "search", value: settled }, name: settled })}><span class="grow"><b class="display" style="font-size:20px">{t("add.useSearch", { n: found.total, q: settled })}</b><br /><span class="small muted">{t("add.useSearchHint")}</span></span><Icon name="next" /></button>}
    {!!found?.groups.length && <><h2 style="margin-bottom:14px">{t("add.groups")}</h2><div class="tiles" style="margin-bottom:34px">{found.groups.map((group) => <button type="button" class="tile" key={group.rule.kind + group.name} onClick={() => setPicked({ rule: group.rule, name: group.name })}><Cover src={bookCover(group.cover)} name={group.name} /><b>{group.name}</b><span class="small muted">{t("books.count", { n: group.count })}</span></button>)}</div></>}
    {found && <><h2 style="margin-bottom:14px">{settled ? t("add.books") : t("add.newest")}</h2>{!found.books.length && <p class="muted">{t("shelf.none")}</p>}<div class="tiles">{found.books.map((book) => <div class="tilebox" key={book.id}><button type="button" class="tile" onClick={() => add(book.id)}><Cover src={bookCover(book.id)} name={book.title} /><b>{book.title}</b><span class="small muted">{[book.by, minutes(book.seconds)].filter(Boolean).join(", ")}</span></button><Listen sound={{ of: book.id, name: book.title, cover: bookCover(book.id) }} /></div>)}</div></>}
  </main>;
}

export const Order = ({ label, latest, onChange }: { label: string; latest: boolean; onChange: (latest: boolean) => void }) =>
  <div role="group" aria-label={label}><p class="small muted" style="margin-bottom:8px">{label}</p><div class="wrap">{[false, true].map((key) => <Pill key={String(key)} on={latest === key} onClick={() => onChange(key)}>{t(key ? "order.latest" : "order.oldest")}</Pill>)}</div></div>;
type Renewal = { auto: boolean; every: Rhythm; weekday: number; perChip: number };
const appears = (profile: Profile) => (profile.over ? t("plan.over", { month: monthOf(profile.last) }) : profile.perWeek > 0 ? t("plan.week", { n: profile.perWeek }) : t("plan.rare", { n: Math.max(1, Math.round(profile.gapDays / 7)) }));
/** How many episodes and how often belong together: only both decide whether something gets lost. So they are chosen in one place, with one tap or one by one. */
const Rolling = ({ value, profile, latestFirst, onChange, onOrder }: { value: Renewal; profile?: Profile | null; latestFirst: boolean; onChange: (value: Renewal) => void; onOrder: (latestFirst: boolean) => void }) => {
  const now = value.auto ? value.every : "hand", list = profile ? plans(profile) : [], need = profile ? needed(profile, value.every) : 0, lost = value.auto ? need - value.perChip : 0;
  const why = (plan: Plan, first: boolean) => (profile!.over || !profile!.perWeek ? "plan.whyRare" : plan.every === "week" ? (first ? "plan.whyWeek" : "plan.whyLong") : first ? "plan.whyDay" : "plan.whyDaily");
  return <div class="stack" style="gap:18px">
    {profile && <div><p style="margin-bottom:12px"><b>{appears(profile)}</b> {t("plan.length", { time: duration(profile.seconds) })}</p>
      <div class="stack" style="gap:10px" role="group" aria-label={t("plan.title")}>{list.map((plan, i) => { const on = value.auto && value.every === plan.every && value.perChip === plan.perChip; return <button type="button" class="plan" key={plan.every} aria-pressed={on} onClick={() => !on && onChange({ auto: true, ...plan })}>
        <span class="check"><Icon name="ok" size={20} /></span><span class="grow">{i === 0 && <span class="small mine">{t("plan.title")}</span>}<b>{t(`renew.${plan.every}`)}, {t("plan.episodes", { n: plan.perChip })}</b><span class="small">{t("plan.total", { time: duration(plan.perChip * profile.seconds) })}</span><span class="small muted" style="margin-top:4px">{t(why(plan, i === 0))}</span></span></button>; })}</div></div>}
    <div class="stack" style="gap:16px">{profile && <h3>{t("plan.own")}</h3>}
      <div><Stepper label={t("add.perChip")} value={value.perChip} onChange={(perChip) => onChange({ ...value, perChip })} />{profile && <p class="small muted" style="margin-top:6px">{t("plan.total", { time: duration(value.perChip * profile.seconds) })}</p>}</div>
      <div role="group" aria-label={t("renew.title")}><b style="font-weight:600;display:block;margin-bottom:8px">{t("renew.title")}</b>
        <div class="wrap">{(["new", "day", "week", "hand"] as const).map((key) => <Pill key={key} on={now === key} onClick={() => onChange(key === "hand" ? { ...value, auto: false } : { ...value, auto: true, every: key })}>{t(`renew.${key}`)}</Pill>)}</div>
        {now === "week" && <div class="wrap" style="margin-top:10px"><Select label={t("renew.weekday")} value={String(value.weekday)} options={[1, 2, 3, 4, 5, 6, 0].map((n) => [String(n), weekdayName(n)])} onChange={(n) => onChange({ ...value, weekday: Number(n) })} /></div>}
        <p class="small muted" style="margin-top:10px">{t(`renew.${now}Hint`, { day: weekdayName(value.weekday) })}</p></div>
      {lost > 0 && <p class="status warn" role="status" style="align-items:flex-start"><Icon name="warn" size={20} /><span>{t(value.every === "week" ? "plan.lostWeek" : "plan.lostDay", { n: lost, all: need, room: value.perChip })}</span></p>}
      {value.perChip > 1 && <Order label={t("order.chip")} latest={latestFirst} onChange={onOrder} />}</div></div>;
};
/** For programmes of the ARD Audiothek. Audiobooks have a page of their own. */
export function SeriesPicker({ rule, name: suggested, about, total = 0, run, refresh, onBack }: { rule: any; name: string; about?: string; /** How many there are, also those not offered. */ total?: number; run: PageProps["run"]; refresh: PageProps["refresh"]; onBack: () => void }) {
  const [name, setName] = useState(suggested), [take, setTake] = useState<"newest" | "new" | "pick">("newest"), [chosen, setChosen] = useState<string[]>([]), [perChip, setPerChip] = useState(1), [auto, setAuto] = useState(true), [busy, setBusy] = useState(false), [rhythm, setRhythm] = useState<Omit<Renewal, "perChip">>({ auto: true, every: "day", weekday: 1 });
  const episodes = useLoad<{ id: string; title: string; seconds: number; at: number }[]>(() => api("/series/preview", "POST", { rule }), [], run);
  // The server sends the latest episode first.
  const [latestTop, setLatestTop] = useState(true), [latestFirst, setLatestFirst] = useState(false), shown = latestTop ? episodes : episodes && [...episodes].reverse();
  useEffect(() => scrollTo(0, 0), []);
  const profile = useMemo(() => (episodes ? profileOf(episodes) : null), [episodes]), renew = (value: Renewal) => { const { perChip: n, ...rest } = value; setRhythm(rest); setPerChip(n); };
  // It starts with what fits this programme.
  useEffect(() => { if (profile) renew({ auto: true, ...suggest(profile) }); }, [profile]);
  const choose = (key: typeof take) => { setTake(key); if (profile) setPerChip(key === "newest" ? suggest(profile).perChip : 1); };
  const save = async () => { setBusy(true); const done = await run(async () => { await api("/series", "POST", { name, rule, perChip, auto, latestFirst, ...(take === "newest" ? rhythm : {}), take: take === "pick" ? chosen : take }); await refresh(); }); setBusy(false); if (done) go("/"); };
  return <main><Back to={onBack}>{t("src.ard")}</Back>
    <Say title={suggested} text={episodes ? t(total > episodes.length ? "ard.latest" : "add.count", { n: episodes.length }) : ""} />
    {about && <p class="muted" style="max-width:70ch;margin-bottom:22px">{about}</p>}
    <div class="cols"><Panel title={t("add.which")}>
      <div class="wrap" role="group" aria-label={t("add.which")}>{(["newest", "new", "pick"] as const).map((key) => <Pill key={key} on={take === key} onClick={() => choose(key)}>{t(key === "new" ? "add.onlyNew" : key === "newest" ? "add.latest" : "add.pick")}</Pill>)}</div>
      {take === "newest" ? <><p class="gap">{t("add.newestHint")}</p>{episodes?.[0] && <div class="heard gap"><p class="muted grow">{t("add.newestNow", { name: episodes[0].title })}</p><Listen sound={{ of: episodes[0].id, name: episodes[0].title, cover: bookCover(episodes[0].id) }} /></div>}</> : take === "new" ? <p class="muted gap">{t("add.onlyNewHint")}</p> : <><div class="gap"><Order label={t("order.list")} latest={latestTop} onChange={setLatestTop} /></div><ul class="list gap" style="max-height:60vh;overflow:auto">{shown?.map((book) => { const on = chosen.includes(book.id); return <li key={book.id} class="heard"><button type="button" role="checkbox" aria-checked={on} class="tick" onClick={() => setChosen(on ? chosen.filter((id) => id !== book.id) : [...chosen, book.id])}><span class="check"><Icon name="ok" size={20} /></span><span class="grow name" style="text-decoration:none">{book.title}</span><span class="small">{minutes(book.seconds)}</span></button><Listen sound={{ of: book.id, name: book.title, cover: bookCover(book.id) }} /></li>; })}</ul></>}
    </Panel><Panel title={t("item.series")}><div class="stack">
      <Field label={t("add.name")} value={name} onInput={setName} />
      {take === "newest" ? <Rolling value={{ ...rhythm, perChip }} profile={profile} latestFirst={latestFirst} onChange={renew} onOrder={setLatestFirst} />
        : <><Stepper label={t("add.perChip")} value={perChip} onChange={setPerChip} />{perChip > 1 && <><p class="small muted">{t("add.group", { n: perChip })}</p><Order label={t("order.chip")} latest={latestFirst} onChange={setLatestFirst} /></>}</>}
      {take !== "newest" && <Switch label={t("add.auto")} hint={t("add.autoHint")} on={auto} onChange={setAuto} />}
      <Button full disabled={busy || !name.trim() || !episodes || (take === "pick" && !chosen.length)} onClick={save}>{busy ? t("add.putting") : t("add.put")}</Button>
    </div></Panel></div>
  </main>;
}

/** Its episodes or its chips are not up to date, although they should be. */
const troubled = (item: Item, series?: { newest?: boolean; trouble?: Trouble }) => !!series?.newest && !!(series.trouble || item.behind);
const rolls = (item: Item, series?: { auto: boolean }) => !!item.rolling && !item.frozen && series?.auto !== false;
const STEPS = ["fetching", "uploading", "encoding", "checking", "registering"];
export function ItemPage({ id, state, run, refresh }: PageProps & { id: string }) {
  const item = state.items.find((entry) => entry.id === id), series = state.series.find((entry) => entry.id === item?.seriesId), [sure, setSure] = useState(false), [looking, setLooking] = useState(false), [none, setNone] = useState(false);
  useEffect(() => { if (item && !item.seen) void run(async () => { await api(`/items/${id}/seen`, "POST"); }); }, [id, item?.seen]);
  if (!item) return <main><p class="muted">{t("shelf.none")}</p></main>;
  if (item.live) return <LiveItem item={item} state={state} run={run} refresh={refresh} onMap={() => startMapping(run, [item])} key={id} />;
  const act = (work: () => Promise<unknown>) => run(async () => { await work(); await refresh(); });
  const trouble = troubled(item, series) && !working(item), known = (code: string) => (t(`err.${code}`) === `err.${code}` ? t("err.unknown") : t(`err.${code}`));
  const stories = item.parts.flatMap((part) => part.stories), on = stories.filter((story) => story.on), busy = working(item);
  const music = isMusic(item.parts[0]!.bookId), audiobooks = !!series && series.rule.kind !== "programme", /* Only an audiobook holds stories. */ plain = isOwn(item.parts[0]!.bookId) || series?.rule.kind === "programme", short = item.parts.every((part) => part.stories.length === 1);
  return <main>
    <Say title={itemName(item)} text={t(rolls(item, series) ? "add.newestHint" : music ? "item.songs" : "item.stories")} />
    <div class="cols"><section class="panel">
      <div class="row" style="align-items:flex-start;margin-bottom:18px"><span style="width:112px;flex:none"><Cover src={itemCover(item)} name={item.title} /></span><div class="grow"><h2 style="overflow-wrap:anywhere">{item.parts.length > 3 ? itemName(item) : item.parts.map((part) => part.title).join(" + ")}</h2><p class="muted" style="margin-top:4px">{!music && plain && stories.length === 1 ? minutes(item.seconds) : t(music ? "item.songCount" : plain ? "item.partCount" : "item.count", { n: stories.length, on: on.length, all: stories.length, time: minutes(item.seconds) })}</p>
        <p class={`status ${item.state === "ready" ? "ok" : item.state === "failed" ? "warn" : ""}`} role="status">{item.state === "ready" && <Icon name="ok" size={20} />}{item.state === "failed" && <Icon name="warn" size={20} />}{item.state === "preparing" ? t(`step.${item.step}`) : t(`item.${item.state}`)}</p></div></div>
      {busy && <div style="margin-bottom:18px"><div class="bar" role="progressbar" aria-label={t("badge.working")} aria-valuemin={0} aria-valuemax={5} aria-valuenow={STEPS.indexOf(item.step) + 1}><i style={`width:${(STEPS.indexOf(item.step) + 1) * 18 + 4}%`} /></div><p class="small muted" style="margin:8px 0 14px">{t("step.leave")}{item.rolling && item.source && ` ${t("step.stays")}`}</p><Button kind="line" full onClick={() => act(() => api(`/items/${id}/cancel`, "POST"))}>{t("step.cancel")}</Button></div>}
      {trouble && <div style="margin-bottom:18px"><Alert><b>{t("trouble.title")}</b><br />{series!.trouble ? known(series!.trouble.code) : t("trouble.behind", { n: item.behind! })} {item.source && t("trouble.stays")}{series!.trouble && <><br /><span class="small">{t("trouble.since", { time: moment(series!.trouble.since) })}{series!.auto && ` ${t("trouble.next", { time: moment(Math.max(Date.now(), series!.trouble.next)) })}`}</span></>}</Alert></div>}
      {item.state === "failed" && !trouble && <div style="margin-bottom:18px"><Alert>{known(item.error)}</Alert></div>}
      {item.parts.map((part, p) => <div key={p}>{item.parts.length > 1 && !short && <h3 style="margin:14px 0 6px">{part.title}</h3>}<ul class="list">{part.stories.map((story, s) => <li key={s}><button type="button" role="checkbox" aria-checked={story.on} disabled={busy} class="tick" onClick={() => act(() => api(`/items/${id}/story`, "POST", { part: p, story: s, on: !story.on }))}><span class="check"><Icon name="ok" size={20} /></span><span class="grow name">{story.title}{item.rolling && part.at && s === 0 && <span class="small muted" style="display:block">{t("renew.from", { day: day(part.at) })}</span>}</span><span class="small">{clock(story.seconds)}</span></button></li>)}</ul></div>)}
      {item.state === "ready" && !rolls(item, series) && <p class="small muted gap">{t("item.changed")}</p>}
      <div class="stack gap">
        {item.state === "ready" ? <><Button full onClick={() => startMapping(run, [item])}>{t("item.map")}</Button><Listen big sound={soundOf(item.source, itemName(item), itemCover(item))} /><Button full kind="line" icon="print" onClick={() => go(`/labels/${id}`)}>{t("item.label")}</Button></>
          : !busy && <Button full onClick={() => act(() => api(`/items/${id}/prepare`, "POST"))}>{t(item.state === "failed" ? "retry" : item.state === "waiting" ? "item.anyway" : "item.prepare")}</Button>}
        {isOwn(item.parts[0]!.bookId) && <Button full kind="line" onClick={() => go(`/own/${item.parts[0]!.bookId.slice(4)}`)}>{t("own.edit")}</Button>}
      </div>
    </section>
    <div class="stack" style="gap:20px">{series?.newest && <Panel title={t("renew.panel")}><div class="stack" style="gap:18px">
      <Rolling latestFirst={!!series.latestFirst} onOrder={(latestFirst) => act(() => api(`/series/${series.id}`, "PATCH", { latestFirst }))} value={{ auto: series.auto, every: series.every ?? "new", weekday: series.weekday ?? 1, perChip: series.perChip }} profile={series.profile} onChange={({ perChip, ...value }) => act(() => api(`/series/${series.id}`, "PATCH", perChip === series.perChip ? value : { ...value, perChip }))} />
      <p class="small muted">{t(busy ? "item.newestBusy" : "item.newestHint")}</p>
      <ul class="list small">{item.renewedAt && <li>{t("renew.since", { time: moment(item.renewedAt) })}</li>}{series.checkedAt && <li>{t("renew.checked", { time: moment(series.checkedAt) })}</li>}{series.next && <li>{t("renew.next", { time: moment(series.next) })}</li>}</ul>
      <Button full kind="line" disabled={busy || looking} onClick={async () => { setLooking(true); setNone(false); await act(async () => setNone(!(await api<{ changed: boolean }>(`/series/${series.id}/refresh`, "POST")).changed)); setLooking(false); }}>{t(looking ? "renew.looking" : series.trouble ? "retry" : "renew.now")}</Button>
      {none && <p class="small muted" role="status">{t("renew.none")}</p>}</div></Panel>}
      {item.onChip && <Panel title={t(rolls(item, series) ? "reload.newest" : "reload.title")}><p class="muted" style="margin-bottom:12px">{t(rolls(item, series) ? "reload.newestText" : "reload.why")}</p><Reload /></Panel>}
      {series && !series.newest && <Panel title={t("item.series")}>
      <Stepper label={t(audiobooks ? "books.perChip" : "add.perChip")} value={series.perChip} onChange={(perChip) => act(() => api(`/series/${series.id}`, "PATCH", { perChip }))} /><p class="small muted" style="margin:10px 0 16px">{t(audiobooks ? "books.perChipHint" : "item.perChipHint")}</p>
      {series.perChip > 1 && <div style="margin-bottom:18px"><Order label={t("order.chip")} latest={!!series.latestFirst} onChange={(latestFirst) => act(() => api(`/series/${series.id}`, "PATCH", { latestFirst }))} /></div>}
      <Switch label={t(audiobooks ? "books.auto" : "add.auto")} hint={t(audiobooks ? "books.autoHint" : "add.autoHint")} on={series.auto} onChange={(auto) => act(() => api(`/series/${series.id}`, "PATCH", { auto }))} /></Panel>}
      {!busy && <Panel>{sure ? <div class="stack"><p>{t("item.removeSure")}</p><Button kind="red" full onClick={async () => { if (await run(() => api(`/items/${id}`, "DELETE"))) { go("/"); await refresh(); } }}>{t("item.remove")}</Button><Button kind="line" full onClick={() => setSure(false)}>{t("cancel")}</Button></div> : <Button kind="line" full onClick={() => setSure(true)}>{t("item.remove")}</Button>}</Panel>}
    </div></div>
  </main>;
}

const soundOf = (source: string, name: string, cover: string | null) => ({ of: `file:${source.slice("lib://".length)}`, name, cover });
const chipName = (chip: Chip) => [chip.series, chip.episode].filter(Boolean).join(" ") || chip.model || t("map.unknown");
const Disc = ({ chip, size }: { chip: Chip; size?: number }) => {
  const style = size ? `width:${size}px;height:${size}px` : "";
  if (!chip.source && !chip.model && !chip.bought) return <span class="disc empty" style={style}><Icon name="plus" size={36} /></span>;
  return <span class={`disc${chip.mismatch ? " bad" : ""}`} style={style}><Cover src={chipPicture(chip.picture)} name={chip.series || chip.model ? chipName(chip) : "?"} />{chip.mismatch && <span class="badge"><Icon name="warn" size={22} /></span>}</span>;
};
/** Asks first, because the chip may lie anywhere in the house. */
function ClearChip({ chip, run, onCleared }: { chip: Chip; run: PageProps["run"]; onCleared: (undo: number | null) => void }) {
  // The question stays with the chip it was asked for, whatever is placed meanwhile.
  const [sure, setSure] = useState<Chip | null>(null), [busy, setBusy] = useState(false);
  const clear = async () => { setBusy(true); await run(async () => onCleared((await api<{ undo: number | null }>(`/chips/${sure!.ruid}/clear`, "POST", { source: sure!.source, model: sure!.model })).undo)); setBusy(false); setSure(null); };
  return <><Button kind="line" onClick={() => setSure(chip)}>{t("clear.button")}</Button>
    {sure && <Dialog title={t("clear.title")} onClose={() => setSure(null)}><div class="row" style="gap:18px;padding:6px;margin-bottom:16px"><Disc chip={sure} size={76} /><b class="display grow" style="font-size:20px">{chipName(sure)}</b></div><p class="muted" style="margin-bottom:18px">{t("clear.text")}</p>
      <div class="stack"><Button kind="red" full disabled={busy} onClick={clear}>{t("clear.do")}</Button><Button kind="line" full onClick={() => setSure(null)}>{t("cancel")}</Button></div></Dialog>}</>;
}
/** The way from the chip to a story: pick one, and the stage opens with this very chip. */
function FillChip({ ruid, state, run, main }: { ruid: string; state: State; run: PageProps["run"]; main: boolean }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [query, setQuery] = useState(""), coming = state.items.some(working), files = useLoad<StoredFile[]>(() => (open ? api("/library") : Promise.resolve([])), [open], run) ?? [];
  const every = [...state.items.filter((item) => item.state === "ready" && (!item.live || state.liveChips)).map((item) => ({ id: item.id, name: itemName(item), seconds: item.seconds, cover: itemCover(item) as string | null })),
    ...shelvesOf(files.filter((file) => file.kind !== "bought")).flatMap((shelf) => shelf.files).map((file) => ({ id: `file:${file.path}`, name: fileName(file), seconds: file.seconds, cover: chipPicture(file.picture) }))];
  const words = query.toLowerCase().split(/\s+/).filter(Boolean), ready = every.filter((entry) => words.every((word) => entry.name.toLowerCase().includes(word)));
  const fill = async (item: { id: string }) => { setBusy(true); await run(async () => {
    await api("/mapping", "POST", { items: [item.id], ruid });
    go("/map");
  }); setBusy(false); };
  return <><Button kind={main ? "main" : "line"} icon="plus" onClick={() => setOpen(true)}>{t("fill.button")}</Button>
    {open && <Dialog title={t("fill.title")} onClose={() => setOpen(false)}>{every.length ? <div class="stack">{every.length > 6 && <div class="field"><Search label={t("shelf.search")} value={query} onInput={setQuery} /></div>}{!ready.length && <p class="muted">{t("shelf.none")}</p>}{ready.map((item) => <button type="button" class="boxrow" key={item.id} disabled={busy} onClick={() => fill(item)}><span style="width:60px;flex:none"><Cover src={item.cover} name={item.name} /></span><span class="grow"><b class="display">{item.name}</b><br /><span class="small">{minutes(item.seconds)}</span></span></button>)}</div>
      : <><p class="muted" style="margin-bottom:18px">{t(coming ? "fill.coming" : "fill.none")}</p><Button full onClick={() => go(coming || state.items.length ? "/" : "/add")}>{t(coming || state.items.length ? "map.toShelf" : "fill.add")}</Button></>}</Dialog>}</>;
}
/** Which chip was placed last. TeddyCloud does not say when it is taken off, so the time stands next to it. */
function PlacedChip({ state, run, onChange }: PageProps & { onChange: () => void }) {
  const [placed, setPlaced] = useState<Placed | null>(null), [undo, setUndo] = useState<{ ruid: string; id: number } | null>(null), [version, setVersion] = useState(0), box = state.boxes.find((entry) => entry.id === state.box);
  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>;
    const look = async () => { if (!document.hidden) try { const next = await api<Placed | null>("/placed"); if (live) setPlaced(next); } catch { /* the header shows the connection */ } if (live) timer = setTimeout(look, 2500); };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [state.box, version]);
  if (!box || !placed) return null;
  if (!placed.ruid) return <section class="panel placed"><p class="muted">{t("placed.none", { box: box.name })}</p></section>;
  const { chip, kind, ruid, at } = placed, changed = () => { setVersion(version + 1); onChange(); }, back = undo && undo.ruid === ruid && kind === "empty" ? undo.id : null;
  const shown: Chip = chip ?? { ruid, source: "", model: "", live: false, exists: false, series: "", episode: "", picture: "", tracks: [], itemId: null, own: false, bought: kind === "original", claimed: false, mismatch: null };
  const name = kind === "empty" ? t("placed.empty") : kind === "original" && !shown.series && !shown.model ? t("placed.figure") : chipName(shown);
  return <section class="panel placed" aria-live="polite"><p class="small muted">{at ? t("placed.at", { box: box.name, time: moment(at) }) : t("placed.on", { box: box.name })}</p>
    <div class="row"><Disc chip={kind === "original" ? { ...shown, bought: true } : shown} size={84} /><div class="grow"><h2>{name}</h2><p class={`small ${shown.mismatch ? "warn" : "muted"}`}>{shown.mismatch ? t("chips.mismatch") : t(`placed.${kind}Text`)}</p></div></div>
    {(kind === "used" || kind === "empty") && <div class="wrap">{kind === "used" ? <><FillChip key={ruid} ruid={ruid} state={state} run={run} main={false} />{chip && <ClearChip key={ruid} chip={chip} run={run} onCleared={(id) => { setUndo(id ? { ruid, id } : null); changed(); }} />}<Button kind="line" onClick={() => go(`/chip/${ruid}`)}>{t("placed.look")}</Button></>
      : <><FillChip key={ruid} ruid={ruid} state={state} run={run} main />{back && <Button kind="line" icon="undo" onClick={async () => { await run(() => api(`/chips/${ruid}/restore`, "POST", { undo: back })); setUndo(null); changed(); }}>{t("map.undo")}</Button>}</>}</div>}</section>;
}
type Problem = "" | "mismatch" | "silent" | "double";
/** Survives a look at a single chip, so coming back shows the same selection. */
let chipFilter = { kind: "own" as "own" | "bought" | "empty", query: "", series: "", problem: "" as Problem };
export function Chips({ state, run, refresh }: PageProps) {
  const [version, setVersion] = useState(0), chips = useLoad<Chip[]>(() => api("/chips"), [state.box, version], run), [choice, setChoice] = useState(chipFilter), filter = choice.kind;
  const choose = (patch: Partial<typeof chipFilter>) => setChoice((chipFilter = { ...chipFilter, ...patch }));
  const kind = (chip: Chip) => (chip.bought ? "bought" : !chip.source && !chip.model ? "empty" : "own");
  const all = chips?.filter((chip) => kind(chip) === filter) ?? [], sources = all.map((chip) => chip.source);
  const has: Record<Exclude<Problem, "">, (chip: Chip) => boolean> = { mismatch: (chip) => !!chip.mismatch, silent: (chip) => !chip.live && (!chip.source || !chip.exists), double: (chip) => !!chip.source && sources.indexOf(chip.source) !== sources.lastIndexOf(chip.source) };
  // Bought figures without content are normal, so only our own chips are checked.
  const problems = filter === "own" ? (["mismatch", "silent", "double"] as const).map((key) => ({ key, n: all.filter(has[key]).length })).filter(({ n }) => n) : [];
  const names = [...new Set(all.map((chip) => chip.series).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  // A selection that no longer exists, for example after a repair, must not hide everything.
  const problem = problems.some(({ key }) => key === choice.problem) ? choice.problem : "", series = names.includes(choice.series) ? choice.series : "";
  const words = filter === "empty" ? [] : choice.query.toLowerCase().split(/\s+/).filter(Boolean);
  const list = all.filter((chip) => (!problem || has[problem](chip)) && (!series || chip.series === series) && words.every((word) => [chipName(chip), chip.model, ...chip.tracks].join(" ").toLowerCase().includes(word))).sort((a, b) => Number(!!b.mismatch) - Number(!!a.mismatch) || chipName(a).localeCompare(chipName(b), undefined, { numeric: true })), empty = chips?.filter((chip) => kind(chip) === "empty").length ?? 0;
  return <main>
    <Say title={t("chips.title")} text={chips ? t("chips.text", { n: chips.length - empty, empty }) : ""} />
    <PlacedChip state={state} run={run} refresh={refresh} onChange={() => setVersion(version + 1)} key={state.box} />
    <div class="wrap" role="group" aria-label={t("shelf.filter")}>{(["own", "bought", "empty"] as const).map((key) => <Pill key={key} on={filter === key} onClick={() => choose({ kind: key, query: "", series: "", problem: "" })}>{t(key === "empty" ? "chips.emptyFilter" : `chips.${key}`)}</Pill>)}</div>
    {filter !== "empty" && (all.length > 1 || choice.query) && <div class="chipbar"><Search label={t("chips.search")} value={choice.query} onInput={(query) => choose({ query })} />
      {(names.length > 1 || problems.length > 0) && <div class="wrap" role="group" aria-label={t("chips.narrow")}>
        {names.length > 1 && <Select label={t("chips.series")} value={series} options={[["", t("chips.allSeries")], ...names.map((name): [string, string] => [name, name])]} onChange={(value) => choose({ series: value })} />}
        {problems.map(({ key, n }) => <Pill key={key} on={problem === key} onClick={() => choose({ problem: problem === key ? "" : key })}>{t(`chips.only.${key}`)} ({n})</Pill>)}</div>}</div>}
    {chips && !list.length && <p class="muted gap">{t(all.length ? "chips.noMatch" : "chips.none")}</p>}
    <ul class="chips">{list.map((chip) => <li key={chip.ruid}><a href={filter === "empty" ? "#/" : `#/chip/${chip.ruid}`}><Disc chip={chip} />
      <b>{filter === "empty" ? t("chips.emptyChip") : chip.series || chipName(chip)}</b><span class={`small ${chip.mismatch ? "warn" : "muted"}`}>{filter === "empty" ? t("chips.waits") : chip.mismatch ? t("chips.mismatch") : chip.live ? t("chips.live") : chip.source && !chip.exists ? t("chips.missing") : chip.series ? [chip.episode, filter === "own" && !chip.source && t("chips.silent")].filter(Boolean).join(", ") : ""}</span></a></li>)}</ul>
  </main>;
}
export function ChipPage({ ruid, state, run }: PageProps & { ruid: string }) {
  const [version, setVersion] = useState(0), [undo, setUndo] = useState<number | null>(null), chips = useLoad<Chip[]>(() => api("/chips"), [version, state.box], run), chip = chips?.find((entry) => entry.ruid === ruid);
  if (!chip) return <main>{chips && <p class="muted">{t("chips.none")}</p>}</main>;
  const plays = state.items.find((item) => item.id === chip.mismatch?.item), item = state.items.find((entry) => entry.id === chip.itemId), named = state.items.find((entry) => entry.model === chip.model);
  const repair = (keep: "label" | "sound") => run(async () => { const { undo } = await api<{ undo: number }>(`/chips/${ruid}/repair`, "POST", { keep, source: chip.source, model: chip.model }); setUndo(undo); setVersion(version + 1); });
  const file = chip.source.startsWith("lib://") && !item ? `file:${chip.source.slice(6)}` : null;
  return <main>
    <Say title={t(chip.mismatch ? "chip.wrong" : "chip.good")} text={t(chip.mismatch ? "chip.wrongText" : "chip.goodText")}><Button kind="line" icon="back" onClick={() => go("/chips")}>{t("nav.chips")}</Button>{(undo ?? chip.undo) && <Button kind="line" icon="undo" onClick={async () => { await run(() => api(`/chips/${ruid}/restore`, "POST", { undo: undo ?? chip.undo })); setUndo(null); setVersion(version + 1); }}>{t("map.undo")}</Button>}</Say>
    <div class="cols"><section class="panel"><div class="row" style="flex-wrap:wrap;gap:24px;margin-bottom:20px;padding:6px"><Disc chip={chip} size={150} /><div class="grow" style="min-width:200px"><h2>{chipName(chip)}</h2>{plays && <p class="muted" style="margin-top:6px">{t("chip.calls", { name: itemName(plays) })}</p>}</div></div>
      {chip.exists && chip.source.startsWith("lib://") && <div style="margin-bottom:22px"><Listen big sound={soundOf(chip.source, item ? itemName(item) : chipName(chip), item ? itemCover(item) : chipPicture(chip.picture))} /></div>}
      {plays ? <><h3 style="margin-bottom:12px">{t("chip.right")}</h3><div class="stack">{named && <button type="button" class="boxrow" onClick={() => repair("label")}><span style="width:60px"><Cover src={itemCover(named)} name={named.title} /></span><b class="display">{t("chip.playLabel", { name: itemName(named) })}</b></button>}<button type="button" class="boxrow" onClick={() => repair("sound")}><span style="width:60px"><Cover src={itemCover(plays)} name={plays.title} /></span><b class="display">{t("chip.nameSound", { name: itemName(plays) })}</b></button></div></>
        : !!chip.tracks.length && <><h3 style="margin-bottom:8px">{t("chip.tracks")}</h3><ul class="list">{chip.tracks.map((track, i) => <li key={i} style="padding:6px 0">{track}</li>)}</ul></>}</section>
    <Panel title={t("chip.with")}>{!chip.bought ? <div class="stack"><Button full icon="plus" onClick={() => go("/")}>{t("chip.refill")}</Button><p class="small muted">{t("chip.refillHint")}</p>{(chip.source || chip.model) && <ClearChip chip={chip} run={run} onCleared={() => go("/chips")} />}{item && <Button full kind="line" icon="print" onClick={() => go(labelsOf([item.id]))}>{t("item.label")}</Button>}</div> : <p class="muted">{t("chip.boughtText")}</p>}{!chip.bought && !!chip.source && <><hr /><h3 style="margin-bottom:6px">{t("reload.title")}</h3><p class="small muted" style="margin-bottom:12px">{t("reload.why")}</p><Reload /></>}{file && chip.exists && <div class="gap"><Button full kind="line" icon="print" onClick={() => go(labelsOf([file]))}>{t("item.label")}</Button></div>}</Panel></div>
  </main>;
}

type Shape = "round" | "card";
interface Label { id: string; name: string; cover: string; picture: string; seconds: number; rolling: boolean; stories: string[]; /** Nobody knows what it is called. */ nameless?: boolean }
const labelPicture = (label: Label) => (label.cover ? bookCover(label.cover, 800) : chipPicture(label.picture));
const PER_ROW = 4, PAIRS_PER_PAGE: Record<Shape, number> = { round: 12, card: 5 }, MARGIN = 10, STEP = 45;
/** Largest type size in mm at which all lines, wraps included, stay inside the 4 mm margin of the circle. Null: too much text. */
function labelSize(lines: string[]): number | null {
  for (let size = 3.6; size >= 1.75; size -= 0.1) {
    const rows = lines.flatMap((line) => { const width = line.length * size * 0.5, count = Math.ceil(width / 31); return Array(count).fill(width / count) as number[]; }), height = rows.length * size * 1.2;
    // The circle gets narrower towards top and bottom, so every row is measured where it stands.
    const fits = rows.every((width, i) => { const y = Math.max(Math.abs(i / rows.length - 0.5), Math.abs((i + 1) / rows.length - 0.5)) * height; return y < 16 && width <= 2 * Math.sqrt(16 ** 2 - y ** 2) + 1; });
    if (height <= 25 && fits) return size;
  }
  return null;
}
/** The same for the back of a card: 76 x 44 mm inside its margin. */
export function cardSize(lines: string[]): number | null {
  for (let size = 4.2; size >= 1.95; size -= 0.1) if (lines.reduce((rows, line) => rows + Math.ceil((line.length * size * 0.53) / 76), 0) * size * 1.25 <= 44) return size;
  return null;
}
/** Type size of the name beside the cover of a card: 25 mm wide, and the longest word stays in one piece if it can. */
export function cardNameSize(name: string): number {
  const words = name.split(/[\s-]+/);
  for (let size = 6; size > 2.6; size -= 0.2) { let rows = 1, width = 0; for (const word of words) { const next = word.length * size * 0.58; if (width && width + size * 0.3 + next > 25) { rows++; width = next; } else width += (width ? size * 0.3 : 0) + next; } if (Math.max(...words.map((word) => word.length)) * size * 0.58 <= 25 && rows * size * 1.2 <= 44) return size; }
  return 2.6;
}
/** Titles that do not fit in readable type are counted instead of being cut off. */
export function labelText(name: string, stories: string[], more: (n: number) => string, fit: (lines: string[]) => number | null = labelSize): { size: number; lines: string[] } {
  for (let shown = stories.length; shown >= 0; shown--) {
    const lines = shown < stories.length ? [...stories.slice(0, shown), more(stories.length - shown)] : stories, size = fit([name, ...lines]);
    if (size) return { size, lines };
  }
  return { size: 1.75, lines: [] };
}
/** Stickers for cards of credit card size. 84 x 52 mm on a card of 85.6 x 54 mm, so a cut that is a little off does not stick out. */
function CardSheet({ labels }: { labels: Label[] }) {
  return <div class="sheet">{labels.flatMap((label, row) => {
    const { size, lines } = labelText(label.name, label.rolling ? [t("labels.newest")] : label.stories, (n) => t("labels.more", { n }), cardSize), top = `top:${8.5 + row * 57}mm`;
    return [<div class="cardsticker front" key={`${label.id}-front`} style={`left:18mm;${top}`}><Cover now src={labelPicture(label)} name={label.nameless ? "?" : label.name} /><b style={`font-size:${cardNameSize(label.name)}mm`}>{label.name}</b></div>,
      <div class="cardsticker back" key={`${label.id}-back`} style={`left:108mm;${top};font-size:${size}mm`}><b>{label.name}</b>{lines.map((story, i) => <span key={i}>{story}</span>)}</div>];
  })}</div>;
}
/** Same measures as the approved sheet: 40 mm circles, 10 mm margin, 5 mm gap, front and back side by side. */
function Sheet({ labels }: { labels: Label[] }) {
  return <div class="sheet">{labels.flatMap((label, index) => [0, 1].map((side) => {
    const slot = index * 2 + side, style = `left:${MARGIN + (slot % PER_ROW) * STEP}mm;top:${MARGIN + Math.floor(slot / PER_ROW) * STEP}mm`;
    const { size, lines } = labelText(label.name, label.rolling ? [t("labels.newest")] : label.stories, (n) => t("labels.more", { n }));
    return side ? <div class="sticker back" key={slot} style={`${style};font-size:${size}mm`}><b>{label.name}</b>{lines.map((story, i) => <span key={i}>{story}</span>)}</div> : <div class="sticker" key={slot} style={style}><Cover now src={labelPicture(label)} name={label.nameless ? "?" : label.name} /></div>;
  }))}</div>;
}
/** Whether every picture on the sheets has arrived. Known before the tap, because Safari only opens the print dialog right within it. */
function usePictures(sheets: string): boolean {
  const [done, setDone] = useState("");
  useEffect(() => {
    let live = true;
    const finish = () => { if (live) setDone(sheets); }, late = setTimeout(finish, 15_000);
    // Only the sheets count. Pictures further down in the list load when they come into view, so waiting for them could take forever.
    void Promise.all([...document.querySelectorAll<HTMLImageElement>(".sheet img")].map((image) => image.complete || new Promise((resolve) => { image.addEventListener("load", resolve, { once: true }); image.addEventListener("error", resolve, { once: true }); }))).then(finish);
    return () => { live = false; clearTimeout(late); };
  }, [sheets]);
  return done === sheets;
}
export function Labels({ ids, state, run }: PageProps & { ids: string[] }) {
  const files = useLoad<StoredFile[]>(() => api("/library"), [state.box], run), [query, setQuery] = useState(""), words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const entry = (item: ShelfItem) => ({ id: item.id, name: itemName(item), cover: itemCover(item) as string | null }), ready = state.items.filter((item) => item.state === "ready");
  const groups = [...state.series.map((series) => ({ name: series.name, list: ready.filter((item) => item.seriesId === series.id).map(entry) })), ...single(ready, state.series).map((shelf) => ({ name: shelf.name, list: shelf.items.map(entry) })),
    ...shelvesOf(files ?? []).map((shelf) => ({ name: shelf.name, list: shelf.files.map((file) => ({ id: `file:${file.path}`, name: fileName(file), cover: chipPicture(file.picture) })) }))];
  const every = groups.flatMap((group) => group.list), chosen = files ? ids.filter((id) => every.some((one) => one.id === id)) : [];
  const shown = groups.map((group) => ({ ...group, list: group.list.filter((one) => words.every((word) => one.name.toLowerCase().includes(word))) })).filter((group) => group.list.length);
  const labels = (useLoad<Label[]>(() => (chosen.length ? api(`/labels?${chosen.map((id) => `id=${encodeURIComponent(id)}`).join("&")}`) : Promise.resolve([])), [chosen.join("\n")], run) ?? []).map((label) => (label.name ? label : { ...label, nameless: true, name: t("file.unknown", { time: minutes(label.seconds) }) }));
  const [shape, setShape] = useState<Shape>(() => (localStorage.getItem("labels") === "card" ? "card" : "round")), Paper = shape === "card" ? CardSheet : Sheet;
  const pages = useMemo(() => { const out: Label[][] = [], step = PAIRS_PER_PAGE[shape]; for (let i = 0; i < labels.length; i += step) out.push(labels.slice(i, i + step)); return out; }, [labels, shape]);
  const pictures = usePictures(`${shape} ${labels.map((label) => label.id).join()}`);
  const [drawing, setDrawing] = useState(false), small = shrinksPages(), foreign = small && labels.some((label) => isForeign(labelPicture(label) ?? "/")), asFile = small && !foreign;
  const open = async () => { setDrawing(true); await run(async () => { location.href = URL.createObjectURL(await sheetsAsPdf(document.querySelectorAll<HTMLElement>(".scaled .sheet"))); }); setDrawing(false); };
  const toggle = (id: string) => go(labelsOf(chosen.includes(id) ? chosen.filter((one) => one !== id) : [...chosen, id]));
  /** A whole shelf at once, or none of it when all of it is chosen. */
  const toggleAll = (list: { id: string }[]) => { const all = list.every((one) => chosen.includes(one.id)), rest = chosen.filter((id) => !list.some((one) => one.id === id)); go(labelsOf(all ? rest : [...rest, ...list.map((one) => one.id)])); };
  const fit = (element: HTMLDivElement | null) => { if (!element) return; const scale = () => { const sheet = element.firstElementChild as HTMLElement; sheet.style.transform = `scale(${element.clientWidth / sheet.offsetWidth})`; }; scale(); new ResizeObserver(scale).observe(element); };
  return <><main>
    <Say title={t("labels.title")} text={labels.length ? t("labels.text", { n: labels.length }) : t("labels.empty")} />
    <div class="cols"><div class="paperbed" role="img" aria-label={t("labels.preview")}>{(pages.length ? pages : [[]]).map((page, i) => <div class="scaled" key={i} ref={fit}><Paper labels={page} /></div>)}</div>
      <Panel title={t("labels.on")}><p class="small muted" style="margin-bottom:8px">{t("labels.shape")}</p><div class="wrap" role="group" aria-label={t("labels.shape")} style="margin-bottom:18px">{(["round", "card"] as const).map((key) => <Pill key={key} on={shape === key} onClick={() => { localStorage.setItem("labels", key); setShape(key); }}>{t(`labels.${key}`)}</Pill>)}</div>{every.length > 6 && <div class="field" style="margin-bottom:12px"><Search label={t("shelf.search")} value={query} onInput={setQuery} /></div>}
        <div style="max-height:52vh;overflow:auto;margin-bottom:18px">{shown.map((group, n) => <section key={n}><div class="row" style="padding:6px 0"><h3 class="grow">{group.name}</h3>{group.list.length > 1 && <Button kind="line" onClick={() => toggleAll(group.list)}>{t(group.list.every((one) => chosen.includes(one.id)) ? "labels.none" : "labels.all", { n: group.list.length })}</Button>}</div>
          <ul class="list" style="margin-bottom:14px">{group.list.map((one) => <li key={one.id}><button type="button" role="checkbox" aria-checked={chosen.includes(one.id)} class="tick" onClick={() => toggle(one.id)}><span class="check"><Icon name="ok" size={20} /></span><span style="width:44px;flex:none"><Cover src={one.cover} name={one.name} /></span><span class="grow name" style="text-decoration:none">{one.name}</span></button></li>)}</ul></section>)}{files && !shown.length && <p class="muted">{t("shelf.none")}</p>}</div>
        <Button full icon="print" disabled={!labels.length || !pictures || drawing} onClick={() => (asFile ? open() : print())}>{t(!pictures ? "labels.loading" : drawing ? "labels.drawing" : asFile ? "labels.open" : "labels.print")}</Button><p class="small muted gap">{t(shape === "card" ? "labels.cardHint" : "labels.hint")}{small && ` ${t(foreign ? "labels.foreign" : "labels.openHint")}`}</p></Panel></div>
  </main><div class="printonly">{pages.map((page, i) => <Paper key={i} labels={page} />)}</div></>;
}

export function Settings({ state, run, refresh }: PageProps) {
  const { settings } = state;
  const [cloud, setCloud] = useState(settings.teddycloudUrl), [url, setUrl] = useState(settings.audiobookshelfUrl), [token, setToken] = useState(""), [replace, setReplace] = useState(!settings.hasAudiobookshelfToken), [password, setPassword] = useState(""), [saved, setSaved] = useState("");
  const save = (what: string, patch: object) => run(async () => { await api("/settings", "PUT", patch); setSaved(what); await refresh(); });
  const done = (what: string) => saved === what && <p class="status ok" role="status"><Icon name="ok" size={20} />{t("set.saved")}</p>;
  return <main>
    <Say title={t("set.title")} text={t("set.text")} />
    <div class="cols even"><div class="stack" style="gap:20px">
      <Panel title={t("set.boxes")}><ul class="list">{state.boxes.map((box) => <li class="row" key={box.id} style="min-height:56px"><Icon name="box" size={30} /><span class="grow"><b>{box.name}</b><br /><span class="small muted">{t(box.online ? "box.online" : "box.offline")}</span></span>{box.isNew && <span class="tag">{t("box.new")}</span>}<span class={`dot${box.online ? " on" : ""}`} /></li>)}</ul><p class="small muted gap">{state.boxes.length ? t("set.names") : t("start.noBoxes")}</p></Panel>
      {!!state.series.length && <Panel title={t("set.series")}><div class="stack">{state.series.map((series) => <div key={series.id}><Switch label={series.name} hint={t("add.auto")} on={series.auto} onChange={(auto) => run(async () => { await api(`/series/${series.id}`, "PATCH", { auto }); await refresh(); })} /><Button kind="line" onClick={() => run(async () => { await api(`/series/${series.id}`, "DELETE"); await refresh(); })}>{t("set.unfollow")}</Button></div>)}</div><p class="small muted gap">{t("set.unfollowHint")}</p></Panel>}
      <Panel title={t("set.look")}><h3 style="margin-bottom:8px">{t("set.theme")}</h3><div class="wrap" role="group" aria-label={t("set.theme")} style="margin-bottom:18px">{["dark", "light", "auto"].map((theme) => <Pill key={theme} on={settings.theme === theme} onClick={() => save("look", { theme })}>{t(`set.${theme}`)}</Pill>)}</div><h3 style="margin-bottom:8px">{t("set.language")}</h3><div class="wrap" role="group" aria-label={t("set.language")}>{[["de", "Deutsch"], ["en", "English"], ["auto", t("set.auto")]].map(([language, label]) => <Pill key={language} on={settings.language === language} onClick={() => save("look", { language })}>{label}</Pill>)}</div></Panel>
      <Panel title={t("set.access")}><form class="stack" onSubmit={(event) => { event.preventDefault(); void save("password", { password }).then((ok) => ok && setPassword("")); }}>{settings.hasPassword && <p class="status ok"><Icon name="lock" size={20} />{t("set.passwordOn")}</p>}<Field label={t("set.password")} type="password" value={password} onInput={setPassword} /><p class="small muted">{t("set.passwordHint")}</p><Button submit kind="line" disabled={!password}>{t("set.save")}</Button>{settings.hasPassword && <Button kind="line" onClick={() => save("password", { password: "" })}>{t("set.passwordOff")}</Button>}{done("password")}</form></Panel>
      <Panel title={t("backup.title")}><p class="small muted" style="margin-bottom:14px">{t("backup.text")}</p><div class="stack"><a class="btn line" href="/api/backup" download>{t("backup.save")}</a>
        {!state.items.length && !state.series.length && <label class="btn line filebtn">{t("backup.load")}<input type="file" accept="application/json,.json" onChange={(event) => { const input = event.currentTarget, file = input.files?.[0]; input.value = ""; if (file) void run(async () => { let data; try { data = JSON.parse(await file.text()); } catch { throw new ApiError("bad-backup"); } await api("/backup", "POST", data); setSaved("backup"); await refresh(); }); }} /></label>}{done("backup")}</div></Panel>
    </div><div class="stack" style="gap:20px">
      <Panel title="TeddyCloud"><form class="stack" onSubmit={(event) => { event.preventDefault(); void run(async () => { await api("/check", "POST", { url: cloud }); await save("cloud", { teddycloudUrl: cloud }); }); }}><Field label={t("start.address")} type="url" value={cloud} onInput={setCloud} /><Button submit kind="line">{t("set.save")}</Button>{done("cloud")}</form></Panel>
      <Panel title="Audiobookshelf"><form class="stack" onSubmit={(event) => { event.preventDefault(); void run(async () => { await api("/settings", "PUT", { audiobookshelfUrl: url, audiobookshelfToken: token }); await refresh(); await api("/books"); setToken(""); setReplace(false); setSaved("abs"); }); }}>
        <Field label={t("set.absUrl")} type="url" value={url} onInput={(value) => { setUrl(value); if (value !== settings.audiobookshelfUrl) setReplace(true); }} placeholder="http://audiobookshelf.local" />
        {replace ? <><Field label={t("set.absKey")} type="password" value={token} onInput={setToken} /><p class="small muted">{t("set.keyHint")}</p></> : <div class="row"><Icon name="lock" size={22} /><span class="grow">{t("set.keyStored")}</span><Button kind="line" onClick={() => setReplace(true)}>{t("set.replace")}</Button></div>}
        <Button submit kind="line" disabled={!url || (replace && !token)}>{t("set.save")}</Button>{done("abs")}</form>
        {settings.audiobookshelfUrl && settings.hasAudiobookshelfToken && <><hr /><h3 style="margin-bottom:8px">{t("lib.name")}</h3><LibraryPicker key={settings.audiobookshelfUrl} run={run} onSaved={async () => { await refresh(); setSaved("libraries"); }} />{done("libraries")}</>}</Panel>
      <SourceSettings state={state} run={run} refresh={refresh} />
      <NotifySettings state={state} run={run} refresh={refresh} />
    </div></div>
    <p class="small muted gap">{t("set.version", { v: state.version })}</p>
  </main>;
}
