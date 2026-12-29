/** Settings: where to write when updating has failed for more than a day. */
import { useState } from "preact/hooks";
import type { NotifyKind } from "../server/notify.ts";
import { api } from "./api.ts";
import { t } from "./i18n.ts";
import type { PageProps } from "./pages.tsx";
import { Button, Field, Icon, Panel, Pill } from "./ui.tsx";

const EXAMPLE: Record<NotifyKind, string> = { homeassistant: "http://homeassistant.local:8123", ntfy: "https://ntfy.sh/…", webhook: "https://…" };
/** "mobile_app_annas_phone" is how Home Assistant calls "annas phone". */
const deviceName = (target: string) => target.replace(/^mobile_app_/, "").replaceAll("_", " ");

export function NotifySettings({ state, run, refresh }: PageProps) {
  const { settings } = state, [open, setOpen] = useState(!settings.notifyKind), [kind, setKind] = useState<NotifyKind>(settings.notifyKind || "homeassistant"), [url, setUrl] = useState(settings.notifyUrl), [token, setToken] = useState(""), [found, setFound] = useState<string[] | null>(null), [target, setTarget] = useState(settings.notifyTarget), [busy, setBusy] = useState(false), [sent, setSent] = useState(false);
  const home = kind === "homeassistant", stored = settings.hasNotifyToken && settings.notifyKind === kind && settings.notifyUrl === url.trim().replace(/\/+$/, "");
  const work = async (what: () => Promise<unknown>) => { setBusy(true); setSent(false); await run(what); setBusy(false); };
  const find = () => work(async () => { const list = await api<string[]>("/notify/targets", "POST", { url, token }); setFound(list); setTarget(list.includes(target) ? target : list[0] ?? ""); });
  const save = () => work(async () => { await api("/notify", "PUT", { kind, url, token, target, page: location.origin + location.pathname, language: document.documentElement.lang }); await refresh(); setToken(""); setFound(null); setOpen(false); setSent(true); });
  const choose = (next: NotifyKind) => { setKind(next); setUrl(next === settings.notifyKind ? settings.notifyUrl : ""); setToken(""); setFound(null); setSent(false); };
  const off = () => work(async () => { await api("/notify", "DELETE"); await refresh(); setUrl(""); setTarget(""); setFound(null); setOpen(true); });
  return <Panel title={t("notify.name")}><p class="small muted" style="margin-bottom:16px">{t("notify.text")}</p>
    {!open ? <div class="stack"><p class="status ok"><Icon name="ok" size={20} />{t("notify.on", { name: t(`notify.${kind}`) + (home ? ` (${deviceName(target)})` : "") })}</p>{sent && <p class="small" role="status">{t("notify.sent")}</p>}<Button kind="line" onClick={() => { setOpen(true); setSent(false); }}>{t("notify.change")}</Button><Button kind="line" disabled={busy} onClick={off}>{t("notify.off")}</Button></div>
      : <form class="stack" onSubmit={(event) => { event.preventDefault(); void (home && !found ? find() : save()); }}>
        <div><h3 style="margin-bottom:8px">{t("notify.how")}</h3><div class="wrap" role="group" aria-label={t("notify.how")}>{(["homeassistant", "ntfy", "webhook"] as const).map((key) => <Pill key={key} on={kind === key} onClick={() => choose(key)}>{t(`notify.${key}`)}</Pill>)}</div></div>
        <Field label={t(`notify.url.${kind}`)} type="url" value={url} placeholder={EXAMPLE[kind]} onInput={(value) => { setUrl(value); setFound(null); }} />
        <Field label={t(home ? "notify.token.homeassistant" : "notify.token.other")} type="password" value={token} placeholder={stored ? t("set.keyStored") : ""} onInput={(value) => { setToken(value); setFound(null); }} />
        <p class="small muted">{t(`notify.hint.${kind}`)}</p>
        {home && found && (found.length ? <div><h3 style="margin-bottom:8px">{t("notify.target")}</h3><div class="wrap" role="group" aria-label={t("notify.target")}>{found.map((name) => <Pill key={name} on={target === name} onClick={() => setTarget(name)}>{deviceName(name)}</Pill>)}</div></div> : <p class="small">{t("notify.noTarget")}</p>)}
        <Button submit kind="line" disabled={busy || !url || (home && !token && !stored) || (home && !!found && !target)}>{t(home && !found ? "notify.find" : "notify.save")}</Button>{settings.notifyKind && <Button kind="line" onClick={() => { choose(settings.notifyKind as NotifyKind); setTarget(settings.notifyTarget); setOpen(false); }}>{t("cancel")}</Button>}
      </form>}</Panel>;
}
