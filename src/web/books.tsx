/** Several audiobooks from Audiobookshelf at once: which ones, and how they are spread over chips. */
import { useEffect, useMemo, useState } from "preact/hooks";
import { together } from "../server/rhythm.ts";
import { groupEpisodes, singleNumber } from "../server/stories.ts";
import { api } from "./api.ts";
import { minutes, t } from "./i18n.ts";
import { Order, type PageProps, useLoad } from "./pages.tsx";
import { Listen } from "./player.tsx";
import { Back, bookCover, Button, Cover, Field, go, Icon, Panel, Pill, Say, Stepper, Switch } from "./ui.tsx";

interface Entry { id: string; title: string; seconds: number }
const two = (n: number) => String(n).padStart(2, "0");
const list = (names: string[]) => (names.length < 2 ? names.join() : names.slice(0, -1).join(", ") + t("and") + names.at(-1));
/** "01 to 03" where the numbers follow each other, otherwise the titles. */
function inside(books: Entry[], brief = false): string {
  const numbers = books.map((book) => singleNumber(book.title));
  if ((books.length === 1 && !brief) || numbers.some((n) => n === null)) return books.map((book) => book.title).join(", ");
  const low = Math.min(...(numbers as number[])), high = Math.max(...(numbers as number[]));
  return high - low === books.length - 1 && books.length > 2 ? t("books.range", { from: two(low), to: two(high) }) : list(numbers.map((n) => two(n!)));
}
const SHOWN = 4;

