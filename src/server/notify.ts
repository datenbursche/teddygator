/** Tells somebody outside when updating has failed for more than a day. One message per trouble, and none when it is over. */
import de from "../web/locales/de.json";
import en from "../web/locales/en.json";
import { nameOf } from "./stories.ts";
import type { Settings, Store } from "./store.ts";

export const NOTIFY_KINDS = ["homeassistant", "ntfy", "webhook"] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];
/** Where messages go. `target` is the notify action of Home Assistant, e.g. "mobile_app_phone". */
export interface Channel { kind: NotifyKind; url: string; token: string; target: string }
export interface Message { event: "test" | "update-failing"; title: string; message: string; /** Page to open with a tap. */ url: string }
export class NotifyError extends Error { constructor(public code: "notify-unreachable" | "notify-refused" | "notify-failed") { super(code); } }

const AFTER_MS = 24 * 3_600_000;

/** Neither address nor key ever reach the log: with a webhook the address itself is the secret. A redirect could carry the key elsewhere. */
async function ask(url: string, token: string, body?: unknown): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { method: body === undefined ? "GET" : "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new NotifyError("notify-unreachable"); }
  if (response.status === 401 || response.status === 403) throw new NotifyError("notify-refused");
  if (!response.ok) throw new NotifyError("notify-failed");
  return response;
}

export async function send({ kind, url, token, target }: Channel, { event, title, message, url: page }: Message): Promise<void> {
  if (kind === "homeassistant") await ask(`${url}/api/services/notify/${encodeURIComponent(target)}`, token, { title, message, data: { /* iPhone */ url: page, /* Android */ clickAction: page } });
  else if (kind === "ntfy") {
    // JSON goes to the server itself, with the topic inside. That way titles may hold any letter.
    const at = url.lastIndexOf("/");
    await ask(url.slice(0, at) || url, token, { topic: decodeURIComponent(url.slice(at + 1)), title, message, click: page });
  } else await ask(url, token, { event, title, message, url: page });
}

/** Everything Home Assistant can send messages with, phones first. */
export async function targets(url: string, token: string): Promise<string[]> {
  const list = await (await ask(`${url}/api/services`, token)).json().catch(() => null) as { domain: string; services: Record<string, unknown> }[] | null;
  if (!Array.isArray(list)) throw new NotifyError("notify-failed");
  // "send_message" needs an entity on top of it.
  const names = Object.keys(list.find((entry) => entry.domain === "notify")?.services ?? {}).filter((name) => name !== "send_message"), phone = (name: string) => Number(!name.startsWith("mobile_app_"));
  return names.sort((a, b) => phone(a) - phone(b) || a.localeCompare(b));
}

export const channelOf = (settings: Settings): Channel | null => (settings.notifyKind ? { kind: settings.notifyKind as NotifyKind, url: settings.notifyUrl, token: settings.notifyToken, target: settings.notifyTarget } : null);

export class Notices {
  constructor(private store: Store) {}
  private text(key: string, values: Record<string, string | number> = {}): string {
    const { language, notifyLanguage } = this.store.settings(), texts = ((language === "auto" ? notifyLanguage : language) === "de" ? de : en) as Record<string, string>;
    return (texts[key] ?? "").replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
  }
  test = (channel: Channel, page: string) => send(channel, { event: "test", title: this.text("notify.testTitle"), message: this.text("notify.testText"), url: `${page}/` });

  /** Called with every look for new episodes. Whatever could not be sent is tried again with the next one. */
  async check(now = Date.now()): Promise<boolean> {
    const settings = this.store.settings(), channel = channelOf(settings), items = this.store.items();
    if (!channel) return false;
    const stuck = this.store.series().flatMap((series) => {
      const item = items.find((entry) => entry.seriesId === series.id);
      // A try that is under way may still succeed.
      if (!series.newest || !item || item.state === "queued" || item.state === "preparing") return [];
      const trouble = series.auto && series.trouble && now - series.trouble.since >= AFTER_MS ? series.trouble : null, behind = !!item.behind && !!item.behindSince && now - item.behindSince >= AFTER_MS;
      return trouble || behind ? [{ series, item, trouble, behind, told: (!trouble || !!trouble.told) && (!behind || !!item.behindTold) }] : [];
    });
    if (stuck.every((entry) => entry.told)) return false;
    const [first] = stuck, one = stuck.length === 1, names = stuck.map((entry) => nameOf(entry.item)).join(", ");
    const why = one ? this.text(first!.trouble ? `err.${first!.trouble.code}` : "notify.behind") || this.text("err.unknown") : names;
    await send(channel, {
      event: "update-failing", url: `${settings.notifyPage}/${one ? `#/item/${first!.item.id}` : ""}`,
      title: this.text(one ? "notify.title.one" : "notify.title.other", { name: names, n: stuck.length }), message: this.text(one ? "notify.text.one" : "notify.text.other", { why }),
    });
    for (const { series, item, trouble, behind } of stuck) {
      // Only the very trouble that was reported, there may be another one by now.
      const nowSeries = this.store.series().find((entry) => entry.id === series.id), nowItem = this.store.item(item.id);
      if (trouble && nowSeries?.trouble?.since === trouble.since) this.store.saveSeries({ ...nowSeries, trouble: { ...nowSeries.trouble, told: true } });
      if (behind && nowItem?.behindSince === item.behindSince) this.store.saveItem({ ...nowItem!, behindTold: true });
    }
    return true;
  }
}
