/** Where stories come from: the row of sources, ARD Sounds (the former ARD Audiothek) and the settings. */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Show } from "../server/ard.ts";
import { api, type State } from "./api.ts";
import { t } from "./i18n.ts";
import { type PageProps, SeriesPicker, useLoad } from "./pages.tsx";
import { bookCover, Button, Cover, Field, go, Icon, Panel, Pill, Say, Search, Switch } from "./ui.tsx";

/** Named after what is in them, never after the service. The service is said on the page itself, see `From`. */
const KINDS = ["books", "ard", "music", "mixtape", "own", "live"] as const;
export type Kind = (typeof KINDS)[number];
export const available = ({ settings: s }: State): Kind[] => KINDS.filter((kind) => (kind === "books" ? s.audiobookshelfUrl && s.hasAudiobookshelfToken : kind === "ard" ? s.ardOn : kind === "own" || kind === "live" ? true : s.navidromeUrl && s.navidromeUser && s.hasNavidromePassword));
export function Tabs({ state, on }: { state: State; on: Kind }) {
  const kinds = available(state), row = useRef<HTMLDivElement>(null);
  // On a phone the row is wider than the screen.
  useEffect(() => { const box = row.current, pill = box?.querySelector<HTMLElement>("[aria-pressed=true]"); if (box && pill) box.scrollLeft = pill.offsetLeft - box.clientWidth / 2 + pill.offsetWidth / 2; }, [on]);
  return <div class="tabs" ref={row} role="group" aria-label={t("src.name")}>{kinds.map((kind) => <Pill key={kind} on={kind === on} onClick={() => go(`/add/${kind}`)}>{t(`src.${kind}`)}</Pill>)}
    {kinds.length < KINDS.length && <Pill on={false} onClick={() => go("/settings")}><Icon name="plus" size={20} />{t("src.more")}</Pill>}</div>;
}
export const From = ({ name }: { name: string }) => <p class="grow small muted from">{t("src.from", { name })}</p>;
/** Asks only after somebody has stopped typing. */
export function useSettled(text: string): string {
  const [settled, setSettled] = useState(text.trim());
  useEffect(() => { const timer = setTimeout(() => setSettled(text.trim()), 250); return () => clearTimeout(timer); }, [text]);
  return settled;
}
export const Loading = () => <p class="muted" role="status">{t("src.loading")}</p>;

export function AddArd({ state, run, refresh }: PageProps) {
  const [query, setQuery] = useState(""), [picked, setPicked] = useState<Show | null>(null), settled = useSettled(query);
  const shows = useLoad<Show[]>(() => api(`/ard?q=${encodeURIComponent(settled)}`), [settled], run);
  if (picked) return <SeriesPicker rule={{ kind: "programme", value: picked.id }} name={picked.title} about={picked.about} total={picked.count} run={run} refresh={refresh} onBack={() => setPicked(null)} />;
  return <main>
    <Say title={t("ard.title")} text={t("ard.text")} /><Tabs state={state} on="ard" />
    <div style="max-width:560px;margin-bottom:22px"><Search label={t("ard.search")} value={query} onInput={setQuery} /><From name={t("ard.source")} /></div>
    <h2 style="margin-bottom:14px">{t(settled ? "ard.found" : "ard.children")}</h2>
    {!shows ? <Loading /> : !shows.length && <p class="muted">{t("src.none")}</p>}
    <div class="tiles">{shows?.map((show) => <button type="button" class="tile" key={show.id} onClick={() => setPicked(show)}><Cover src={bookCover(show.cover)} name={show.title} /><b>{show.title}</b><span class="small muted">{t("add.count", { n: show.count })}</span></button>)}</div>
  </main>;
}

export function SourceSettings({ state, run, refresh }: PageProps) {
  const { settings } = state, [url, setUrl] = useState(settings.navidromeUrl), [user, setUser] = useState(settings.navidromeUser), [password, setPassword] = useState(""), [replace, setReplace] = useState(!settings.hasNavidromePassword), [saved, setSaved] = useState(false);
  const save = () => run(async () => { setSaved(false); await api("/settings", "PUT", { navidromeUrl: url, navidromeUser: user, navidromePassword: password }); await refresh(); await api("/music"); setPassword(""); setReplace(false); setSaved(true); });
  return <>
    <Panel title="Navidrome"><form class="stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Field label={t("set.musicUrl")} type="url" value={url} onInput={(value) => { setUrl(value); if (value !== settings.navidromeUrl) setReplace(true); }} placeholder="http://navidrome.local" /><Field label={t("set.musicUser")} value={user} onInput={setUser} />
      {replace ? <><Field label={t("login.password")} type="password" value={password} onInput={setPassword} /><p class="small muted">{t("set.musicHint")}</p></> : <div class="row"><Icon name="lock" size={22} /><span class="grow">{t("set.passwordStored")}</span><Button kind="line" onClick={() => setReplace(true)}>{t("set.replace")}</Button></div>}
      <Button submit kind="line" disabled={!url || !user || (replace && !password)}>{t("set.save")}</Button>{saved && <p class="status ok" role="status"><Icon name="ok" size={20} />{t("set.saved")}</p>}</form></Panel>
    <Panel title="ARD Sounds"><Switch label={t("set.ard")} hint={t("set.ardHint")} on={settings.ardOn} onChange={(ardOn) => run(async () => { await api("/settings", "PUT", { ardOn }); await refresh(); })} /></Panel>
  </>;
}
