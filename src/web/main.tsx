import { render } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import { api, ApiError, type State } from "./api.ts";
import { languageOf, setLanguage, t } from "./i18n.ts";
import { MappingPage } from "./mapping.tsx";
import { AddMusic, MixtapePage } from "./music.tsx";
import { AddArd, available } from "./sources.tsx";
import { Add, ChipPage, Chips, FilePage, ItemPage, Labels, type PageProps, Settings, Shelf } from "./pages.tsx";
import { Help } from "./help.tsx";
import { AddLive } from "./live.tsx";
import { AddOwn, OwnPage } from "./uploads.tsx";
import { close, PlayerBar } from "./player.tsx";
import { Alert, Button, Dialog, Field, Gator, go, Icon, Panel, Say } from "./ui.tsx";

/** Told once per visit, so two devices with different languages do not take turns. */
let spokenTold = false;
const errorText = (code: string) => { const text = t(`err.${code}`); return text.startsWith("err.") ? t("err.unknown") : text; };

function App() {
  const [state, setState] = useState<State | null>(null), [route, setRoute] = useState(location.hash.slice(1) || "/"), [error, setError] = useState(""), [login, setLogin] = useState(false), [choosing, setChoosing] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const next = await api<State>("/state");
      setLanguage(next.settings.language);
      // The server writes names for the box and cannot know what "like the device" means here.
      if (!spokenTold && next.settings.language === "auto" && next.settings.spoken !== languageOf("auto")) { spokenTold = true; void api("/settings", "PUT", { spoken: languageOf("auto") }).catch(() => {}); }
      const light = next.settings.theme === "light" || (next.settings.theme === "auto" && matchMedia("(prefers-color-scheme: light)").matches);
      document.documentElement.dataset.theme = light ? "light" : "dark";
      setState(next); setLogin(false);
    } catch (problem) { if ((problem as Error).message === "login") setLogin(true); else setError(errorText((problem as Error).message)); }
  }, []);
  const run = useCallback(async (work: () => Promise<unknown>) => {
    try { await work(); setError(""); return true; }
    catch (problem) { if (!(problem instanceof ApiError)) console.error(problem); if ((problem as Error).message === "login") setLogin(true); else setError(errorText((problem as Error).message)); return false; }
  }, []);
  const busy = state?.items.some((item) => item.state === "queued" || item.state === "preparing");
  useEffect(() => { setLanguage("auto"); void refresh(); const change = () => { setRoute(location.hash.slice(1) || "/"); setError(""); scrollTo(0, 0); void refresh(); }; addEventListener("hashchange", change); return () => removeEventListener("hashchange", change); }, []);
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) void refresh(); }, busy ? 2000 : 10_000); return () => clearInterval(timer); }, [busy]);

  useEffect(() => { if (login) close(); }, [login]);
  if (login) return <Login onDone={refresh} />;
  if (!state) return error ? <main><Alert>{error}</Alert></main> : null;
  const props: PageProps = { state, refresh, run }, [, page = "", param = "", ...rest] = route.split("/");
  if (state.connection === "missing") return <Start {...props} error={error} />;
  const newBoxes = state.boxes.filter((box) => box.isNew), box = state.boxes.find((entry) => entry.id === state.box);
  const down = state.connection === "unreachable" && !["settings", "labels", "help"].includes(page);
  const nav = [["shelf", "/", ["", "add", "own", "item", "file", "labels"]], ["chips", "/chips", ["chips", "chip", "map"]], ["settings", "/settings", ["settings"]], ["help", "/help", ["help"]]] as const, icons = { shelf: "shelf", chips: "chip", settings: "gear", help: "help" } as const;
  return <>
    <header class="top"><a class="brand" href="#/"><img src="/assets/logo/logo-on-dark.svg" alt="" />TeddyGator</a>
      <nav class="nav">{nav.map(([key, path, pages]) => <a key={key} href={`#${path}`} aria-current={(pages as readonly string[]).includes(page) ? "page" : undefined}><Icon name={icons[key]} />{t(`nav.${key}`)}</a>)}</nav>
      <button type="button" class="boxbtn" onClick={() => setChoosing(true)} aria-label={`${t("box.choose")}: ${box?.name ?? t("box.none")}, ${t(box?.online ? "box.online" : "box.offline")}`}><i class={`dot${box?.online ? " on" : ""}`} /><span>{box?.name ?? t(state.boxes.length ? "box.choose" : "box.none")}</span><Icon name="down" size={18} /></button></header>
    {down ? <main class="stage"><div class="bubble down"><h1>{t("down.title")}</h1><p>{t("down.text")}</p></div><div class="figure"><Gator mood="no" /></div><section class="ground"><p>{t("down.hint")}</p><p><b>{state.settings.teddycloudUrl}</b></p><Button kind="dark" onClick={refresh}>{t("retry")}</Button><Button kind="edge" onClick={() => go("/settings")}>{t("down.address")}</Button></section></main>
      : page === "add" ? <AddPage {...props} kind={param} rest={rest} /> : page === "own" ? <OwnPage {...props} id={param} key={param} /> : page === "item" ? <ItemPage {...props} id={param} /> : page === "file" ? <FilePage {...props} path={decodeURIComponent(param)} key={param} /> : page === "chips" ? <Chips {...props} /> : page === "chip" ? <ChipPage {...props} ruid={param} key={param} /> : page === "map" ? <MappingPage {...props} /> : page === "labels" ? <Labels {...props} ids={param.split(",").filter(Boolean).map(decodeURIComponent)} /> : page === "help" ? <Help version={state.version} /> : page === "settings" ? <Settings {...props} /> : <Shelf {...props} />}
    <PlayerBar />
    {choosing && <Dialog title={t("box.title")} onClose={() => setChoosing(false)}><p class="muted" style="margin-bottom:14px">{state.boxes.length ? t("box.text") : t("start.noBoxes")}</p><div class="stack">{state.boxes.map((entry) => <button type="button" class="boxrow" key={entry.id} aria-pressed={entry.id === state.box} onClick={async () => { await run(() => api("/settings", "PUT", { box: entry.id })); await refresh(); setChoosing(false); }}><i class={`dot${entry.online ? " on" : ""}`} /><span class="grow"><b class="display" style="font-size:20px">{entry.name}</b><br /><span class="small">{t(entry.online ? "box.online" : "box.offline")}</span></span>{entry.isNew && <span class="tag">{t("box.new")}</span>}{entry.id === state.box && <Icon name="ok" />}</button>)}</div></Dialog>}
    {error ? <div class="toast"><Alert>{error}</Alert></div> : newBoxes.length > 0 && <div class="toast"><div class="alert" role="status"><Icon name="box" size={26} /><span class="grow">{t("box.found", { name: newBoxes.map((entry) => entry.name).join(", ") })}</span><Button kind="dark" onClick={() => run(async () => { await api("/boxes/seen", "POST"); await refresh(); })}>{t("ok")}</Button></div></div>}
  </>;
}

