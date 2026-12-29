/** Endless content. The real ffmpeg turns invented sounds into the stream. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Broadcaster, findStream } from "../src/server/live.ts";
import type { Sources } from "../src/server/sources.ts";
import { Store } from "../src/server/store.ts";
import { chipId, fakeCloud, fakeNavidrome, fakeShelf, PASSWORD, TOKEN } from "./fakes.ts";

const BOX = "AAAA00000001";
let dir = "", tone: Uint8Array, long: Uint8Array;
const sound = async (seconds: number) => new Uint8Array(await new Response(Bun.spawn(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", `sine=440:d=${seconds}`, "-f", "wav", "pipe:1"], { stdout: "pipe" }).stdout).arrayBuffer());
beforeAll(async () => { [tone, long] = await Promise.all([sound(2), sound(12)]); });
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "tg-live-")); });
afterEach(() => rm(dir, { recursive: true, force: true }));
/** Listens until so many seconds have arrived, then hangs up. */
const listen = async (response: Response, seconds: number) => { const reader = response.body!.getReader(); let size = 0, first: Uint8Array | undefined; while (size < seconds * 16_000) { const { value, done } = await reader.read(); if (done) break; first ??= value; size += value.byteLength; } await reader.cancel(); return { seconds: size / 16_000, first }; };

describe("what comes next", () => {
  let store: Store, played: string[], broken: Set<string>, files: Record<string, { files: any[]; chapters: any[] }>;
  const song = (ino: string) => ({ ino, ext: "wav", size: null, seconds: 2, title: ino });
  const make = (options = {}) => {
    const source = {
      episodes: async () => Object.keys(files).map((id) => ({ id })), detail: async (id: string) => { if (!files[id]) throw new Error("gone"); return { id, title: id, ...files[id] }; },
      download: async (id: string, ino: string) => { played.push(`${id}/${ino}`); return new Response((broken.has(ino) ? new Uint8Array(500) : ino === "long" ? long : tone) as BodyInit); },
    };
    return new Broadcaster(store, { music: source, of: () => source, ofRule: () => source } as unknown as Sources, join(dir, "work"), { speed: 1e6, ...options });
  };
  const item = (live: object) => { const entry = { id: "live0001", seriesId: null, title: "x", episode: "", parts: [], state: "ready", step: "", error: "", source: "", model: "", seconds: 0, createdAt: 1, seen: true, live: { token: "t", ...live } } as any; store.saveItem(entry); return entry; };
  beforeEach(() => { store = new Store(join(dir, "db")); played = []; broken = new Set(); files = {}; });
  afterEach(() => store.close());

  test("an album plays in its order and starts over", async () => {
    files["album-1"] = { files: ["a", "b", "c"].map(song), chapters: [] };
    const heard = await listen(make().stream(item({ kind: "music", id: "album-1", shuffle: false })), 9);
    expect(played.slice(0, 5)).toEqual(["a", "b", "c", "a", "b"].map((ino) => `album-1/${ino}`));
    expect(heard.first![0]).toBe(0xff); // a bare MP3 frame, so the pieces fit together
  });
  test("shuffled music repeats nothing before every song was played, also on another evening", async () => {
    files["list-1"] = { files: [..."abcdefgh"].map(song), chapters: [] };
    const live = item({ kind: "music", id: "list-1", shuffle: true });
    for (let evening = 0; evening < 4; evening++) await listen(make().stream(live), 3);
    const first = played.slice(0, 8);
    expect(new Set(first).size).toBe(first.length);
    expect(first.length).toBeGreaterThanOrEqual(8);
  });
  test("a random story plays all its chapters, intros are left out, and new episodes join", async () => {
    const chapters = (n: number) => [["Titellied", 20], ["Kapitel 1: Nebel", 90], ["Kapitel 2: Nebel", 90], [`Insel ${n}`, 100]].map(([title, seconds], i) => ({ title, seconds, ino: `${n}-${i}`, ext: "wav", size: null }));
    files = { one: { files: chapters(1), chapters: [] }, two: { files: chapters(2), chapters: [] } };
    const live = item({ kind: "stories", rule: { kind: "series", value: "x" } });
    await listen(make().stream(live), 11);
    const got = played.slice(0, 6).map((entry) => entry.split("/")[1]!);
    expect([...got].sort()).toEqual(["1-1", "1-2", "1-3", "2-1", "2-2", "2-3"]);
    for (const n of ["1", "2"]) expect(got.indexOf(`${n}-2`)).toBe(got.indexOf(`${n}-1`) + 1);
    store.forgetHeard(live.id); for (const id of ["one", "two"]) store.addHeard(live.id, id);
    files.three = { files: chapters(3), chapters: [] }; played = [];
    await listen(make().stream(live), 1);
    expect(played[0]).toStartWith("three/3-");
  });
  test("a chapter inside one long file is cut out", async () => {
    files = { book: { files: [song("long")], chapters: [{ title: "Eins", start: 0, end: 4, seconds: 4 }, { title: "Zwei", start: 4, end: 12, seconds: 8 }] } };
    const live = item({ kind: "stories", rule: { kind: "series", value: "x" } });
    expect((await listen(make().stream(live), 11)).seconds).toBeGreaterThan(10);
    expect(played.length).toBeLessThanOrEqual(3);
  });
  test("a broken file is skipped, and when nothing works the stream ends by itself", async () => {
    files["album-1"] = { files: ["a", "b", "c"].map(song), chapters: [] }; broken = new Set(["b"]);
    expect((await listen(make().stream(item({ kind: "music", id: "album-1", shuffle: false })), 5)).seconds).toBeGreaterThan(4);
    broken = new Set(["a", "b", "c"]);
    expect((await listen(make().stream(item({ kind: "music", id: "album-1", shuffle: true })), 5)).seconds).toBe(0);
    files = { gone: null as any };
    expect((await listen(make().stream(item({ kind: "stories", rule: { kind: "series", value: "x" } })), 5)).seconds).toBe(0);
  });
  test("it is sent about as fast as it is heard, and hanging up leaves nothing behind", async () => {
    files["album-1"] = { files: [song("long")], chapters: [] };
    const caster = make({ speed: 1, ahead: 3, max: 1 }), live = item({ kind: "music", id: "album-1", shuffle: false }), began = Date.now(), response = caster.stream(live);
    expect(() => caster.stream(live)).toThrow("too-many-listeners");
    await listen(response, 5);
    // Five seconds, less three sent ahead and the piece of one second that arrives as a whole.
    expect(Date.now() - began).toBeGreaterThan(900);
    expect(Date.now() - began).toBeLessThan(4000);
    for (let i = 0; i < 60 && (caster.listening || (await readdir(join(dir, "work"))).length); i++) await Bun.sleep(50);
    expect(caster.listening).toBe(0);
    expect(await readdir(join(dir, "work"))).toEqual([]);
  });
  test("over a real connection: hanging up stops the work and the server lives on", async () => {
    files["album-1"] = { files: [song("long")], chapters: [] };
    const caster = make({ speed: 1, ahead: 2 }), live = item({ kind: "music", id: "album-1", shuffle: false }), server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: (request) => caster.stream(live, request.signal) });
    try {
      for (let n = 0; n < 3; n++) {
        const stop = new AbortController(), response = await fetch(server.url, { signal: stop.signal });
        expect((await response.body!.getReader().read()).value!.length).toBeGreaterThan(0);
        expect(caster.listening).toBe(1);
        stop.abort();
        for (let i = 0; i < 100 && (caster.listening || (await readdir(join(dir, "work"))).length); i++) await Bun.sleep(50);
        expect(caster.listening).toBe(0);
        expect(await readdir(join(dir, "work"))).toEqual([]);
      }
    } finally { server.stop(true); }
  });
});

