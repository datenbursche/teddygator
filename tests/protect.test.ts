/** What must hold against prepared files, hostile sources and websites elsewhere, and what keeps chips safe when something goes wrong half-way. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Attempts, hostAllowed, hostName, listedHosts } from "../src/server/guard.ts";
import { Known } from "../src/server/known.ts";
import { ffmpegMeter } from "../src/server/library.ts";
import { pieceOf } from "../src/server/listen.ts";
import { Store, type Item } from "../src/server/store.ts";
import { Mapping } from "../src/server/mapping.ts";
import { TeddyCloud, TeddyCloudError } from "../src/server/teddycloud.ts";
import { chipId, fakeArd, fakeCloud, fakeShelf, TOKEN, type FakeBook } from "./fakes.ts";

const BOX = "AAAA00000001";
const book = (id: string, title: string, extra: Partial<FakeBook> = {}): FakeBook => ({ id, title, author: "Kapitän Kork", cover: "x", chapters: [["Das Riff", 60], ["Der Sturm", 90]], ...extra });
const exists = (path: string) => Bun.file(path).exists();

describe("protection", () => {
  let cloud: ReturnType<typeof fakeCloud>, shelf: ReturnType<typeof fakeShelf>, ard: ReturnType<typeof fakeArd>, dir: string, store: Store, app: ReturnType<typeof createApp>, cookie = "";
  const options = () => ({ store, workDir: join(dir, "work"), uploadDir: join(dir, "uploads"), assets: (path: string) => (path === "/" ? new Response("page") : null), ardApi: ard.url, measure: async (path: string) => new DataView(await Bun.file(path).arrayBuffer()).getFloat64(0) });
  const call = async (method: string, path: string, body?: unknown, { host = "tg.test", headers = {} as Record<string, string>, from = "" } = {}) => {
    const request = new Request(`http://${host}${path}`, { method, headers: { "x-teddygator": "1", cookie, ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const response = await app.fetch(request, from ? { requestIP: () => ({ address: from }) } : undefined), text = await response.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* a page */ }
    return { status: response.status, headers: response.headers, body: data, text };
  };
  const settle = () => app.library.work();
  const ready = async (id: string) => { const item = (await call("POST", "/api/items", { bookId: id })).body; await call("POST", `/api/items/${item.id}/prepare`); await settle(); return store.item(item.id)!; };
  const fill = async (...items: Item[]) => (await call("POST", "/api/mapping", { items: items.map((item) => item.id) })).body;
  const tick = async () => (await call("GET", "/api/mapping")).body;
  const act = async (action: string, extra: object = {}) => { const { id, position } = (await call("GET", "/api/state")).body.mapping; return call("POST", `/api/mapping/${action}`, { id, position, ...extra }); };
  const backup = (extra: object = {}, item: object = {}) => ({
    teddygator: 1, at: 1, settings: { box: BOX, language: "de", knownBoxes: [BOX] }, series: [], mappings: [], unfinished: [],
    items: [{ id: "a1b2c3d4", seriesId: null, title: "Abenteuer", episode: "", parts: [{ bookId: "kork-1", title: "Abenteuer", stories: [{ title: "Das Riff", seconds: 60, chapters: [0], on: true }] }], state: "queued", step: "", error: "", source: "", model: "", seconds: 60, createdAt: 1, seen: true, ...item }], ...extra,
  });

  beforeEach(async () => {
    cookie = "";
    cloud = fakeCloud();
    shelf = fakeShelf([book("kork-1", "Folge 01: Abenteuer"), book("kork-2", "Folge 02: Schatz"), book("frage-a", "Feuermond", { series: "Die drei Rätsel #125" }), book("frage-b", "Angriff aus dem Nebel", { series: "Die drei Rätsel #2" })]);
    const day = 86_400_000, tale = (n: number, ago: number) => ({ id: `${n}`, title: `Nacht ${n}`, seconds: 100 + n, at: Date.now() - ago * day });
    ard = fakeArd([{ id: "77", title: "Mondmännchen", cover: "x", episodes: [tale(1, 3), tale(2, 2)] }]);
    cloud.state.secondsOf = (data) => (data.length < 8 ? 0 : new DataView(data.buffer).getFloat64(0));
    dir = await mkdtemp(join(tmpdir(), "teddygator-protect-"));
    store = new Store(join(dir, "db.sqlite"));
    store.saveSettings({ teddycloudUrl: cloud.url, audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN, box: BOX });
    app = createApp(options());
  });
  afterEach(async () => { app.covers.stop(); cloud.stop(); shelf.stop(); ard.stop(); store.close(); await rm(dir, { recursive: true, force: true }); });

  describe("a backup somebody hands in", () => {
    test("an id that leads out of the work folder deletes nothing", async () => {
      const recording = join(dir, "uploads", "abcd1234", "take.flac");
      await mkdir(join(dir, "uploads", "abcd1234"), { recursive: true }); await Bun.write(recording, "mine");
      const answer = await call("POST", "/api/backup", backup({}, { id: "../uploads" }));
      await settle();
      expect([answer.status, answer.body.error, store.items().length, await exists(recording)]).toEqual([400, "bad-backup", 0, true]);
    });
    test("a story that got such an id some other way is not prepared", async () => {
      const victim = join(dir, "victim", "keep.txt");
      await mkdir(join(dir, "victim")); await Bun.write(victim, "mine");
      store.saveItem({ ...(backup().items[0] as unknown as Item), id: "../victim" });
      await settle();
      expect([await exists(victim), store.item("../victim")!.state]).toEqual([true, "failed"]);
    });
    test("paths that point at files of others, and settings of the wrong kind, are refused as a whole", async () => {
      const bad = [
        backup({}, { old: [{ source: "lib://teddygator/../Musik/lied.taf", since: 1 }] }), backup({}, { old: [{ source: "lib://bought/figure.taf", since: 1 }] }),
        backup({}, { picture: "/library/coverart/../../content/x" }), backup({}, { picture: "/library/by/cover.jpg" }), backup({}, { seriesId: "../x" }),
        backup({ settings: { knownBoxes: "all" } }), backup({ settings: { language: 5 } }), backup({ series: [{ id: "../s", name: "x", rule: { kind: "series", value: "x" }, perChip: 1, createdAt: 1, skipped: [] }] }),
        backup({ mappings: [{ at: 1, ruid: chipId(1), box: `${BOX}&x=1`, item_id: "a", before: "{}", after: null, undone: 0 }] }),
      ];
      for (const file of bad) expect([(await call("POST", "/api/backup", file)).body.error, store.empty]).toEqual(["bad-backup", true]);
      expect((await call("GET", "/api/state")).status).toBe(200);
    });
    test("a backup of 0.16 still moves in, and the file of a run that was under way is left alone", async () => {
      cloud.state.dirs.add("teddygator"); cloud.state.files.set("teddygator/abenteuer-1a2b3c4d.taf", { data: new Uint8Array(4), seconds: 60, tracks: 1 });
      const file = backup({ unfinished: [{ path: "teddygator/abenteuer-1a2b3c4d.taf", since: 1 }], mappings: [{ at: 1, ruid: chipId(1), box: BOX, item_id: "a1b2c3d4", before: JSON.stringify({ source: "", tonie_model: "" }), after: JSON.stringify({ source: "lib://teddygator/x.taf", model: "TG x" }), undone: 0 }] },
        { state: "ready", source: "lib://teddygator/x.taf", model: "TG x", picture: "/library/coverart/x-0123456789.png", old: [{ source: "lib://teddygator/x-alt.taf", since: 1 }] });
      expect((await call("POST", "/api/backup", file)).status).toBe(200);
      await settle(); await app.library.tidy();
      expect([store.items().length, store.unfinished.all(), cloud.state.files.has("teddygator/abenteuer-1a2b3c4d.taf")]).toEqual([1, [], true]);
      expect((await call("GET", "/api/backup")).body.unfinished).toEqual([]);
    });
  });

  test("an ending made up by the source never becomes a path", async () => {
    shelf.books.push(book("evil", "Folge 09: Falle", { ext: ".a/../../../escaped.txt" }));
    const item = await ready("evil");
    expect([await exists(join(dir, "escaped.txt")), item.state]).toEqual([false, "ready"]);
  });

  describe("the name in the address", () => {
    test("a website elsewhere that points its name here reaches nothing", async () => {
      const there = { host: "attacker.example:8099" };
      expect((await call("GET", "/api/state", undefined, there)).body).toMatchObject({ error: "unknown-host", host: "attacker.example" });
      expect((await call("PUT", "/api/settings", { password: "locked you out" }, there)).status).toBe(403);
      expect((await call("POST", "/api/backup", backup(), there)).status).toBe(403);
      expect((await call("GET", "/api/state", undefined, { headers: { "x-forwarded-host": "attacker.example" } })).status).toBe(403);
      expect([store.settings().passwordHash, store.empty]).toEqual(["", true]);
    });
    test("addresses and names of the home network work as before", async () => {
      for (const host of ["192.168.1.10:8099", "localhost:8099", "nas:8099", "teddygator", "teddy.fritz.box", "tg.local:8099", "kinder.lan", "box.home.arpa", "[fd00::1]:8099"]) expect([host, (await call("GET", "/api/state", undefined, { host })).status]).toEqual([host, 200]);
      expect([hostName("NAS.Local.:80"), hostAllowed("", []), hostAllowed("evil.local.example", []), hostAllowed("192.168.1.10.example", [])]).toEqual(["nas.local", false, false, false]);
    });
    test("an own domain behind a proxy is told what helps, and works with the setting or with a password", async () => {
      const there = { host: "tonies.example.org" };
      const english = await call("GET", "/", undefined, there), german = await call("GET", "/", undefined, { ...there, headers: { "accept-language": "de-DE,de;q=0.9" } });
      expect([english.status, german.status]).toEqual([403, 403]);
      for (const page of [english, german]) expect(page.text).toContain("ALLOWED_HOSTS=tonies.example.org");
      expect([english.text.includes("password"), german.text.includes("Passwort")]).toEqual([true, true]);
      for (const allowedHosts of [listedHosts(undefined, "tonies.example.org, other.example.org"), listedHosts("https://tonies.example.org/", undefined), listedHosts(undefined, "*")]) {
        app = createApp({ ...options(), allowedHosts });
        expect([(await call("GET", "/api/state", undefined, there)).status, (await call("GET", "/", undefined, there)).status]).toEqual([200, 200]);
      }
      app = createApp(options());
      const set = await call("PUT", "/api/settings", { password: "correct horse" });
      // The session belongs to the real name alone, so a strange name gets no further than the question for the password.
      expect([(await call("GET", "/", undefined, there)).status, (await call("GET", "/api/state", undefined, there)).body.error]).toEqual([200, "login"]);
      cookie = set.headers.get("set-cookie")!.split(";")[0]!;
      expect((await call("GET", "/api/state", undefined, there)).status).toBe(200);
    });
    test("boxes and the health check come by any name", async () => {
      const there = { host: "teddygator.example.org" };
      expect((await call("GET", "/api/health", undefined, there)).status).toBe(200);
      store.saveItem({ ...(backup().items[0] as unknown as Item), state: "ready", parts: [], live: { token: "ab".repeat(16), kind: "station", url: "http://127.0.0.1:1/radio.mp3" } });
      expect((await call("HEAD", `/live/${"ab".repeat(16)}.mp3`, undefined, there)).status).toBe(200);
    });
  });

  test("the address of a webhook is its key and stays here", async () => {
    const got: string[] = [], hook = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) { got.push(new URL(request.url).pathname); return new Response("ok"); } });
    try {
      const secret = `${hook.url}hooks/secret-path-123`;
      store.saveSettings({ notifyKind: "webhook", notifyUrl: secret, notifyPage: "http://tg.test" });
      const shown = (await call("GET", "/api/state")).body.settings.notifyUrl;
      expect([shown, JSON.stringify((await call("GET", "/api/state")).body).includes("secret-path-123")]).toEqual([`${hook.url}…`, false]);
      // The page sends back what it was shown, and that means: as it is.
      expect((await call("PUT", "/api/notify", { kind: "webhook", url: shown, page: "http://tg.test" })).status).toBe(200);
      expect([got, store.settings().notifyUrl]).toEqual([["/hooks/secret-path-123"], secret]);
    } finally { hook.stop(true); }
  });

  describe("signing in", () => {
    test("nothing long is read, least of all before the password", async () => {
      const long = JSON.stringify({ password: "x".repeat(2 * 1024 * 1024) });
      expect((await call("PUT", "/api/settings", JSON.stringify({ theme: "x".repeat(2 * 1024 * 1024) }))).status).toBe(413);
      await call("PUT", "/api/settings", { password: "correct horse" });
      expect((await call("POST", "/api/login", long)).status).toBe(413);
      expect((await call("POST", "/api/login", long, { headers: { "content-length": "10" } })).status).toBe(413);
    });
    test("one device that guesses does not lock out the others", async () => {
      await call("PUT", "/api/settings", { password: "correct horse" });
      const guess = (from: string, password = "wrong", headers = {}) => call("POST", "/api/login", { password }, { from, headers });
      const answers = [];
      for (let i = 0; i < 7; i++) answers.push((await guess("10.0.5.66")).status);
      expect(answers).toEqual([401, 401, 401, 401, 401, 429, 429]);
      expect((await guess("10.0.5.20", "correct horse")).status).toBe(200);
      expect((await guess("10.0.5.66", "correct horse")).status).toBe(429);
    });
    test("behind a proxy the passed-on sender counts, and making senders up ends at a limit", () => {
      const attempts = new Attempts(), proxy = "172.18.0.2";
      for (let i = 0; i < 5; i++) expect(attempts.begin(proxy, "203.0.113.5")).toBe(true);
      expect([attempts.begin(proxy, "203.0.113.5"), attempts.begin(proxy, "10.0.5.20, 172.18.0.1")]).toEqual([false, true]);
      const made = Array.from({ length: 30 }, (_, i) => attempts.begin(proxy, `10.0.0.${i}`));
      expect([made.filter(Boolean).length, attempts.begin(proxy, "10.0.9.9")]).toEqual([14, false]);
      const remembered = (attempts as any).seen.size;
      for (let i = 0; i < 100; i++) attempts.begin(proxy, `10.1.0.${i}`);
      expect((attempts as any).seen.size).toBe(remembered);
    });
  });

  test("a playlist dressed up as an audiobook reads no other file", async () => {
    const secret = join(dir, "secret.wav"), disguised = join(dir, "book.mp3"), real = join(dir, "real.m4a");
    for (const [input, out] of [["sine=440:d=2", secret], ["sine=330:d=3", real]]) expect(await Bun.spawn(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", input!, out!]).exited).toBe(0);
    await Bun.write(disguised, "ffconcat version 1.0\nfile 'secret.wav'\n");
    expect(ffmpegMeter(disguised)).rejects.toThrow();
    expect(Math.round(await ffmpegMeter(real))).toBe(3);
  });

  describe("chips", () => {
    test("a chip that looks blank but has a sound file in its folder is asked about first", async () => {
      const item = await ready("kork-1"), ruid = chipId(1);
      await fill(item);
      cloud.state.sound.add(ruid); cloud.place(BOX, ruid);
      expect(await tick()).toMatchObject({ phase: "used", ruid });
      expect(cloud.state.writes).toEqual([]);
      expect((await act("confirm", { ruid })).body.phase).toBe("finished");
      expect(cloud.state.chips.get(ruid)!.source).toBe(item.source);
    });
    test("such a chip already lying on the box is not offered as empty", async () => {
      const item = await ready("kork-1"), ruid = chipId(1);
      cloud.state.sound.add(ruid); cloud.place(BOX, ruid);
      expect((await fill(item)).phase).toBe("waiting");
      expect((await act("look")).body.phase).toBe("used");
      expect(cloud.state.writes).toEqual([]);
    });
    test("when the answer to a write is lost, what was on the chip is still known and comes back", async () => {
      const item = await ready("kork-1"), ruid = chipId(1), old = { source: "lib://by/other.taf", tonie_model: "Other" };
      await fill(item);
      cloud.place(BOX, ruid, old);
      expect((await tick()).phase).toBe("used");
      Object.assign(cloud.state, { loseAnswer: true, blindAfterWrite: true });
      expect((await act("confirm", { ruid })).body).toMatchObject({ phase: "failed", canUndo: false });
      // TeddyCloud did it after all. The change was noted before writing, so it is not lost with the answer.
      Object.assign(cloud.state, { loseAnswer: false, blindAfterWrite: false, blind: false });
      expect(store.undoable(ruid, item.source, item.model)).toBeNumber();
      await act("next");
      expect(await tick()).toMatchObject({ phase: "finished", done: [item.id], canUndo: true });
      expect(cloud.state.writes).toEqual([ruid]);
      await act("undo");
      expect(cloud.state.chips.get(ruid)).toMatchObject(old);
    });
    describe("TeddyCloud answers too late and writes later after all", () => {
      const ruid = chipId(1), old = { source: "lib://by/other.taf", tonie_model: "Other" }, a = { id: "a", source: "lib://teddygator/a.taf", model: "TG a" }, b = { id: "b", source: "lib://teddygator/b.taf", model: "TG b" };
      const late = async (targets = [a]) => {
        const teddy = new TeddyCloud(() => cloud.url), write = teddy.writeChip.bind(teddy);
        teddy.writeChip = async () => { throw new TeddyCloudError("busy", "too late"); };
        const mapping = await Mapping.start(teddy, store, BOX, targets);
        cloud.place(BOX, ruid, old); await mapping.tick(); await mapping.confirm(ruid);
        // The chip can be read and still shows the old story.
        expect(mapping.view()).toMatchObject({ phase: "failed", canUndo: false });
        teddy.writeChip = write;
        return { mapping, arrives: () => void Object.assign(cloud.state.chips.get(ruid)!, { source: a.source, tonie_model: a.model }) };
      };
      test("before the next look", async () => {
        const { mapping, arrives } = await late();
        arrives(); await mapping.next(); await mapping.tick();
        expect(mapping.view()).toMatchObject({ phase: "finished", canUndo: true });
        await mapping.undo();
        expect(cloud.state.chips.get(ruid)).toMatchObject(old);
      });
      test("between the look and the yes", async () => {
        const { mapping, arrives } = await late();
        await mapping.next(); await mapping.tick(); expect(mapping.view().phase).toBe("used");
        arrives(); await mapping.confirm(ruid);
        expect(mapping.view()).toMatchObject({ phase: "finished", canUndo: true });
        await mapping.undo();
        expect(cloud.state.chips.get(ruid)).toMatchObject(old);
      });
      test("after the story was skipped", async () => {
        const { mapping, arrives } = await late([a, b]);
        await mapping.skip(); arrives(); await mapping.look();
        expect(mapping.view().phase).toBe("used");
        const first = store.undoable(ruid, a.source, a.model)!;
        expect(store.recorded(first, ruid)?.before).toMatchObject(old);
        // Filling it with the next story keeps that note.
        await mapping.confirm(ruid);
        expect(mapping.view().phase).toBe("finished");
        await mapping.undo();
        expect(store.undoable(ruid, a.source, a.model)).toBe(first);
      });
      test("never: the change before it can still be taken back", async () => {
        const first = store.record({ ruid, box: BOX, before: { source: "lib://first.taf", tonie_model: "First", live: false, nocloud: true, hide: false, claimed: true, cloud_auth: "" }, after: { id: "o", source: old.source, model: old.tonie_model } });
        await late();
        expect(store.undoable(ruid, old.source, old.tonie_model)).toBe(first);
        expect(store.recorded(first, ruid)?.before.source).toBe("lib://first.taf");
      });
    });
    test("a write that certainly did not happen leaves no trace", async () => {
      const item = await ready("kork-1"), ruid = chipId(1);
      await fill(item);
      cloud.state.failWrites = true; cloud.place(BOX, ruid);
      expect((await tick()).phase).toBe("failed");
      expect([store.undoable(ruid, item.source, item.model), store.played(ruid)]).toEqual([null, false]);
    });
    test("filling a chip can be taken back later, also after a restart", async () => {
      const item = await ready("kork-1"), ruid = chipId(1), old = { source: "lib://by/other.taf", tonie_model: "Other" };
      await fill(item);
      cloud.place(BOX, ruid, old); await tick(); await act("confirm", { ruid });
      await call("DELETE", "/api/mapping");
      app = createApp(options());
      const [chip] = (await call("GET", "/api/chips")).body;
      expect([chip.ruid, chip.source, typeof chip.undo]).toEqual([ruid, item.source, "number"]);
      expect((await call("POST", `/api/chips/${ruid}/restore`, { undo: chip.undo })).body).toEqual({ ok: true });
      expect(cloud.state.chips.get(ruid)).toMatchObject(old);
      expect((await call("GET", "/api/chips")).body[0].undo).toBeNull();
    });
    test("a list of chips that is missing or empty removes no older file", async () => {
      expect(new TeddyCloud(() => cloud.url).tags(BOX)).resolves.toEqual([]);
      cloud.state.tagsAnswer = {};
      expect(new TeddyCloud(() => cloud.url).tags(BOX)).rejects.toThrow("list of chips");
      cloud.state.tagsAnswer = null;

      store.saveSettings({ ardOn: true });
      await call("POST", "/api/series", { name: "Mondmännchen", rule: { kind: "programme", value: "77" }, perChip: 1, auto: true, take: "newest" }); await settle();
      const before = store.items()[0]!, ruid = chipId(1);
      cloud.place(BOX, ruid, { source: before.source, tonie_model: before.model, claimed: true });
      cloud.state.failWrites = true; // the chip cannot follow yet
      ard.shows[0]!.episodes.push({ id: "6", title: "Nacht 6", seconds: 200, at: Date.now() + 5 }); await Bun.sleep(10);
      await app.library.watch(); await settle();
      const file = () => cloud.state.files.has(before.source.replace("lib://", ""));
      expect([store.items()[0]!.source === before.source, file()]).toEqual([false, true]);
      // The folder of the chips is out of reach for a moment: TeddyCloud answers, but lists nobody.
      cloud.state.tagsAnswer = { tags: [] }; app.library.keepOldMs = 0;
      await app.library.watch();
      expect([file(), store.items()[0]!.old?.length]).toEqual([true, 1]);
    });
    test("one entry that cannot be read does not hide the other chips, and counts as a figure", async () => {
      cloud.place(BOX, chipId(1)); cloud.place(BOX, chipId(2));
      cloud.state.broken.add(chipId(1));
      const { status, body } = await call("GET", "/api/chips");
      expect([status, body.map((chip: any) => chip.bought)]).toEqual([200, [true, false]]);
    });
    test("many figures are asked about once, and the folders are read again only after a change of our own", async () => {
      for (let n = 1; n <= 6; n++) cloud.place(BOX, chipId(n), { source: `lib://by/figure-${n}.taf`, tonie_model: `10-000${n}`, cloud_auth: "ab".repeat(32) });
      await call("GET", "/api/chips");
      const asked = cloud.state.chipAsked;
      await call("GET", "/api/chips"); await call("GET", "/api/chips");
      expect(cloud.state.chipAsked - asked).toBe(0);
      await call("GET", "/api/library");
      const folders = cloud.state.filesAsked;
      await call("GET", "/api/library");
      expect(cloud.state.filesAsked - folders).toBe(0);
      await ready("kork-1");
      expect((await call("GET", "/api/library")).body.some((file: any) => file.path.startsWith("teddygator/"))).toBe(false);
      expect(cloud.state.filesAsked).toBeGreaterThan(folders);
    });
  });

  describe("endless content while it is switched off for chips", () => {
    const radio = { source: "http://radio.test/stream.mp3", tonie_model: "TG live-radio", live: true };
    test("a step back in a round does not put it on a chip again", async () => {
      const item = await ready("kork-1"), ruid = chipId(1);
      await fill(item);
      cloud.place(BOX, ruid, radio); await tick();
      expect((await act("confirm", { ruid })).body.phase).toBe("finished");
      expect((await act("undo")).body.error).toBe("live-off");
      expect(cloud.state.chips.get(ruid)!.source).toBe(item.source);
    });
    test("neither does restoring a chip, nor repairing it after its label", async () => {
      const ruid = chipId(1), other = chipId(2);
      cloud.place(BOX, ruid);
      const undo = store.record({ ruid, box: BOX, before: { ...radio, nocloud: true, hide: false, claimed: true, cloud_auth: "0".repeat(64) }, after: { id: "", source: "", model: "" } });
      expect((await call("POST", `/api/chips/${ruid}/restore`, { undo })).body.error).toBe("live-off");
      store.saveItem({ ...(backup().items[0] as unknown as Item), id: "live0001", state: "ready", parts: [], source: radio.source, model: radio.tonie_model, live: { token: "cd".repeat(16), kind: "station", url: radio.source } });
      cloud.place(BOX, other, { source: "lib://by/other.taf", tonie_model: radio.tonie_model });
      expect((await call("POST", `/api/chips/${other}/repair`, { keep: "label", source: "lib://by/other.taf" })).body.error).toBe("live-off");
      expect([cloud.state.writes, cloud.state.chips.get(ruid)!.source]).toEqual([[], ""]);
      app = createApp({ ...options(), liveChips: true });
      expect((await call("POST", `/api/chips/${ruid}/restore`, { undo })).status).toBe(200);
      expect(cloud.state.chips.get(ruid)).toMatchObject({ source: radio.source, live: true });
    });
  });

  describe("sources and files", () => {
    test("the number the library gives an episode decides the order, not the title", async () => {
      const found = (await call("POST", "/api/series/preview", { rule: { kind: "series", value: "Die drei Rätsel" } })).body;
      expect(found.map((entry: any) => entry.title)).toEqual(["Angriff aus dem Nebel", "Feuermond"]);
      await call("POST", "/api/series", { name: "Rätsel", rule: { kind: "series", value: "Die drei Rätsel" }, perChip: 1, take: "all" });
      expect(store.items().map((item) => [item.parts[0]!.title, item.episode]).sort()).toEqual([["Angriff aus dem Nebel", "02"], ["Feuermond", "125"]]);
      // Without such a number the title still tells it.
      expect((await ready("kork-2")).episode).toBe("02");
    });
    test("the length of a finished file is read from its end, without loading all of it", async () => {
      const data = new Uint8Array(900_000), at = data.length - 300;
      data.set([0x4f, 0x67, 0x67, 0x53], at); new DataView(data.buffer).setBigInt64(at + 6, BigInt(125 * 48_000), true);
      cloud.state.files.set("teddygator/long.taf", { data, seconds: 125, tracks: 1 });
      const teddy = new TeddyCloud(() => cloud.url);
      expect(await teddy.playingSeconds("teddygator/long.taf", data.length)).toBe(125);
      expect(cloud.state.ranges).toEqual([`bytes=${data.length - 256 * 1024}-`]);
      // Whoever does not know the size, or gets everything anyway, still finds it.
      expect(await teddy.playingSeconds("teddygator/long.taf")).toBe(125);
    });
    test("a list that is asked for after a change never shows the state before it", async () => {
      let value = "old", ms = 0;
      const known = new Known(async () => { const now = value; await Bun.sleep(ms); return now; }, 60_000, 20);
      expect(await known.current()).toBe("old");
      value = "new"; ms = 80; known.touch();
      expect(await known.get()).toBe("old"); // somebody who cannot wait
      expect(await known.current()).toBe("new");
      expect(await known.current()).toBe("new");
    });
    test("a part of a sound whose whole length nobody knows is passed on as a part", async () => {
      const answer = await pieceOf(async () => new Response(new Uint8Array([1, 2]), { status: 206, headers: { "Content-Range": "bytes 0-1/*" } }), "audio/mpeg", "bytes=0-1");
      expect([answer.status, answer.headers.get("content-range"), [...new Uint8Array(await answer.arrayBuffer())]]).toEqual([206, "bytes 0-1/*", [1, 2]]);
    });
  });
});