export function BookPicker({ rule, name: suggested, run, refresh, onBack }: { rule: { kind: string; value: string }; name: string; run: PageProps["run"]; refresh: PageProps["refresh"]; onBack: () => void }) {
  const books = useLoad<Entry[]>(() => api("/series/preview", "POST", { rule }), [], run);
  const [name, setName] = useState(suggested), [all, setAll] = useState(true), [chosen, setChosen] = useState<string[]>([]), [own, setOwn] = useState<number | null>(null), [split, setSplit] = useState(false), [auto, setAuto] = useState(true), [hurry, setHurry] = useState(false), [latestTop, setLatestTop] = useState(false), [latestFirst, setLatestFirst] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => scrollTo(0, 0), []);
  const taken = useMemo(() => (books ?? []).filter((book) => all || chosen.includes(book.id)), [books, all, chosen]);
  // The length decides, until somebody says otherwise.
  const usual = useMemo(() => together((books ?? []).map((book) => book.seconds)), [books]), perChip = own ?? usual;
  const groups = groupEpisodes(taken, perChip), rest = groups.at(-1), free = rest && rest.length < perChip ? perChip - rest.length : 0, waits = free > 0 && auto && !hurry;
  // Which ones the open chip waits for is only known where they are numbered and the last one is among them.
  const lastNumber = rest && rest.at(-1) === books?.at(-1) ? singleNumber(rest.at(-1)!.title) : null, next = lastNumber === null ? t("books.others", { n: free }) : list(Array.from({ length: free }, (_, i) => two(lastNumber + 1 + i)));
  const shown = groups.length > SHOWN + 1 ? [...groups.slice(0, SHOWN - 1), rest!] : groups, hidden = groups.length - shown.length;
  const save = async () => { setBusy(true); const done = await run(async () => { await api("/series", "POST", { name, rule, perChip, auto, latestFirst, wait: waits, take: all ? "all" : chosen }); await refresh(); }); setBusy(false); if (done) go("/"); };
  const row = (group: Entry[], n: number) => { const open = waits && group === rest; return <li class={`chiprow${open ? " open" : ""}`} key={n}><span class="stackcov">{group.slice(0, 3).map((book) => <Cover key={book.id} src={bookCover(book.id)} name={book.title} />)}</span><span class="grow"><b>{open ? t("books.chip", { chip: n }) : t("books.chipTime", { chip: n, time: minutes(group.reduce((sum, book) => sum + book.seconds, 0)) })}</b><span class="small muted">{open ? t("books.waits", { what: inside(group, true), next }) : inside(group)}</span></span></li>; };
  return <main><Back to={onBack}>{t("src.books")}</Back>
    <Say title={suggested} text={books ? t(usual > 1 ? "books.short" : "books.here", { n: books.length }) : t("src.loading")} />
    {books && <div class="cols"><Panel title={t("books.which")}>
      <div class="wrap" role="group" aria-label={t("books.which")}>{[true, false].map((key) => <Pill key={String(key)} on={all === key} onClick={() => { setAll(key); if (!key && all) setChosen(books.map((book) => book.id)); }}>{t(key ? "add.all" : "add.pick")}</Pill>)}</div>
      {books.length > 12 && <div class="gap"><Order label={t("order.list")} latest={latestTop} onChange={setLatestTop} /></div>}
      {!all && <p class="gap"><button type="button" class="textlink" onClick={() => setChosen(chosen.length ? [] : books.map((book) => book.id))}>{t(chosen.length ? "books.none" : "books.every")}</button></p>}
      <ul class="list gap">{(latestTop ? [...books].reverse() : books).map((book) => { const on = all || chosen.includes(book.id); return <li key={book.id} class="heard"><button type="button" role="checkbox" aria-checked={on} class="tick pickrow" onClick={() => { const before = all ? books.map((entry) => entry.id) : chosen; setAll(false); setChosen(on ? before.filter((id) => id !== book.id) : [...before, book.id]); }}><span class="pic"><Cover src={bookCover(book.id)} name={book.title} /></span><span class="grow name" style="text-decoration:none">{book.title}<br /><span class="small muted" style="font-weight:400">{minutes(book.seconds)}</span></span><span class="check"><Icon name="ok" size={20} /></span></button><Listen sound={{ of: book.id, name: book.title, cover: bookCover(book.id) }} /></li>; })}</ul>
    </Panel><Panel title={t(!taken.length ? "books.nobody" : perChip > 1 ? "books.shared" : "books.single", { count: perChip })}><div class="stack" style="gap:14px">
      <p class="muted">{t(!taken.length ? (auto ? "books.onlyNew" : "books.nothing") : own === null || own === usual ? (perChip > 1 ? "books.whyShared" : "books.whySingle") : perChip > 1 ? "books.ownShared" : "books.ownSingle")}</p>
      {(split || perChip > 1) && <Stepper label={t("books.perChip")} value={perChip} onChange={(value) => { setOwn(value); setSplit(true); setHurry(false); }} />}
      {!!groups.length && <ol class="chipsof">{shown.map((group) => <>{group === rest && hidden > 0 && <li class="small muted" style="padding:4px 12px">{t("books.hidden", { n: hidden })}</li>}{row(group, groups.indexOf(group) + 1)}</>)}</ol>}
      {free > 0 && auto && <div><Button kind="line" onClick={() => setHurry(!hurry)}>{t(hurry ? "books.wait" : "books.hurry", { what: inside(rest!, true) })}</Button></div>}
      {!split && !!taken.length && <div><Button kind="line" onClick={() => setSplit(true)}>{t(perChip === 1 ? "books.split" : "books.order")}</Button></div>}
      {split && perChip > 1 && <Order label={t("order.chip")} latest={latestFirst} onChange={setLatestFirst} />}
      <hr style="margin:4px 0" />
      <Switch label={t("books.auto")} hint={perChip === 1 ? t("books.autoHint") : waits ? `${groups.length > 1 ? `${t("books.rest")} ` : ""}${t("books.autoOpen", { next, n: free, chip: groups.length, count: perChip })}` : t("books.autoShared", { count: perChip })} on={auto} onChange={setAuto} />
      {rule.kind === "search" && <Field label={t("add.name")} value={name} onInput={setName} />}
      <Button full disabled={busy || !name.trim() || (!taken.length && !auto)} onClick={save}>{t(busy ? "add.putting" : taken.length || !auto ? "add.put" : "books.follow")}</Button>
    </div></Panel></div>}
  </main>;
}