describe("live over the interface", () => {
  let radio: ReturnType<typeof Bun.serve>, cloud: ReturnType<typeof fakeCloud>, music: ReturnType<typeof fakeNavidrome>, shelf: ReturnType<typeof fakeShelf>, app: ReturnType<typeof createApp>, asked = "";
  const at = (path: string) => `http://127.0.0.1:${radio.port}${path}`;
  beforeAll(() => {
    radio = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
      const { pathname, search } = new URL(request.url), text = (body: string, type: string) => new Response(body, { headers: { "Content-Type": type } });
      if (pathname === "/ok.mp3") return new Response(tone as BodyInit, { headers: { "Content-Type": "audio/mpeg" } });
      if (pathname === "/list.m3u") return text(`#EXTM3U\n#EXTINF:-1,x\n${at("/ok.mp3")}\n`, "audio/x-mpegurl");
      if (pathname === "/list.pls") return text(`[playlist]\nFile1=${at("/list.m3u")}\n`, "audio/x-scpls");
      if (pathname === "/loop.m3u") return text(at("/loop.m3u"), "audio/x-mpegurl");
      if (pathname === "/hls.m3u8") return text("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6,\nhttp://x/1.ts", "application/vnd.apple.mpegurl");
      if (pathname === "/page") return text("<h1>x</h1>", "text/html");
      if (pathname === "/json/stations/search") { asked = search; return Response.json([{ stationuuid: "1", name: " Funk ", url_resolved: at("/ok.mp3"), codec: "MP3", bitrate: 128, countrycode: "DE" }, { stationuuid: "2", name: "Doppelt", url_resolved: at("/ok.mp3") }, { stationuuid: "3", name: "Böse", url_resolved: "javascript:alert(1)" }, { stationuuid: "4", name: "Stücke", url_resolved: at("/hls.m3u8"), hls: 1 }, null]); }
      return new Response("no", { status: 404 });
    } });
  });
  afterAll(() => radio.stop(true));
  const start = (liveChips = false) => {
    app = createApp({ store: new Store(join(dir, `db-${liveChips}`)), workDir: join(dir, "work"), radioApi: at(""), liveChips, publicUrl: "http://gator.test:1/", live: { speed: 1e6 }, assets: () => null });
    app.store.saveSettings({ teddycloudUrl: cloud.url, audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN, navidromeUrl: music.url, navidromeUser: "x", navidromePassword: PASSWORD, box: BOX });
  };
  beforeEach(() => {
    const cover = new Uint8Array([137, 80, 78, 71]);
    cloud = fakeCloud(); music = fakeNavidrome([{ id: "al", title: "Lieder", by: "x", cover, songs: [["Eins", 60], ["Zwei", 70]] }]);
    shelf = fakeShelf([{ id: "kork-1", title: "Folge 1", author: "a", series: "Kork", cover, chapters: [["Kapitel 1: x", 100]], addedAt: 1 } as any]);
    start();
  });
  afterEach(() => { app.broadcaster.stop(); app.store.close(); cloud.stop(); music.stop(); shelf.stop(); });
  const call = async (method: string, path: string, body?: object) => { const response = await app.fetch(new Request(`http://tg.test${path}`, { method, headers: { "x-teddygator": "1" }, body: body && JSON.stringify(body) })); return { status: response.status, body: (await response.json().catch(() => null)) as any }; };

  test("only plain streams are taken, playlist files are followed", async () => {
    expect(await findStream(at("/list.pls"))).toBe(at("/ok.mp3"));
    for (const path of ["/hls.m3u8", "/page", "/none", "/loop.m3u"]) expect(findStream(at(path))).rejects.toThrow();
    expect(findStream("file:///etc/passwd")).rejects.toThrow();
  });
  test("the list of stations keeps only what can be played", async () => {
    expect((await call("GET", "/api/stations?q=funk")).body).toEqual([{ id: "1", name: "Funk", url: at("/ok.mp3"), country: "DE", detail: "MP3, 128 kbit/s" }]);
    expect(asked).toContain("name=funk");
    await call("GET", "/api/stations"); expect(asked).toContain("tag=kinder");
  });
  test("station, music and stories come to the shelf ready, and can be heard with their address only", async () => {
    const station = await call("POST", "/api/live", { kind: "station", name: "Funk", url: at("/list.m3u") });
    expect(station).toMatchObject({ status: 201, body: { state: "ready", parts: [], live: { kind: "station", url: at("/ok.mp3") } } });
    expect((await call("POST", "/api/live", { kind: "music", name: "Lieder", id: "album-al" })).body).toMatchObject({ cover: "album-al", live: { shuffle: true } });
    expect((await call("POST", "/api/live", { kind: "stories", name: "Kork", rule: { kind: "series", value: "Kork" } })).body).toMatchObject({ cover: "kork-1" });
    expect((await call("POST", "/api/live", { kind: "stories", name: "x", rule: { kind: "series", value: "Niemand" } })).body.error).toBe("live-empty");
    expect((await call("POST", "/api/live", { kind: "station", name: "x", url: at("/page") })).body.error).toBe("no-stream");
    await call("PUT", "/api/settings", { password: "correct horse" });
    const outside = (path: string) => app.fetch(new Request(`http://tg.test${path}`));
    const heard = await outside(`/live/${station.body.live.token}.mp3`);
    expect([heard.status, heard.headers.get("content-type"), (await heard.bytes()).length]).toEqual([200, "audio/mpeg", tone.length]);
    expect((await outside(`/live/${"0".repeat(32)}.mp3`)).status).toBe(404);
    expect((await outside(`/api/live/${station.body.id}/listen`)).status).toBe(401);
  });
  test("no endless content gets on a chip as long as TeddyCloud crashes with it", async () => {
    const { body: item } = await call("POST", "/api/live", { kind: "music", name: "Lieder", id: "album-al" });
    expect((await call("GET", "/api/state")).body.liveChips).toBe(false);
    cloud.place(BOX, chipId(1));
    expect((await call("POST", "/api/mapping", { items: [item.id] })).body.error).toBe("live-off");
    expect(cloud.state.writes).toEqual([]);
    expect((await call("GET", `/api/labels?id=${item.id}`)).body[0]).toMatchObject({ name: "Lieder", cover: "album-al" });
  });
  test("once it is allowed, the chip gets the address, and used chips are still protected", async () => {
    app.store.close(); start(true);
    const { body: item } = await call("POST", "/api/live", { kind: "music", name: "Lieder", id: "album-al" });
    cloud.place(BOX, chipId(9), { source: "lib://alt.taf", tonie_model: "Alt" });
    await call("POST", "/api/mapping", { items: [item.id] });
    cloud.place(BOX, chipId(1));
    expect((await call("GET", "/api/mapping")).body.phase).toBe("finished");
    expect(cloud.state.chips.get(chipId(1))).toMatchObject({ source: `http://gator.test:1/live/${item.live.token}.mp3`, live: true, tonie_model: app.store.item(item.id)!.model });
    expect(cloud.state.writes).toEqual([chipId(1)]);
  });
});
