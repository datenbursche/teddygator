import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { MappingView } from "../server/mapping.ts";
import { api, type Chip } from "./api.ts";
import { nameTheSetting } from "./hints.ts";
import { minutes, t } from "./i18n.ts";
import type { PageProps } from "./pages.tsx";
import { Button, chipPicture, Cover, Gator, go, Icon, itemCover, itemName, labelsOf, Reload, Say } from "./ui.tsx";

/** One of our own stories, or a file that was in TeddyCloud before. */
interface Story { id: string; name: string; seconds: number; cover: (width?: number) => string | null }
/** One stage for every moment of filling chips. It asks the server once per second which chip lies on the box. */
export function MappingPage({ state, run, refresh }: PageProps) {
  const [view, setView] = useState<MappingView | null | undefined>(undefined), [old, setOld] = useState<Chip | null>(null), [busy, setBusy] = useState(false), unsure = useRef(0);
  useEffect(() => {
    let live = true, looks = 0, timer: ReturnType<typeof setTimeout>;
    const look = async () => { try { const next = await api<MappingView | null>("/mapping"); if (live) { if (next?.phase === "unknown") unsure.current++; setView(next); if (++looks % 5 === 0) void refresh(); } } catch { /* the page keeps asking, the header shows the connection */ } if (live) timer = setTimeout(look, 1000); };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  // A slow answer about the chip before must not describe the one lying there now.
  useEffect(() => { let live = true; setOld(null); if (view?.phase === "used") void api<Chip[]>("/chips").then((chips) => live && setOld(chips.find((chip) => chip.ruid === view.ruid) ?? null)).catch(() => {}); return () => { live = false; }; }, [view?.phase, view?.ruid, view?.current?.source, view?.current?.model]);
  if (view === undefined) return <main />;
  if (!view) return <main><Say title={t("map.none")}><Button onClick={() => go("/")}>{t("map.toShelf")}</Button></Say></main>;

  const act = async (action: string, body?: object) => { setBusy(true); await run(async () => setView(await api(`/mapping/${action}`, "POST", { id: view.id, position: view.position, ...body }))); setBusy(false); };
  const leave = async () => { await run(() => api("/mapping", "DELETE")); await refresh(); go("/"); };
  const known = (id: string): Story | undefined => { const item = state.items.find((entry) => entry.id === id), file = view.files[id]; return item ? { id, name: itemName(item), seconds: item.seconds, cover: (width) => itemCover(item, width) } : file && { id, name: file.name || t("map.unknown"), seconds: file.seconds, cover: () => chipPicture(file.picture) }; };
  const queue = view.queue.map(known), item = queue[view.position], next = queue[view.position + 1];
  const box = state.boxes.find((entry) => entry.id === view.box), n = queue.length, asleep = view.phase === "waiting" && box && !box.online;
  const Card = ({ story }: { story?: Story }) => (story ? <div class="card"><Cover src={story.cover()} name={story.name} /><span class="grow"><b>{story.name}</b><br /><span class="small muted">{minutes(story.seconds)}</span></span></div> : null);
  const progress = n > 1 && <div class="row"><span class="dots" aria-hidden="true">{n <= 8 && queue.map((_, i) => <i key={i} class={i < view.position || (i === view.position && view.phase === "written") ? "was" : i === view.position ? "is" : ""} />)}</span><span><b class="display">{t("map.of", { i: view.position + 1, n })}</b>{next && <><br /><span class="small">{t("map.then", { name: next.name })}</span></>}</span></div>;
  const fresh = view.reload ? <div class="card reload"><b>{t("reload.title")}</b><Reload /></div> : <p class="small">{t("reload.maybe")}</p>;
  const another = <Button kind="edge" disabled={busy} onClick={() => act("next")}>{t("map.other")}</Button>;

  const scenes: Record<string, [title: string, text: string, mood: "wait" | "no" | "joy", body: ComponentChildren]> = {
    waiting: [t(asleep ? "map.asleep" : "map.title"), t(asleep ? "map.asleepText" : "map.text", { box: box?.name ?? "" }), "wait", <>{progress}<Card story={item} />{asleep ? <p>{t("map.asleepHint")}</p> : <Button kind="edge" disabled={busy} onClick={() => act("look")}>{t("map.look")}</Button>}<div class={n > 1 ? "pair" : "stack"}>{n > 1 && <Button kind="edge" disabled={busy} onClick={() => act("skip")}>{t("map.skip")}</Button>}<Button kind="edge" onClick={leave}>{t("cancel")}</Button></div></>],
    resting: [t("map.resting"), t("map.restingText"), "no", <><Card story={item} /><p>{t("map.restingHint")}</p><Button kind="dark" disabled={busy} onClick={() => act("confirm", { ruid: view.ruid })}>{t("map.take")}</Button>{another}</>],
    used: [t("map.used"), t("map.usedText"), "no", <><b class="display">{t("map.out")}</b><div class="card"><Cover src={old ? chipPicture(old.picture) : null} name={old?.series || "?"} /><span class="grow"><b>{old ? [old.series, old.episode].filter(Boolean).join(" ") || old.model || t("map.unknown") : view.current?.model || t("map.unknown")}</b></span></div><b class="display">{t("map.in")}</b><Card story={item} /><Button kind="cream" disabled={busy} onClick={() => act("next")}>{t("map.other")}</Button><Button kind="red" disabled={busy} onClick={() => act("confirm", { ruid: view.ruid })}>{t("map.overwrite")}</Button></>],
    original: [t("map.original"), t("map.originalText"), "no", <><p>{t("map.originalHint")}</p><Card story={item} /><Button kind="dark" disabled={busy} onClick={() => act("next")}>{t("map.other")}</Button><Button kind="edge" onClick={leave}>{t("cancel")}</Button></>],
    unknown: [t("map.unsure"), t("map.unsureText"), "wait", <><Card story={item} /><p>{t("map.unsureHint")}</p>{nameTheSetting(unsure.current) && <p>{t("map.unsureSetting")}</p>}{another}<Button kind="edge" onClick={leave}>{t("cancel")}</Button></>],
    written: [t("map.written"), t(view.reload ? "reload.now" : "map.writtenText"), "joy", <>{progress}<Card story={item} />{fresh}<Button kind="dark" disabled={busy} onClick={() => act("next")}>{next ? t("map.next", { name: next.name }) : t("map.toShelf")}</Button><Button kind="edge" icon="undo" disabled={busy} onClick={() => act("undo")}>{t("map.undo")}</Button></>],
    failed: [t("map.failed"), t("map.failedText"), "no", <><Card story={item} /><p>{t("map.failedHint")}</p><Button kind="dark" disabled={busy} onClick={() => act("next")}>{t("retry")}</Button><Button kind="edge" onClick={leave}>{t("later")}</Button></>],
    finished: [t(view.done.length ? "map.finished" : "map.finishedNone"), t(!view.done.length ? "map.finishedSkip" : view.reload ? "reload.now" : "map.finishedText"), "joy", <>{!!view.done.length && <div class="card" style="display:grid;gap:10px">{view.done.map((id) => { const story = known(id); return story && <span class="row" key={id}><span style="flex:none"><Cover src={story.cover()} name={story.name} /></span><b class="grow">{story.name}</b><span style="color:#a6c978"><Icon name="ok" /></span></span>; })}</div>}
      {!!view.done.length && fresh}{!!view.done.length && <Button kind="dark" icon="print" onClick={() => go(labelsOf(view.done))}>{t("shelf.labels")}</Button>}<Button kind="edge" onClick={leave}>{t("map.toShelf")}</Button>{view.canUndo && <Button kind="edge" icon="undo" disabled={busy} onClick={() => act("undo")}>{t("map.undo")}</Button>}</>],
  };
  const [title, text, mood, body] = scenes[view.phase]!;
  return <main class={`stage${view.phase === "used" ? " tight" : ""}`}><div class="bubble down" role="status" aria-live="polite"><h1>{title}</h1><p>{text}</p></div><div class="figure"><Gator mood={mood} /></div><section class="ground">{body}</section></main>;
}
