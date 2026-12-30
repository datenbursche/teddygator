/** What a stranger runs into while setting up: wrong addresses, wrong keys, a folder that cannot be written. Every answer has to say what to check. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import details from "../package.json";
import de from "../src/web/locales/de.json";
import en from "../src/web/locales/en.json";
import { createApp } from "../src/server/app.ts";
import { Ard } from "../src/server/ard.ts";
import { directoryServers } from "../src/server/live.ts";
import { serve, StartError } from "../src/server/main.ts";
import { SourceError } from "../src/server/sources.ts";
import { Store } from "../src/server/store.ts";
import { nameTheSetting, UNSURE_LOOKS } from "../src/web/hints.ts";
import { fakeArd, fakeCloud, fakeNavidrome, fakeShelf, PASSWORD, TOKEN, type FakeBook } from "./fakes.ts";

const BOX = "AAAA00000001";
const episode = (n: number): FakeBook => ({ id: `kork-${n}`, title: `Folge ${String(n).padStart(2, "0")}: Abenteuer ${n}`, author: "Kapitän Kork", cover: "x", chapters: [["Das Riff", 60], ["Der Sturm", 90]] });
/** Something else that lives in the network: it answers, but it is none of the services. */
const stranger = (answer: () => Response | Promise<Response>) => { const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: answer }); return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }; };
/** Nobody listens on this port. */
const CLOSED = "http://127.0.0.1:1";

