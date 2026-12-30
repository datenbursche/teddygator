/** What stands between the network and the routes: which names the service answers to, how much it reads, and how often somebody may guess the password. */
import de from "../web/locales/de.json";
import en from "../web/locales/en.json";

/** Names that only exist inside a home network. Nobody outside can make them point anywhere. */
const HOME = /(^|\.)(local|lan|home|internal|intranet|localdomain|localhost|test|home\.arpa|fritz\.box)$/;

/** The name without port, in small letters. An IPv6 address keeps its brackets. */
export function hostName(header: string | null): string {
  const host = (header ?? "").split(",")[0]!.trim().toLowerCase();
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d+$/, "").replace(/\.$/, "");
}

/**
 * A website somewhere else can let its own name point to an address in the home network. The browser then takes this service for that website
 * and lets it do everything. Such a name is always a public one, so only addresses, names of the home network and names somebody has listed are answered.
 */
export function hostAllowed(host: string, listed: string[]): boolean {
  if (!host) return false;
  if (listed.includes("*") || listed.includes(host)) return true;
  if (host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return !host.includes(".") || HOME.test(host);
}

/** The names of `PUBLIC_URL` and `ALLOWED_HOSTS`, as they are compared. */
export function listedHosts(publicUrl: string | undefined, allowed: string | undefined): string[] {
  const list = (allowed ?? "").split(/[\s,]+/).filter(Boolean).map((entry) => (entry === "*" ? entry : hostName(entry.replace(/^\w+:\/\//, "").split("/")[0]!)));
  try { if (publicUrl) list.push(hostName(new URL(publicUrl).host)); } catch { /* not an address, so it names nothing */ }
  return list;
}

const escape = (text: string) => text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
/** Says in plain words why nothing is shown, and which setting changes that. */
export function unknownHost(host: string, api: boolean, language: string | null): Response {
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (api) return Response.json({ error: "unknown-host", host, hint: `Set ALLOWED_HOSTS=${host}, or protect TeddyGator with a password.` }, { status: 403, headers });
  const texts: Record<string, string> = /^de\b/i.test(language ?? "") ? de : en, fill = (key: string) => escape(texts[key]!).replaceAll("{host}", `<b>${escape(host)}</b>`).replaceAll("{setting}", `<code>ALLOWED_HOSTS=${escape(host)}</code>`);
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TeddyGator</title><body style="font:18px/1.5 system-ui,sans-serif;max-width:34em;margin:12vh auto;padding:0 24px"><h1 style="font-size:1.5em">${fill("host.title")}</h1><p>${fill("host.text")}</p><p>${fill("host.how")}</p>`, { status: 403, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

export class TooLarge extends Error {}
/** Reads JSON, but never more than `max` bytes of it: whoever is not signed in yet could fill the memory otherwise. */
export async function readJson(request: Request, max: number): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > max) throw new TooLarge();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    if ((size += chunk.byteLength) > max) throw new TooLarge();
    parts.push(chunk);
  }
  return JSON.parse(await new Blob(parts as BlobPart[]).text());
}

/**
 * Wrong passwords are counted for each sender, so one device that guesses does not lock out everybody else.
 * Behind a reverse proxy all share one address. There the name the proxy passes on tells them apart, and because anybody can make that up,
 * the address itself has a limit of its own.
 */
export class Attempts {
  private seen = new Map<string, { count: number; since: number; lockedUntil: number }>();
  constructor(private each = 5, private perAddress = 20, private windowMs = 60_000) {}

  private entry(key: string, limit: number) {
    const now = Date.now();
    if (this.seen.size > 5_000) for (const [name, entry] of this.seen) if (entry.lockedUntil < now && now - entry.since > this.windowMs) this.seen.delete(name);
    let entry = this.seen.get(key);
    if (!entry || (entry.lockedUntil < now && now - entry.since > this.windowMs)) this.seen.set(key, (entry = { count: 0, since: now, lockedUntil: 0 }));
    return { entry, limit };
  }
  /** Counts a try before the slow comparison, so many at once do not slip through. False: this sender has to wait. */
  begin(address: string, forwarded: string | null): boolean {
    const now = Date.now(), whole = forwarded ? this.entry(address, this.perAddress) : null;
    // Asked first: made-up senders behind a locked address are not even remembered.
    if (whole && whole.entry.lockedUntil > now) return false;
    const sender = this.entry(`${address} ${(forwarded ?? "").split(",")[0]!.trim().slice(0, 64)}`, this.each), keys = whole ? [sender, whole] : [sender];
    if (keys.some(({ entry }) => entry.lockedUntil > now)) return false;
    for (const { entry, limit } of keys) if (++entry.count >= limit) { entry.count = 0; entry.since = now; entry.lockedUntil = now + this.windowMs; }
    return true;
  }
  /** The right password clears the count of this sender. */
  passed(address: string, forwarded: string | null): void {
    this.seen.delete(`${address} ${(forwarded ?? "").split(",")[0]!.trim().slice(0, 64)}`);
  }
}