/** Without a choice, or if the source was switched off meanwhile, the first one that is set up. */
function AddPage({ kind, rest, ...props }: PageProps & { kind: string; rest: string[] }) {
  const kinds = available(props.state), on = kinds.find((entry) => entry === kind) ?? kinds[0];
  return on === "live" ? <AddLive {...props} /> : on === "own" ? <AddOwn {...props} /> : on === "ard" ? <AddArd {...props} /> : on === "music" ? <AddMusic {...props} rest={rest} /> : on === "mixtape" ? <MixtapePage {...props} rest={rest} /> : <Add {...props} />;
}

function Start({ run, refresh, error }: PageProps & { error: string }) {
  const [url, setUrl] = useState("http://"), [boxes, setBoxes] = useState<{ id: string; name: string; online: boolean }[] | null>(null), [busy, setBusy] = useState(false);
  const connect = async () => { setBusy(true); await run(async () => setBoxes((await api("/check", "POST", { url })).boxes)); setBusy(false); };
  const finish = () => run(async () => { await api("/settings", "PUT", { teddycloudUrl: url }); await api("/boxes/seen", "POST"); go("/"); await refresh(); });
  return <main class="stage"><div class="bubble down"><h1>{t("start.title")}</h1><p>{t("start.text")}</p></div><div class="figure"><Gator mood="hello" /></div>
    <Panel><form class="stack" onSubmit={(event) => { event.preventDefault(); void connect(); }}><Field label={t("start.address")} type="url" value={url} onInput={(value) => { setUrl(value); setBoxes(null); }} /><p class="small muted">{t("start.addressHint")}</p>{error && <Alert>{error}</Alert>}{!boxes && <Button submit disabled={busy}>{t(busy ? "start.checking" : "start.check")}</Button>}</form>
      {boxes && <><p class="status ok" role="status"><Icon name="ok" size={20} />{t("start.found", { n: boxes.length })}</p><hr /><h2 style="margin-bottom:10px">{t("start.boxes")}</h2><ul class="list">{boxes.map((box) => <li class="row" key={box.id} style="min-height:56px"><Icon name="box" size={30} /><span class="grow"><b>{box.name}</b></span><i class={`dot${box.online ? " on" : ""}`} /></li>)}</ul><p class="small muted" style="margin:12px 0 20px">{t(boxes.length ? "start.boxesHint" : "start.noBoxes")}</p><Button full onClick={finish}>{t("start.go")}</Button></>}</Panel></main>;
}

function Login({ onDone }: { onDone: () => Promise<void> }) {
  const [password, setPassword] = useState(""), [error, setError] = useState("");
  return <main style="max-width:560px"><Say title={t("login.title")} text={t("login.text")} /><Panel><form class="stack" onSubmit={async (event) => { event.preventDefault(); try { await api("/login", "POST", { password }); await onDone(); } catch (problem) { setError(errorText((problem as Error).message)); } }}><Field label={t("login.password")} type="password" value={password} onInput={setPassword} />{error && <Alert>{error}</Alert>}<Button submit full>{t("login.go")}</Button></form></Panel></main>;
}

render(<App />, document.getElementById("app")!);