describe("setting up", () => {
  let cloud: ReturnType<typeof fakeCloud>, shelf: ReturnType<typeof fakeShelf>, music: ReturnType<typeof fakeNavidrome>, ard: ReturnType<typeof fakeArd>, dir: string, app: ReturnType<typeof createApp>, others: { stop: () => void }[] = [];
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.fetch(new Request(`http://tg.test${path}`, { method, headers: { "x-teddygator": "1" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, type: response.headers.get("content-type"), body: (await response.json().catch(() => null)) as any };
  };
  const webPage = () => { const other = stranger(() => new Response("<html>Hello</html>", { status: 404, headers: { "Content-Type": "text/html" } })); others.push(other); return other.url; };
  const silent = () => { const other = stranger(() => new Promise<Response>(() => {})); others.push(other); return other.url; };
  const make = (settings: Partial<ReturnType<Store["settings"]>> = {}, options: Partial<Parameters<typeof createApp>[0]> = {}) => {
    const store = new Store(join(dir, `db-${crypto.randomUUID().slice(0, 8)}.sqlite`));
    store.saveSettings({ teddycloudUrl: cloud.url, box: BOX, ...settings });
    app = createApp({ store, workDir: join(dir, "work"), assets: () => null, ardApi: ard.url, measure: async (path) => new DataView(await Bun.file(path).arrayBuffer()).getFloat64(0), ...options });
    return app;
  };

  beforeEach(async () => {
    cloud = fakeCloud(); shelf = fakeShelf([1, 2, 3].map(episode)); ard = fakeArd([]);
    music = fakeNavidrome(Array.from({ length: 6 }, (_, i) => ({ id: `A${i}`, title: `Lieder ${i}`, by: "Die Pfützen", cover: "x", songs: [["Tropfen", 60.4]] as [string, number][] })));
    cloud.state.secondsOf = (data) => (data.length < 8 ? 0 : new DataView(data.buffer).getFloat64(0));
    dir = await mkdtemp(join(tmpdir(), "tg-setup-"));
    make();
  });
  afterEach(async () => { app.covers.stop(); for (const other of [cloud, shelf, music, ard, ...others]) other.stop(); others = []; app.store.close(); await rm(dir, { recursive: true, force: true }); });

  test("Audiobookshelf: the answer tells a wrong address from a wrong key, and nothing wrong is kept", async () => {
    const save = (audiobookshelfUrl: string, audiobookshelfToken: string) => call("PUT", "/api/settings", { audiobookshelfUrl, audiobookshelfToken });
    for (const [url, key, problem] of [[CLOSED, TOKEN, "audiobookshelf-unreachable"], [shelf.url, "wrong", "audiobookshelf-rejected"], [webPage(), TOKEN, "audiobookshelf-elsewhere"]] as const) {
      expect((await save(url, key)).body.error).toBe(problem);
      expect(app.store.settings()).toMatchObject({ audiobookshelfUrl: "", audiobookshelfToken: "" });
    }
    shelf.state.download = false;
    expect((await save(shelf.url, TOKEN)).body.error).toBe("audiobookshelf-forbidden");
    expect(app.store.settings().audiobookshelfUrl).toBe("");
    shelf.state.download = true;
    expect((await save(shelf.url, TOKEN)).status).toBe(200);
    expect((await call("GET", "/api/books")).body.total).toBe(3);
  });
  test("Navidrome: the same, and a wrong password is not mistaken for a wrong address", async () => {
    const save = (navidromeUrl: string, navidromePassword: string) => call("PUT", "/api/settings", { navidromeUrl, navidromeUser: "test", navidromePassword });
    for (const [url, password, problem] of [[CLOSED, PASSWORD, "navidrome-unreachable"], [music.url, "wrong", "navidrome-rejected"], [webPage(), PASSWORD, "navidrome-elsewhere"]] as const) {
      expect((await save(url, password)).body.error).toBe(problem);
      expect(app.store.settings()).toMatchObject({ navidromeUrl: "", navidromePassword: "" });
    }
    expect((await save(music.url, PASSWORD)).status).toBe(200);
    expect((await call("GET", "/api/music")).status).toBe(200);
  });
  test("a key that may not download says so when a story is prepared, and the log has a line about it", async () => {
    make({ audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN });
    const item = (await call("POST", "/api/items", { bookId: "kork-1" })).body, log = spyOn(console, "error").mockImplementation(() => {});
    try {
      shelf.state.fileStatus = 403;
      await call("POST", `/api/items/${item.id}/prepare`); await app.library.work();
      expect(app.store.item(item.id)).toMatchObject({ state: "failed", error: "audiobookshelf-forbidden" });
      shelf.stop();
      expect((await call("GET", "/api/libraries")).body.error).toBe("audiobookshelf-unreachable");
      await call("GET", "/api/libraries");
      const lines = log.mock.calls.map((line) => String(line[0])).filter((line) => line.startsWith("GET /api/libraries: audiobookshelf did not answer"));
      // Said once, not with every question of the page.
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain(TOKEN);
    } finally { log.mockRestore(); }
  });
  test("every way a source can fail has a sentence in both languages that says what to do", () => {
    for (const source of ["audiobookshelf", "navidrome"]) for (const kind of ["", "-unreachable", "-rejected", "-forbidden", "-elsewhere"]) for (const texts of [de, en] as Record<string, string>[]) expect(texts[`err.${source}${kind}`]?.length ?? 0).toBeGreaterThan(40);
    for (const key of ["err.ard-unreachable", "err.radio-unreachable", "err.check-unreachable", "err.check-elsewhere", "err.broken", "err.too-long"]) for (const texts of [de, en] as Record<string, string>[]) expect(texts[key]?.length ?? 0).toBeGreaterThan(30);
    expect(new SourceError("ard", "x", undefined, true).shown).toBe("ard-unreachable");
    expect(new SourceError("ard", "x", 403).shown).toBe("ard");
    expect(new SourceError("own", "x", undefined, true).shown).toBe("own");
  });

  test("the first contact with TeddyCloud blames the address, not a busy box", async () => {
    const check = async (url: string) => (await call("POST", "/api/check", { url })).body;
    const jsonOnly = stranger(() => Response.json({ hello: "world" })); others.push(jsonOnly);
    expect((await check(CLOSED)).error).toBe("check-unreachable");
    expect((await check(webPage())).error).toBe("check-elsewhere");
    expect((await check(`${cloud.url}/web`)).error).toBe("check-elsewhere");
    // Something that answers with JSON is not a TeddyCloud without boxes.
    expect((await check(jsonOnly.url)).error).toBe("check-elsewhere");
    expect((await check(cloud.url)).boxes).toHaveLength(2);
    const began = Date.now();
    expect((await check(silent())).error).toBe("check-unreachable");
    expect(Date.now() - began).toBeLessThan(7_000);
  }, 12_000);
  test("the page gets its state quickly while TeddyCloud says nothing", async () => {
    make({ teddycloudUrl: silent() });
    const began = Date.now(), { body } = await call("GET", "/api/state");
    expect(body).toMatchObject({ connection: "unreachable", boxes: [] });
    expect(Date.now() - began).toBeLessThan(4_000);
  }, 8_000);
  test("the chip page names the TeddyCloud setting once waiting has not helped", () => {
    expect([nameTheSetting(0), nameTheSetting(UNSURE_LOOKS - 1), nameTheSetting(UNSURE_LOOKS)]).toEqual([false, false, true]);
    for (const texts of [de, en] as Record<string, string>[]) { expect(texts["map.unsureSetting"]).toContain("Dump rUID/auth"); expect(texts["map.unsureSetting"]).toContain("Expert"); }
  });

  test("the running version is told to whoever asks", async () => {
    expect((await call("GET", "/api/health")).body).toEqual({ ok: true, version: details.version });
    expect((await call("GET", "/api/state")).body.version).toBe(details.version);
  });
  test("a data folder that cannot be written is said in a sentence with the way out", async () => {
    const locked = join(dir, "locked");
    await Bun.write(join(locked, "keep"), ""); await chmod(locked, 0o555);
    try {
      const problem = await serve({ port: 0, dataDir: locked, env: {} }).then((running) => { running.stop(); return null; }, (error) => error);
      expect(problem).toBeInstanceOf(StartError);
      expect(problem.message).toContain(locked);
      expect(problem.message).toMatch(/chown -R \d+:\d+/);
    } finally { await chmod(locked, 0o755); }
  });

  test("a picture in a folder with umlauts is shown, and nothing leads out of the library", async () => {
    cloud.state.files.set("Hörspiele/Bär (1).png", { data: new Uint8Array([1, 2, 3]), seconds: 0, tracks: 0 });
    const picture = await app.fetch(new Request(`http://tg.test/api/picture?path=${encodeURIComponent("/library/Hörspiele/Bär (1).png")}`));
    expect([picture.status, picture.headers.get("content-type"), (await picture.bytes()).length]).toEqual([200, "image/png", 3]);
    for (const path of ["/library/../config/a.png", "/library/a/../../b.png", "/content/a.png", "/library/a.txt"]) expect((await call("GET", `/api/picture?path=${encodeURIComponent(path)}`)).status).toBe(404);
  });
  test("what is written for the box follows the language of the person, also with \"like the device\"", async () => {
    make({ audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN });
    const prepared = async (n: number) => {
      await call("POST", "/api/series", { name: `Kork ${n}`, rule: { kind: "search", value: `Abenteuer ${n}` }, perChip: 1, auto: false, take: "all" });
      const item = app.store.items().find((entry) => entry.parts[0]?.bookId === `kork-${n}`)!;
      await call("POST", `/api/items/${item.id}/prepare`); await app.library.work();
      return cloud.state.custom.find((tonie) => tonie.model === app.store.item(item.id)!.model);
    };
    expect(app.store.settings().language).toBe("auto");
    expect(await prepared(1)).toMatchObject({ episodes: "Folge 01", language: "de-de" });
    expect((await call("PUT", "/api/settings", { spoken: "en" })).body.spoken).toBe("en");
    expect(await prepared(2)).toMatchObject({ episodes: "Episode 02", language: "en-us" });
    await call("PUT", "/api/settings", { language: "de" });
    expect(await prepared(3)).toMatchObject({ episodes: "Folge 03", language: "de-de" });
  });

  test("a cover is kept in few sizes, and only the latest additions are fetched ahead", async () => {
    make({ audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN, navidromeUrl: music.url, navidromeUser: "test", navidromePassword: PASSWORD }, { coverDir: join(dir, "covers"), coversAhead: 2 });
    shelf.books[0]!.cover = new Uint8Array([137, 80, 78, 71]);
    for (const width of [400, 450, 520, 600]) expect((await app.fetch(new Request(`http://tg.test/api/cover/kork-1?width=${width}`))).status).toBe(200);
    expect(shelf.state.covers).toBe(1);
    expect(await readdir(join(dir, "covers"))).toHaveLength(1);
    // Three audiobooks and six albums can be added, two of each are fetched before anybody looks.
    expect(await app.warmCovers()).toBe(4);
  });
  test("the addresses of ARD pictures do not pile up without end", async () => {
    const many = fakeArd(Array.from({ length: 20 }, (_, show) => ({ id: String(100 + show), title: `Sendung ${show}`, cover: "x", episodes: Array.from({ length: 190 }, (_, i) => ({ id: `${show}000${i}`, title: `Nacht ${i}`, seconds: 100, at: Date.now() - (i + 1) * 86_400_000 })) })));
    others.push(many);
    const source = new Ard(() => true, many.url);
    for (let show = 0; show < 20; show++) await source.episodes({ kind: "programme", value: String(100 + show) });
    expect((source as unknown as { pictures: Map<string, string> }).pictures.size).toBe(3000);
    // What was asked for last is still known and needs no further question.
    const asked = many.state.asked;
    expect((await source.cover("ard-190000")).status).toBe(200);
    expect(many.state.asked).toBe(asked + 1);
  });
  test("the command for a forgotten password in the instructions opens the door and touches nothing else", async () => {
    const guide = await Bun.file(join(import.meta.dir, "../docs/DEPLOY.md")).text(), command = guide.match(/bun -e '([^']+)'/)?.[1];
    expect(command).toContain("passwordHash");
    const data = join(dir, "data"), path = join(data, "teddygator.sqlite");
    await Bun.write(join(data, "keep"), "");
    const store = new Store(path);
    store.saveSettings({ passwordHash: await Bun.password.hash("forgotten"), teddycloudUrl: cloud.url });
    store.close();
    expect(await Bun.spawn([process.execPath, "-e", command!], { env: { ...process.env, DATA_DIR: data }, stderr: "inherit" }).exited).toBe(0);
    const after = new Store(path);
    try { expect(after.settings()).toMatchObject({ passwordHash: "", teddycloudUrl: cloud.url }); } finally { after.close(); }
    // The address in the instructions is the one of the real file.
    expect(await Bun.file(join(import.meta.dir, "../src/server/main.ts")).text()).toContain('join(options.dataDir, "teddygator.sqlite")');
  });
  test("a new installation starts without the ARD, one from before 0.17 keeps it, and a choice stays", () => {
    const path = join(dir, "ard.sqlite"), open = (at = path, env = {}) => new Store(at, env);
    let store = open(path, { teddycloudUrl: cloud.url });
    expect(store.settings().ardOn).toBe(false);
    // Using it does not make it an old one.
    store.saveSettings({ box: BOX }); store.close();
    store = open(); expect(store.settings().ardOn).toBe(false);
    store.saveSettings({ ardOn: true }); store.close();
    store = open(); expect(store.settings().ardOn).toBe(true);
    // What a database of 0.16 looks like: used, but nobody ever touched the switch.
    (store as any).db.exec("DELETE FROM setting WHERE key = 'ardOn'"); store.close();
    store = open(); expect(store.settings().ardOn).toBe(true);
    store.saveSettings({ ardOn: false }); store.close();
    store = open(); expect(store.settings().ardOn).toBe(false); store.close();
  });
  test("only servers of the station directory itself are asked", () => {
    expect(directoryServers([{ name: "de1.api.radio-browser.info" }, { name: "DE1.api.radio-browser.info" }, { name: "fi1.api.radio-browser.info" }, { name: "evil.example" }, { name: "x.api.radio-browser.info.evil.example" }, null, "text"])).toEqual(["de1.api.radio-browser.info", "fi1.api.radio-browser.info"]);
    expect(directoryServers("nothing")).toEqual([]);
  });
});
