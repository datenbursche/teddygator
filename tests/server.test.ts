import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import de from "../src/web/locales/de.json";
import en from "../src/web/locales/en.json";
import { createApp } from "../src/server/app.ts";
import { coverWholeFile, matchesRule } from "../src/server/audiobookshelf.ts";
import { Store } from "../src/server/store.ts";
import { Known } from "../src/server/known.ts";
import { kindOf, save } from "../src/server/sources.ts";
import { episodeNumber, groupEpisodes, groupStories, nameOf, singleNumber, storyTitle } from "../src/server/stories.ts";
import { isDue, needed, nextMoment, plans, profileOf, suggest, together } from "../src/server/rhythm.ts";
import { cardNameSize, cardSize, labelText } from "../src/web/pages.tsx";
import { chipId, fakeArd, fakeCloud, fakeNavidrome, fakeShelf, PASSWORD, TOKEN, type FakeBook } from "./fakes.ts";

const BOX = "AAAA00000001";
const episode = (n: number, extra: Partial<FakeBook> = {}): FakeBook => ({
  id: `kork-${n}`, title: `Folge ${String(n).padStart(2, "0")}: Abenteuer ${n}`, author: "Kapitän Kork", cover: "x",
  chapters: [["Titellied", 30], ["Kapitel 01: Das Riff", 60], ["Kapitel 02: Das Riff", 60], ["Kapitel 01: Der Sturm", 90]], ...extra,
});

test("what belongs to no series stands on the shelf of its kind", () => {
  const kind = (bookId: string, live?: unknown) => kindOf({ parts: bookId ? [{ bookId }] : [], live });
  expect([kind("a1b2-c3"), kind("ard-1"), kind("album-1"), kind("list-1"), kind("song-1"), kind("own-1"), kind("", { kind: "station" })]).toEqual(["books", "ard", "music", "music", "mixtape", "own", "live"]);
});

describe("answers that take long", () => {
  test("only one question is under way, and nobody waits longer than a moment for a newer answer", async () => {
    let asked = 0, ms = 0;
    const known = new Known(async () => { const n = ++asked; await Bun.sleep(ms); return n; }, 0, 40);
    expect(await known.get()).toBe(1);
    ms = 200;
    known.touch();
    const start = performance.now();
    expect(await Promise.all([known.get(), known.get(), known.get()])).toEqual([1, 1, 1]);
    expect(performance.now() - start).toBeLessThan(150);
    expect(asked).toBe(2);
    await Bun.sleep(250);
    expect(await known.get()).toBe(2);
  });
  test("an answer from before a change does not count as the newest", async () => {
    let value = "old";
    const known = new Known(async () => { const now = value; await Bun.sleep(30); return now; }, 60_000, 1_000), first = known.get();
    await Bun.sleep(5);
    value = "new"; known.touch();
    expect(await known.get()).toBe("new");
    expect(await first).toBe("old");
  });
  test("a failure is passed on only if nothing is known", async () => {
    let fail = true;
    const known = new Known(async () => { if (fail) throw new Error("gone"); return 1; }, 0, 40);
    expect(known.get()).rejects.toThrow("gone");
    await Bun.sleep(5);
    expect(await known.get(0)).toBe(0);
    fail = false; expect(await known.get()).toBe(1);
    fail = true; known.touch(); expect(await known.get()).toBe(1);
  });
});

describe("texts", () => {
  test("both languages have the same keys and placeholders, and every used key exists", async () => {
    const names = (texts: Record<string, string>) => Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, [...text.matchAll(/\{\w+\}/g)].map(String).sort().join()]));
    expect(names(en)).toEqual(names(de));
    for (const file of ["main", "pages", "mapping", "sources", "uploads", "live", "help", "ui", "music", "books"]) for (const [, key] of (await Bun.file(join(import.meta.dir, `../src/web/${file}.tsx`)).text()).matchAll(/\bt\("([\w.-]+)"/g))
      expect(key! in de || `${key}.one` in de ? "known" : key).toBe("known");
  });
});

describe("stories", () => {
  test("a large answer that arrives in pieces is written completely", async () => {
    const piece = new Uint8Array(400_000).fill(7), dir = await mkdtemp(join(tmpdir(), "tg-save-"));
    const server = Bun.serve({ port: 0, fetch() { let sent = 0; return new Response(new ReadableStream({ async pull(out) { if (sent++ === 20) return out.close(); await Bun.sleep(1); out.enqueue(piece.slice()); } })); } });
    try { for (let i = 0; i < 6; i++) { const path = join(dir, String(i)); expect([await save(await fetch(server.url), path), Bun.file(path).size]).toEqual([8_000_000, 8_000_000]); } }
    finally { server.stop(true); await rm(dir, { recursive: true }); }
  });
  test("titles lose chapter numbers and episode suffixes", () => {
    expect(storyTitle("Kapitel 01: Viel Wind")).toBe("Viel Wind");
    expect(storyTitle("Kapitel 12: Der grüne Stern (Folge 10)")).toBe("Der grüne Stern");
    expect(storyTitle("Das Riff - Teil 2")).toBe("Das Riff");
    expect(storyTitle("Kapitel 7")).toBe("Kapitel 7");
  });
  test("every chapter ends up in exactly one story, in order", () => {
    const chapters = episode(1).chapters.map(([title, seconds]) => ({ title, seconds }));
    const stories = groupStories(chapters);
    expect(stories.map((s) => s.title)).toEqual(["Titellied", "Das Riff", "Der Sturm"]);
    expect(stories.flatMap((s) => s.chapters)).toEqual([0, 1, 2, 3]);
  });
  test("episode numbers", () => {
    expect(["Folge 07: x", "24: Marvellous", "017/Leos Prüfung", "Folgen 46-48: x", "Der 7. Zwerg"].map(episodeNumber)).toEqual([7, 24, 17, 46, null]);
  });
  test("names keep the episode, also when the series has a number in its title", () => {
    const parts = [{ title: "Folge 04: Nebel" }];
    expect(nameOf({ title: "Die 3 Biber", episode: "04", parts })).toBe("Die 3 Biber 04");
    expect(nameOf({ title: "Folge 04: Nebel", episode: "04", parts })).toBe("Folge 04: Nebel");
  });
  test("labels count titles that do not fit instead of cutting them off", () => {
    const more = (n: number) => `+${n}`, few = labelText("Kork 01", ["Das Riff", "Der Sturm"], more), many = labelText("Kork 01", Array.from({ length: 40 }, (_, i) => `Eine lange Geschichte ${i}`), more);
    expect(few).toEqual({ size: 3.6, lines: ["Das Riff", "Der Sturm"] });
    expect(many.size).toBeGreaterThanOrEqual(1.75);
    expect(many.lines.at(-1)).toBe(`+${40 - many.lines.length + 1}`);
  });
  test("cards hold more titles than round labels, and long names get smaller", () => {
    const more = (n: number) => `+${n}`, titles = Array.from({ length: 14 }, (_, i) => `Eine lange Geschichte ${i}`), card = labelText("Kork 01", titles, more, cardSize);
    expect(card.lines).toEqual(titles);
    expect(labelText("Kork 01", Array(60).fill("Eine lange Geschichte"), more, cardSize).lines.at(-1)).toMatch(/^\+\d+$/);
    expect(cardNameSize("Kork 01")).toBeGreaterThan(cardNameSize("Benjamins Unterwasserabenteuer 12"));
  });
  test("cutting one long file loses nothing, whatever the chapter marks say", () => {
    const mark = (start: number, end: number) => ({ start, end, seconds: end - start });
    expect(coverWholeFile([mark(10, 40), mark(60, 90)], 600)).toEqual([{ start: 0, end: 60, seconds: 60 }, { start: 60, end: 600, seconds: 540 }]);
    expect(coverWholeFile([mark(0, 50), mark(50, 100), mark(700, 800)], 600).map((m) => m.end)).toEqual([50, 600]); // marks of a longer edition
    expect(coverWholeFile([mark(5, 5), mark(5, 9)], 9)).toEqual([{ start: 0, end: 9, seconds: 9 }]);
  });
  test("groups", () => expect(groupEpisodes([1, 2, 3, 4], 3)).toEqual([[1, 2, 3], [4]]));
  test("a search rule finds books without series metadata", () => {
    const book = { id: "1", title: "24: Helden", author: "Jemand", path: "Kork - 24", series: "", libraryId: "", seconds: 1, addedAt: 0, audioFiles: 1 };
    expect(matchesRule(book, { kind: "search", value: "kork helden" })).toBe(true);
    expect(matchesRule(book, { kind: "search", value: " " })).toBe(false);
  });
});

describe("app", () => {
  let cloud: ReturnType<typeof fakeCloud>, shelf: ReturnType<typeof fakeShelf>, ard: ReturnType<typeof fakeArd>, music: ReturnType<typeof fakeNavidrome>, dir: string, app: ReturnType<typeof createApp>, cookie = "";
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-teddygator": "1" }) => {
    const response = await app.fetch(new Request(`http://tg.test${path}`, { method, headers: { ...headers, cookie }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, headers: response.headers, body: (await response.json().catch(() => null)) as any };
  };
  const settle = () => app.library.work();
  const ready = async (id: string) => { const item = (await call("POST", "/api/items", { bookId: id })).body; await call("POST", `/api/items/${item.id}/prepare`); await settle(); return app.store.item(item.id)!; };

  beforeEach(async () => {
    cookie = "";
    cloud = fakeCloud(); shelf = fakeShelf([1, 2, 3, 4].map((n) => episode(n)));
    const day = 86_400_000, tale = (n: number, ago: number, locked = false) => ({ id: `${n}`, title: `Nacht ${n} | Eine Geschichte ab 4 Jahren`, seconds: 100 + n, at: Date.now() - ago * day, locked });
    ard = fakeArd([
      { id: "77", title: "Mondmännchen", cover: "x", episodes: [tale(1, 3), tale(2, 2), tale(3, 1), tale(4, -1), tale(5, 0.5, true)] },
      { id: "88", title: "Nachrichten", children: false, cover: "x", episodes: [tale(9, 1)] }, { id: "99", title: "Leer", cover: "x", episodes: [] },
    ]);
    music = fakeNavidrome([{ id: "A", title: "Regenlieder Vol. 2", by: "Die Pfützen", cover: "x", songs: [["Tropfen", 60.4], ["Gummistiefel", 90.4], ["Matsch", 30.4]] }, { id: "B", title: "Sonnenlieder", by: "Die Strahlen", cover: "x", songs: [["Eis", 45.4]] }], [{ id: "P", name: "Autofahrt", songs: ["B0", "A1"] }, { id: "Q", name: "Leer", songs: [] }]);
    cloud.state.secondsOf = (data) => data.length < 8 ? 0 : new DataView(data.buffer).getFloat64(0);
    dir = await mkdtemp(join(tmpdir(), "teddygator-"));
    const store = new Store(join(dir, "db.sqlite"));
    store.saveSettings({ teddycloudUrl: cloud.url, audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN, navidromeUrl: music.url, navidromeUser: "test", navidromePassword: PASSWORD, box: BOX, ardOn: true });
    app = createApp({ store, workDir: join(dir, "work"), assets: () => null, ardApi: ard.url, measure: async (path) => new DataView(await Bun.file(path).arrayBuffer()).getFloat64(0), split: async (_input, chapters, out) => Promise.all(chapters.map(async (chapter, i) => {
      const data = new Uint8Array(10); new DataView(data.buffer).setFloat64(0, chapter.end - chapter.start);
      const name = join(out, `${i}.flac`); await Bun.write(name, data); return name;
    })) });
  });
  afterEach(async () => { app.covers.stop(); cloud.stop(); shelf.stop(); ard.stop(); music.stop(); app.store.close(); await rm(dir, { recursive: true, force: true }); });

  test("a backup moves the shelf to an empty server and holds no secrets", async () => {
    const item = await ready("kork-1");
    await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" }); await settle();
    const { body: file, headers } = await call("GET", "/api/backup"), text = JSON.stringify(file);
    expect(headers.get("content-disposition")).toContain("attachment");
    for (const secret of [TOKEN, PASSWORD]) expect(text).not.toContain(secret);
    expect((await call("POST", "/api/backup", file)).body.error).toBe("not-empty");
    const other = new Store(join(dir, "other.sqlite"), { teddycloudUrl: "http://here.test" }), old = app;
    app = createApp({ store: other, workDir: join(dir, "work2"), assets: () => null, ardApi: ard.url });
    try {
      for (const bad of [{}, { teddygator: 1 }, { ...file, items: [{ id: 5 }] }]) expect((await call("POST", "/api/backup", bad)).body.error).toBe("bad-backup");
      expect((await call("POST", "/api/backup", file)).status).toBe(200);
      expect(other.items()).toEqual(old.store.items());
      expect(other.series()).toEqual(old.store.series());
      expect(other.item(item.id)!.source).toBe(item.source);
      expect(other.settings()).toMatchObject({ teddycloudUrl: "http://here.test", box: BOX, audiobookshelfToken: "" });
    } finally { app = old; other.close(); }
  });
  describe("covers", () => {
    const pictures = () => [...cloud.state.files.keys()].filter((name) => name.startsWith("coverart/")), entry = (model: string) => cloud.state.custom.find((one) => one.model === model);
    test("a changed cover replaces the copy in TeddyCloud, and nothing else changes", async () => {
      const item = await ready("kork-1"), before = entry(item.model), sound = [...cloud.state.files.keys()].filter((name) => name.endsWith(".taf"));
      await app.library.watch();
      expect(app.store.item(item.id)).toEqual(item);
      shelf.books[0]!.cover = "clean";
      await app.library.watch();
      const now = app.store.item(item.id)!;
      expect(now.picture).not.toBe(item.picture);
      expect(now).toEqual({ ...item, picture: now.picture! });
      expect(entry(item.model)).toEqual({ ...before, pic: now.picture });
      expect(pictures()).toEqual([now.picture!.slice("/library/".length)]);
      expect(new TextDecoder().decode(cloud.state.files.get(pictures()[0]!)!.data)).toBe("clean");
      expect([...cloud.state.files.keys()].filter((name) => name.endsWith(".taf"))).toEqual(sound);
    });
    test("a copy of an older version with an outdated cover is replaced too", async () => {
      const item = await ready("kork-1"), old = "/library/coverart/kork-01-d9f5db6a.png";
      cloud.state.files.set(old.slice(9), { data: new Uint8Array(1), seconds: 0, tracks: 0 });
      app.store.saveItem({ ...item, picture: old });
      await app.library.watch();
      expect(app.store.item(item.id)!.picture).toBe(item.picture!);
      expect(pictures()).toEqual([item.picture!.slice(9)]);
    });
    test("without an answer or a cover the copy stays", async () => {
      const item = await ready("kork-1");
      const book = shelf.books.shift()!;
      await app.library.watch();
      expect(app.store.item(item.id)).toEqual(item);
      shelf.books.unshift({ ...book, cover: "" });
      await app.library.watch();
      expect([app.store.item(item.id), pictures().length]).toEqual([item, 1]);
      shelf.stop();
      await app.library.watch();
      expect([app.store.item(item.id), pictures().length]).toEqual([item, 1]);
    });
    const get = (id = "kork-1", mark?: string, width = 300) => app.fetch(new Request(`http://tg.test/api/cover/${id}?width=${width}`, { headers: mark ? { "if-none-match": mark } : {} }));
    const until = async (done: () => Promise<boolean>) => { for (let i = 0; i < 100 && !(await done()); i++) await Bun.sleep(10); };
    test("the browser may show what it has, and gets a picture only if it is another one", async () => {
      const first = await get(), mark = first.headers.get("etag")!;
      expect([first.status, first.headers.get("content-type"), await first.text()]).toEqual([200, "image/png", "x"]);
      expect(first.headers.get("cache-control")).toContain("stale-while-revalidate");
      expect((await get("kork-1", `W/${mark}`)).status).toBe(304);
    });
    test("a known cover comes at once, a changed one takes its place in the background", async () => {
      await get();
      shelf.books[0]!.cover = "clean";
      expect(await (await get()).text()).toBe("x"); // still fresh
      await app.covers.age("kork-1", 300, 3_600_000);
      expect(await (await get()).text()).toBe("x");
      await until(async () => (await (await get()).text()) === "clean");
      expect(await (await get()).text()).toBe("clean");
    });
    test("a source that hangs or is gone does not hide known covers", async () => {
      await get();
      await app.covers.age("kork-1", 300, 3_600_000);
      shelf.state.coverMs = 5_000;
      const start = Date.now();
      expect(await (await get()).text()).toBe("x");
      expect(Date.now() - start).toBeLessThan(500);
      shelf.stop();
      expect(await (await get()).text()).toBe("x");
      expect((await get("kork-2")).status).toBe(502);
    });
    test("many at once ask the source for each picture once, and never for more than six at a time", async () => {
      shelf.books.push(...Array.from({ length: 16 }, (_, i) => episode(i + 5)));
      shelf.state.coverMs = 20;
      const all = await Promise.all(shelf.books.flatMap((book) => [get(book.id), get(book.id, undefined, 100)]));
      expect(all.every((answer) => answer.status === 200)).toBe(true);
      expect([shelf.state.covers, shelf.state.mostCovers]).toEqual([20, 6]);
    });
    test("covers are fetched ahead once, also when there is none", async () => {
      shelf.books[1]!.cover = "";
      expect(await app.warmCovers()).toBe(6); // four stories, two albums
      const asked = shelf.state.covers;
      expect(await app.warmCovers()).toBe(0);
      expect([(await get()).status, (await get("kork-2")).status, (await get("album-A")).status, shelf.state.covers]).toEqual([200, 404, 200, asked]);
    });
    test("another server with the same ids has its own covers", async () => {
      await get();
      const other = fakeShelf([{ ...episode(1), cover: "other" }]);
      try { app.store.saveSettings({ audiobookshelfUrl: other.url }); expect(await (await get()).text()).toBe("other"); } finally { other.stop(); }
    });
  });
  test("prepares a story, registers it and removes its temporary files", async () => {
    const item = await ready("kork-1");
    expect(item).toMatchObject({ state: "ready", seconds: 240, episode: "01" });
    expect(cloud.state.custom[0]).toMatchObject({ model: item.model, tracks: ["Titellied", "Das Riff", "Der Sturm"], audio_id: ["1234"] });
    expect([...cloud.state.files.keys()].filter((name) => name.includes("tmp-"))).toEqual([]);
    expect([...cloud.state.dirs].filter((name) => name.includes("tmp-"))).toEqual([]);
    expect(await readdir(join(dir, "work"))).toEqual([]);
  });
  test("leaves out deselected stories", async () => {
    const { body: item } = await call("POST", "/api/items", { bookId: "kork-1" });
    await call("POST", `/api/items/${item.id}/story`, { part: 0, story: 0, on: false });
    await call("POST", `/api/items/${item.id}/prepare`); await settle();
    expect(app.store.item(item.id)).toMatchObject({ state: "ready", seconds: 210 });
    expect(cloud.state.custom[0].tracks).toEqual(["Das Riff", "Der Sturm"]);
  });
  test("rejects a file that lost audio and removes it", async () => {
    cloud.state.lostSeconds = 1.5;
    expect(await ready("kork-1")).toMatchObject({ state: "failed", error: "too-short" });
    expect([...cloud.state.files.keys()].filter((name) => name.endsWith(".taf"))).toEqual([]);
    expect(cloud.state.custom).toEqual([]);
  });
  test("a waiting group can be created without its missing episodes", async () => {
    await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 3, auto: true, take: "all" });
    const waiting = app.store.items().find((item) => item.state === "waiting")!;
    await call("POST", `/api/items/${waiting.id}/prepare`); await settle();
    expect(app.store.item(waiting.id)!.state).toBe("ready");
    shelf.books.push(episode(5)); await app.library.watch(); await settle();
    expect(app.store.items().filter((item) => item.parts.some((part) => part.bookId === "kork-5"))).toHaveLength(1);
    expect(app.store.item(waiting.id)!.parts).toHaveLength(1);
  });
  test("splits a single file into its chapters", async () => {
    shelf.books.push(episode(9, { singleFile: true }));
    expect(await ready("kork-9")).toMatchObject({ state: "ready", seconds: 240 });
  });

  test("a watched series groups episodes, waits for a full group and picks up new ones", async () => {
    const rule = { kind: "author", value: "Kapitän Kork" };
    await call("POST", "/api/series", { name: "Kork", rule, perChip: 3, auto: true, take: "all" });
    expect(app.store.items().map((item) => [item.episode, item.state])).toEqual([["04", "waiting"], ["01–03", "preparing"]]);
    await settle();
    const open = app.store.items().find((item) => item.state === "waiting")!;
    await call("POST", `/api/items/${open.id}/story`, { part: 0, story: 0, on: false });
    shelf.books.push(episode(5), episode(6));
    expect(await app.library.watch()).toBe(2);
    expect(app.store.items().map((item) => [item.episode, item.state])).toEqual([["04–06", "queued"], ["01–03", "ready"]]);
    expect(app.store.items()[0]!.parts.map((part) => part.stories[0]!.on)).toEqual([false, true, true]); // the choice survives
    expect(await app.library.watch()).toBe(0);
    await settle();
  });
  test("a chip that shall not wait is made at once, and later ones start the next chip", async () => {
    const rule = { kind: "author", value: "Kapitän Kork" };
    await call("POST", "/api/series", { name: "Kork", rule, perChip: 3, auto: true, take: "all", wait: false }); await settle();
    expect(app.store.items().map((item) => [item.episode, item.state])).toEqual([["04", "ready"], ["01–03", "ready"]]);
    shelf.books.push(episode(5));
    expect(await app.library.watch()).toBe(1); await settle();
    expect(app.store.items().map((item) => [item.episode, item.state])).toEqual([["05", "waiting"], ["04", "ready"], ["01–03", "ready"]]);
  });
  test("choosing none but following new ones is the same as only new ones", async () => {
    await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 1, auto: true, take: [] });
    expect(app.store.items()).toEqual([]);
    shelf.books.push(episode(5));
    expect(await app.library.watch()).toBe(1); await settle();
    expect(app.store.items().map((item) => [item.episode || item.title, item.state])).toEqual([[expect.stringContaining("5"), "ready"]]);
  });
  test("the length decides how many audiobooks share a chip", () => {
    const min = (...list: number[]) => together(list.map((m) => m * 60));
    expect([min(58, 54), min(24, 22, 28, 25, 20), min(74, 71, 79), min(40), min(5), min()]).toEqual([1, 3, 1, 2, 9, 1]);
    expect(["Folge 07: Los", "Folgen 1-3: Los", "Folgen 4 bis 6", "12: Los", "Ohne"].map(singleNumber)).toEqual([7, null, null, 12, null]);
  });
  test("follows only new episodes when asked to", async () => {
    await call("POST", "/api/series", { name: "Kork", rule: { kind: "search", value: "kork" }, perChip: 1, auto: true, take: "new" });
    expect(await app.library.watch()).toBe(0);
    shelf.books.push(episode(5));
    expect(await app.library.watch()).toBe(1);
    expect(app.store.items().map((item) => item.episode)).toEqual(["05"]);
    await settle();
  });

  test("only chosen libraries are shown, searched, added and followed", async () => {
    shelf.libraries.push({ id: "adults", name: "Krimis" });
    const crime = (n: number) => episode(n, { id: `crime-${n}`, title: `Kork und der Mord ${n}`, library: "adults" });
    shelf.books.push(crime(1));
    // Several libraries and nobody was asked yet: show nothing instead of everything.
    expect((await call("GET", "/api/books")).body).toMatchObject({ choose: true, books: [], groups: [] });
    expect((await call("PUT", "/api/libraries", { ids: [] })).body.error).toBe("no-library");
    expect((await call("PUT", "/api/libraries", { ids: ["pods"] })).body.error).toBe("no-library");
    expect((await call("PUT", "/api/libraries", { ids: ["kids"] })).body).toEqual([{ id: "kids", name: "Kinder", count: 4, on: true }, { id: "adults", name: "Krimis", count: 1, on: false }]);
    const seen = async (path: string) => (await call("GET", path)).body.books.map((book: any) => book.id).sort();
    expect(await seen("/api/books")).toEqual(["kork-1", "kork-2", "kork-3", "kork-4"]);
    expect(await seen("/api/books?q=mord")).toEqual([]);
    expect((await call("POST", "/api/items", { bookId: "crime-1" })).status).toBe(404);
    const rule = { kind: "author", value: "Kapitän Kork" };
    expect((await call("POST", "/api/series/preview", { rule })).body).toHaveLength(4);

    await call("POST", "/api/series", { name: "Kork", rule, perChip: 1, auto: true, take: "new" });
    shelf.books.push(crime(2));
    expect(await app.library.watch()).toBe(0);
    // Old titles of a library that is switched on later are no news, later ones are.
    await call("PUT", "/api/libraries", { ids: ["kids", "adults"] });
    expect(await app.library.watch()).toBe(0);
    shelf.books.push(crime(3));
    expect(await app.library.watch()).toBe(1);
    await settle();
  });
  test("a new address asks for the libraries again, a single library never asks", async () => {
    expect((await call("GET", "/api/books")).body).toMatchObject({ choose: false, more: false });
    await call("PUT", "/api/libraries", { ids: ["kids"] });
    // An address is only kept once it answered, so the new one is a second Audiobookshelf.
    const second = fakeShelf([episode(9)]);
    try { expect((await call("PUT", "/api/settings", { audiobookshelfUrl: second.url, audiobookshelfToken: TOKEN })).status).toBe(200); } finally { second.stop(); }
    expect(app.store.settings().audiobookshelfLibraries).toBeNull();
  });

  test("nothing is followed while nobody has said which of several libraries count", async () => {
    await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 1, auto: true, take: "new" });
    shelf.libraries.push({ id: "adults", name: "Krimis" }); shelf.books.push(episode(9, { id: "crime", library: "adults" }));
    expect(await app.library.watch()).toBe(0);
  });
  test("a series can be dropped while one of its stories is being prepared", async () => {
    cloud.state.encodeMs = 80;
    const { body: series } = await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 1, auto: true, take: ["kork-1", "kork-2"] });
    while (!app.store.items().some((item) => item.step === "encoding")) await Bun.sleep(5);
    await call("DELETE", `/api/series/${series.id}`);
    await settle();
    expect(app.store.items().map((item) => [item.state, item.seriesId])).toEqual([["ready", null], ["ready", null]]);
  });
  test("a waiting group that is started while new episodes load does not end up twice", async () => {
    await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 3, auto: true, take: ["kork-1", "kork-3"] });
    const open = app.store.items().find((item) => item.state === "waiting")!;
    expect(open.episode).toBe("01, 03");
    shelf.books.push(episode(5)); shelf.state.detailMs = 60;
    const looking = app.library.watch(); await Bun.sleep(20); app.library.prepare(open.id);
    expect(await looking).toBe(1); await settle();
    expect(app.store.items().flatMap((item) => item.parts.map((part) => part.bookId)).sort()).toEqual(["kork-1", "kork-3", "kork-5"]);
  });

  test("a story taken off the shelf does not come back by itself", async () => {
    const { body: series } = await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 1, auto: true, take: ["kork-1"] });
    await settle();
    await call("DELETE", `/api/items/${app.store.items()[0]!.id}`);
    expect(await app.library.watch()).toBe(0);
    await call("DELETE", `/api/series/${series.id}`);
    expect(app.store.series()).toEqual([]);
  });
  test("a series is saved completely or not at all", async () => {
    shelf.books[2]!.broken = true;
    const add = () => call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 1, auto: true, take: "all" });
    expect((await add()).status).toBe(502);
    expect([app.store.series(), app.store.items()]).toEqual([[], []]);
  });
  test("an audiobook that changed since is not prepared with the old chapter numbers", async () => {
    const { body: item } = await call("POST", "/api/items", { bookId: "kork-1" });
    await call("POST", `/api/items/${item.id}/story`, { part: 0, story: 1, on: false });
    shelf.books[0]!.chapters.splice(1, 0, ["Kapitel 01: Neu", 20]);
    await call("POST", `/api/items/${item.id}/prepare`); await settle();
    expect(app.store.item(item.id)).toMatchObject({ state: "failed", error: "book-changed" });
    expect(app.store.item(item.id)!.parts[0]!.stories.map((story) => [story.title, story.on])).toEqual([["Titellied", true], ["Neu", true], ["Das Riff", false], ["Der Sturm", true]]);
    await call("POST", `/api/items/${item.id}/prepare`); await settle();
    expect(app.store.item(item.id)).toMatchObject({ state: "ready", seconds: 140 });
  });
  test("a file without chapter times is refused, and leftovers of a crash are removed", async () => {
    cloud.state.noTracks = true;
    const failed = await ready("kork-1");
    expect(failed).toMatchObject({ state: "failed", error: "chapters-missing" });
    cloud.state.noTracks = false;
    cloud.state.dirs.add(`teddygator/tmp-${failed.id}`);
    for (const name of [`teddygator/tmp-${failed.id}/99.mp3`, "teddygator/half.taf", "teddygator/foreign.taf"]) cloud.state.files.set(name, { data: new Uint8Array(10), seconds: 1, tracks: 1 });
    app.store.unfinished.add("teddygator/half.taf");
    await call("POST", `/api/items/${failed.id}/prepare`); await settle();
    const done = app.store.item(failed.id)!;
    expect(done.state).toBe("ready");
    expect([...cloud.state.files.keys()].filter((name) => name.startsWith("teddygator/")).sort()).toEqual([done.source.replace("lib://", ""), "teddygator/foreign.taf"].sort());
  });
  describe("ARD Audiothek", () => {
    const rule = { kind: "programme", value: "77" }, follow = (take: unknown, perChip = 1) => call("POST", "/api/series", { name: "Mondmännchen", rule, perChip, auto: true, take });
    const news = (id: string) => ard.shows[0]!.episodes.push({ id, title: `Nacht ${id}`, seconds: 200, at: Date.now() + 5 });
    const only = () => { expect(app.store.items()).toHaveLength(1); return app.store.items()[0]!; };

    test("shows programmes for children, and finds parts of words among them first", async () => {
      expect((await call("GET", "/api/ard")).body.map((show: any) => show.title)).toEqual(["Mondmännchen"]);
      expect((await call("GET", "/api/ard?q=mondmann")).body.map((show: any) => show.title)).toEqual(["Mondmännchen"]);
      expect((await call("GET", "/api/ard?q=nachrichten")).body.map((show: any) => show.title)).toEqual(["Nachrichten"]);
      expect((await call("GET", "/api/cover/show-77")).status).toBe(200);
    });
    test("announced episodes and those not released for download never appear", async () => {
      expect((await call("POST", "/api/series/preview", { rule })).body.map((episode: any) => [episode.id, episode.title])).toEqual([["ard-3", "Nacht 3"], ["ard-2", "Nacht 2"], ["ard-1", "Nacht 1"]]);
    });
    test("the announced length may be wrong, what counts is the file", async () => {
      await follow(["ard-1"]); await settle();
      expect(only()).toMatchObject({ state: "ready", title: "Nacht 1", seconds: 101 });
    });
    test("only new episodes come later, older ones that move up are no news", async () => {
      await follow("new");
      ard.shows[0]!.episodes.push({ id: "0", title: "Uralt", seconds: 10, at: Date.now() - 9e9 });
      expect(await app.library.watch()).toBe(0);
      news("6"); await Bun.sleep(10);
      expect(await app.library.watch()).toBe(1);
      expect(only().title).toBe("Nacht 6");
      await settle();
    });
    test("one story always holds the latest episodes, and its chips move along", async () => {
      expect((await follow("newest", 2)).status).toBe(201); await settle();
      const before = only();
      expect(before).toMatchObject({ state: "ready", title: "Mondmännchen", rolling: true, seconds: 205 });
      expect(before.parts.map((part) => part.bookId)).toEqual(["ard-2", "ard-3"]);
      const mine = chipId(1), other = chipId(2), bought = chipId(3);
      cloud.place(BOX, mine, { source: before.source, tonie_model: before.model, claimed: true });
      cloud.place(BOX, other, { source: "lib://other.taf", tonie_model: "Other" });
      cloud.place(BOX, bought, { source: before.source, tonie_model: before.model, cloud_auth: "ab".repeat(32) });
      expect(await app.library.watch()).toBe(0);

      news("6"); await Bun.sleep(10);
      expect(await app.library.watch()).toBe(1); await settle();
      const after = only();
      expect(after.parts.map((part) => part.bookId)).toEqual(["ard-3", "ard-6"]);
      expect(after.source).not.toBe(before.source);
      expect(after.model).toBe(before.model);
      expect(cloud.state.custom).toHaveLength(1);
      expect(cloud.state.chips.get(mine)!.source).toBe(after.source);
      expect(cloud.state.chips.get(other)!.source).toBe("lib://other.taf");
      expect(cloud.state.chips.get(bought)!.source).toBe(before.source);

      // The older file stays for a while, and as long as any chip needs it.
      const file = (source: string) => cloud.state.files.has(source.replace("lib://", ""));
      app.library.keepOldMs = 0; await app.library.watch();
      expect(file(before.source)).toBe(true);
      cloud.state.chips.delete(bought); await app.library.watch();
      expect([file(before.source), file(after.source), only().old]).toEqual([false, true, []]);
    });
    test("several episodes play the latest first if wanted, and changing it prepares the story again", async () => {
      expect((await call("POST", "/api/series", { name: "Mondmännchen", rule, perChip: 2, auto: true, take: "newest", latestFirst: true })).status).toBe(201); await settle();
      const order = () => only().parts.map((part) => part.bookId), before = only();
      expect([order(), before.title, before.state]).toEqual([["ard-3", "ard-2"], "Mondmännchen", "ready"]);
      expect(await app.library.watch()).toBe(0);
      cloud.place(BOX, chipId(1), { source: before.source, tonie_model: before.model });
      await call("PATCH", `/api/series/${before.seriesId}`, { latestFirst: false }); await settle();
      expect(order()).toEqual(["ard-2", "ard-3"]);
      expect(cloud.state.chips.get(chipId(1))!.source).toBe(only().source);
      expect(only().source).not.toBe(before.source);
    });
    test("a waiting group fills up in the right order, also when it was changed meanwhile", async () => {
      await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 3, auto: true, take: "all", latestFirst: true }); await settle();
      const orders = () => app.store.items().map((item) => item.parts.map((part) => part.bookId).join()).sort();
      expect(orders()).toEqual(["kork-3,kork-2,kork-1", "kork-4"]);
      expect(app.store.items().find((item) => item.parts.length === 3)!.cover).toBe("kork-1");
      shelf.books.push(episode(5)); await app.library.watch(); await settle();
      expect(orders()).toEqual(["kork-3,kork-2,kork-1", "kork-5,kork-4"]);
      await call("PATCH", `/api/series/${app.store.series()[0]!.id}`, { latestFirst: false });
      shelf.books.push(episode(6)); await app.library.watch(); await settle();
      expect(orders()).toEqual(["kork-3,kork-2,kork-1", "kork-4,kork-5,kork-6"]);
    });
    test("a chip that could not be written follows with the next look", async () => {
      await follow("newest"); await settle();
      const before = only(); cloud.place(BOX, chipId(1), { source: before.source, tonie_model: before.model });
      news("6"); await Bun.sleep(10); cloud.state.failWrites = true; app.library.keepOldMs = 0;
      await app.library.watch(); await settle();
      expect([only().state, cloud.state.chips.get(chipId(1))!.source, cloud.state.files.has(before.source.replace("lib://", ""))]).toEqual(["ready", before.source, true]);
      cloud.state.failWrites = false; await app.library.watch();
      expect(cloud.state.chips.get(chipId(1))!.source).toBe(only().source);
    });
    test("a failed new episode leaves the chip with the old one", async () => {
      await follow("newest"); await settle();
      const before = only(); cloud.place(BOX, chipId(1), { source: before.source, tonie_model: before.model });
      news("6"); await Bun.sleep(10); cloud.state.lostSeconds = 5; await app.library.watch(); await settle();
      expect(only()).toMatchObject({ state: "failed", source: before.source });
      expect(cloud.state.files.has(before.source.replace("lib://", ""))).toBe(true);
    });
    test("taking the story off the shelf also ends following", async () => {
      await follow("newest"); await settle();
      await call("DELETE", `/api/items/${only().id}`);
      expect(app.store.series()).toEqual([]);
      news("6"); await Bun.sleep(10); expect(await app.library.watch()).toBe(0);
    });
    test("no longer following keeps the story under its own title", async () => {
      await follow("newest"); await settle();
      await call("DELETE", `/api/series/${only().seriesId}`);
      expect(only()).toMatchObject({ title: "Nacht 3", frozen: true, state: "ready" });
      expect((await call("GET", `/api/labels?id=${only().id}`)).body[0]).toMatchObject({ rolling: false, stories: ["Nacht 3"] });
    });
    test("switched off means not a single question, and other sources go on when it is down", async () => {
      await follow("newest"); await settle();
      await call("POST", "/api/series", { name: "Kork", rule: { kind: "author", value: "Kapitän Kork" }, perChip: 1, auto: true, take: "new" });
      ard.state.down = true; shelf.books.push(episode(5));
      expect(await app.library.watch()).toBe(1); await settle();
      await call("PUT", "/api/settings", { ardOn: false }); ard.state.asked = 0;
      await app.library.watch();
      expect([(await call("GET", "/api/ard")).status, ard.state.asked]).toEqual([409, 0]);
    });
  });

  describe("Navidrome", () => {
    const add = async (input: object) => { const { body: item } = await call("POST", "/api/items", input); await call("POST", `/api/items/${item.id}/prepare`); await settle(); return app.store.item(item.id)!; };
    test("offers albums, songs and playlists that hold something", async () => {
      const { body } = await call("GET", "/api/music");
      expect([body.playlists.map((list: any) => list.title), body.albums.map((album: any) => album.id)]).toEqual([["Autofahrt"], ["album-A", "album-B"]]);
      expect((await call("GET", "/api/music?q=matsch")).body).toEqual({ playlists: [], albums: [] });
      expect((await call("GET", "/api/music/list-P")).status).toBe(404);
      expect((await call("GET", "/api/cover/album-A")).status).toBe(200);
    });
    test("the overview lists what was added last and every artist with a picture and a count", async () => {
      music.albums.push({ id: "C", title: "Ältere Lieder", by: "Die Pfützen", year: 1999, cover: "x", songs: [["Alt", 60]] });
      const { body } = await call("GET", "/api/music/overview");
      expect([body.total, body.added.map((album: any) => album.title)]).toEqual([3, ["Regenlieder Vol. 2", "Sonnenlieder", "Ältere Lieder"]]);
      expect(body.artists.map(({ name, count, cover }: any) => [name, count, cover])).toEqual([["Die Pfützen", 2, "album-A"], ["Die Strahlen", 1, "album-B"]]);
      const { body: artist } = await call("GET", `/api/music/artist/${body.artists[0].id}`);
      expect([artist.name, artist.albums.map((album: any) => album.year)]).toEqual(["Die Pfützen", [0, 1999]]);
      expect((await call("GET", "/api/music/album-C")).body).toMatchObject({ album: { title: "Ältere Lieder", by: "Die Pfützen", year: 1999 }, songs: [{ id: "song-C0" }] });
    });
    test("a search finds artists and albums, never songs", async () => {
      expect((await call("GET", "/api/music/find?q=pfützen")).body).toMatchObject({ artists: [{ name: "Die Pfützen", count: 1 }], albums: [{ id: "album-A" }] });
      expect((await call("GET", "/api/music/find?q=matsch")).body).toEqual({ artists: [], albums: [] });
      expect((await call("GET", "/api/music/find?q=%20")).status).toBe(400);
    });
    test("all albums of a large collection arrive, sorted by year or title, without a year at the end", async () => {
      music.albums.push(...Array.from({ length: 1100 }, (_, i) => ({ id: `M${i}`, title: `Masse ${i}`, by: "Viele", year: 1900 + (i % 100), cover: "x", songs: [["x", 60]] as [string, number][] })));
      const ask = async (query: string) => (await call("GET", `/api/music/albums?${query}`)).body, first = async (sort: string) => (await ask(`sort=${sort}&count=3`)).albums.map((album: any) => album.year || album.title);
      expect([(await ask("count=5000")).albums.length, (await ask("")).albums.length, (await ask("")).total]).toEqual([1102, 60, 1102]);
      expect([await first("newest"), await first("oldest"), await first("added")]).toEqual([[1999, 1999, 1999], [1900, 1900, 1900], ["Regenlieder Vol. 2", "Sonnenlieder", 1900]]);
      expect((await ask("sort=title&count=2")).albums.map((album: any) => album.title)).toEqual(["Masse 0", "Masse 1"]);
      expect((await ask("sort=oldest&count=5000")).albums.slice(-2).map((album: any) => album.id)).toEqual(["album-A", "album-B"]);
      expect((await call("GET", "/api/music/albums?sort=loud")).status).toBe(400);
    });
    test("songs are found by title, by artist or by both, but not by the name of the album", async () => {
      const ask = async (q: string, place = "all") => (await call("GET", `/api/music/songs?in=${place}&q=${encodeURIComponent(q)}`)).body.map((song: any) => song.id);
      expect([await ask("matsch"), await ask("matsch", "title"), await ask("matsch", "artist")]).toEqual([["song-A2"], ["song-A2"], []]);
      expect([await ask("strahlen"), await ask("strahlen", "title"), await ask("strahlen", "artist")]).toEqual([["song-B0"], [], ["song-B0"]]);
      expect([await ask("regenlieder"), await ask("")]).toEqual([[], []]);
    });
    test("an album becomes one story with a track for each song, a number in its name is no episode", async () => {
      const item = await add({ bookId: "album-A" });
      expect(item).toMatchObject({ state: "ready", title: "Regenlieder Vol. 2", episode: "" });
      expect(item.seconds).toBeCloseTo(181.2, 3);
      expect(cloud.state.custom[0].tracks).toEqual(["Tropfen", "Gummistiefel", "Matsch"]);
    });
    test("many songs may lose a little each, but not more", async () => {
      music.albums.push({ id: "C", title: "Lang", by: "Viele", cover: "x", songs: Array.from({ length: 15 }, (_, i): [string, number] => [`Lied ${i}`, 60]) });
      cloud.state.lostSeconds = 1.3;
      expect((await add({ bookId: "album-C" })).state).toBe("ready");
      cloud.state.lostSeconds = 2;
      expect(await add({ name: "Kurz", songs: ["song-C1", "song-C2"] })).toMatchObject({ state: "failed", error: "too-short" });
    });
    test("a mixtape keeps the chosen order across albums", async () => {
      const item = await add({ name: " Für unterwegs ", songs: ["song-A2", "song-B0", "song-A0"] });
      expect(item).toMatchObject({ state: "ready", title: "Für unterwegs", episode: "" });
      expect(cloud.state.custom[0].tracks).toEqual(["Matsch", "Eis", "Tropfen"]);
      expect((await call("POST", "/api/items", { name: "", songs: ["song-A2"] })).body.error).toBe("name-missing");
      expect((await call("POST", "/api/items", { name: "Zu viel", songs: Array(100).fill("song-A2") })).body.error).toBe("too-many-chapters");
      expect((await call("POST", "/api/items", { name: "x", songs: ["kork-1"] })).body.error).toBe("bad-request");
    });
    test("asking for a playlist again brings its present songs", async () => {
      const before = await add({ bookId: "list-P" });
      music.playlists[0]!.songs.push("A0");
      const { body: now } = await call("POST", "/api/items", { bookId: "list-P" });
      expect(now).toMatchObject({ id: before.id, state: "new" });
      expect(now.parts[0].stories).toHaveLength(3);
      expect(app.store.items()).toHaveLength(1);
    });
    test("nothing of the account is in an address or an answer, and a new address drops the password", async () => {
      await call("GET", "/api/music");
      expect(new Set(music.state.queries)).toEqual(new Set([""]));
      expect(JSON.stringify((await call("GET", "/api/state")).body)).not.toContain(PASSWORD);
      expect((await call("PUT", "/api/settings", { navidromeUrl: "http://127.0.0.1:1" })).body.hasNavidromePassword).toBe(false);
      // A wrong password is refused right away and not kept.
      expect((await call("PUT", "/api/settings", { navidromeUrl: music.url, navidromePassword: "wrong" })).body.error).toBe("navidrome-rejected");
      expect((await call("GET", "/api/music")).body.error).toBe("not-configured");
    });
  });

  test("many password attempts at once are stopped", async () => {
    await call("PUT", "/api/settings", { password: "correct horse" });
    const answers = await Promise.all(Array.from({ length: 12 }, () => call("POST", "/api/login", { password: "wrong" })));
    expect(answers.filter((answer) => answer.status === 401)).toHaveLength(5);
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(7);
  });
  test("bought figures without content are not listed as empty", async () => {
    cloud.place(BOX, chipId(1), { cloud_auth: "ab".repeat(32) }); cloud.place(BOX, chipId(2));
    expect((await call("GET", "/api/chips")).body.map((chip: any) => chip.bought)).toEqual([true, false]);
  });

  describe("mapping", () => {
    const start = async (...ids: string[]) => { const items = []; for (const id of ids) items.push(await ready(id)); const { body } = await call("POST", "/api/mapping", { items: items.map((item) => item.id) }); return { items, view: body }; };
    const tick = async () => (await call("GET", "/api/mapping")).body;
    const act = async (action: string, extra: object = {}) => { const { id, position } = (await call("GET", "/api/state")).body.mapping; return call("POST", `/api/mapping/${action}`, { id, position, ...extra }); };

    test("writes an empty chip at once and goes on in series", async () => {
      const { items } = await start("kork-1", "kork-2");
      expect((await tick()).phase).toBe("waiting");
      cloud.place(BOX, chipId(1));
      expect(await tick()).toMatchObject({ phase: "written", done: [items[0]!.id], reload: false }); // nothing old on this chip
      expect(cloud.state.chips.get(chipId(1))).toMatchObject({ source: items[0]!.source, tonie_model: items[0]!.model, claimed: true, nocloud: true });
      cloud.place(BOX, chipId(2));
      expect((await tick()).phase).toBe("written"); // not before "next"
      expect(cloud.state.writes).toEqual([chipId(1)]);
      await act("next");
      expect((await tick()).phase).toBe("finished"); // a chip placed too early is not lost
      expect(cloud.state.writes).toEqual([chipId(1), chipId(2)]);
    });
    test("undo never writes a chip that turned out to be a bought figure", async () => {
      const { items: [item] } = await start("kork-1");
      cloud.place(BOX, chipId(1)); await tick();
      cloud.state.chips.get(chipId(1))!.cloud_auth = "ab".repeat(32);
      expect((await act("undo")).status).toBe(409);
      expect(cloud.state.writes).toEqual([chipId(1)]);
      expect((await call("POST", `/api/chips/${chipId(1)}/repair`, { keep: "sound", source: item!.source })).status).toBe(409);
      await expect(app.cloud.writeChip(chipId(1), BOX, { source: "", tonie_model: "", live: false, nocloud: true, hide: false, claimed: false })).rejects.toThrow();
      expect(cloud.state.writes).toEqual([chipId(1)]);
    });
    test("a used chip that was there all along can be pointed out", async () => {
      cloud.place(BOX, chipId(4), { source: "lib://old.taf", tonie_model: "Old" });
      await start("kork-1");
      expect((await tick()).phase).toBe("waiting");
      expect((await act("look")).body.phase).toBe("used");
      expect((await act("next")).body.phase).toBe("waiting");
      expect((await tick()).phase).toBe("waiting");
      expect(cloud.state.writes).toEqual([]);
    });
    test("a second device cannot take over or act on what it does not show", async () => {
      const { items, view } = await start("kork-1", "kork-2");
      await tick();
      expect((await call("POST", "/api/mapping", { items: [items[0]!.id] })).body.error).toBe("in-use");
      expect((await call("POST", "/api/mapping/skip", { id: view.id, position: 0 })).body.position).toBe(1);
      expect((await call("POST", "/api/mapping/skip", { id: view.id, position: 0 })).status).toBe(409);
      expect((await call("POST", "/api/mapping/skip", { id: "other", position: 1 })).status).toBe(409);
    });
    test("a write whose answer got lost still counts and can be undone", async () => {
      await start("kork-1");
      cloud.state.loseAnswer = true; cloud.place(BOX, chipId(3));
      expect(await tick()).toMatchObject({ phase: "finished", canUndo: true });
    });
    test("a used chip is only overwritten after confirming exactly this chip, and can be undone", async () => {
      await start("kork-1");
      cloud.place(BOX, chipId(5), { source: "lib://old.taf", tonie_model: "Old" });
      expect(await tick()).toMatchObject({ phase: "used", current: { source: "lib://old.taf", model: "Old" } });
      expect((await act("confirm", { ruid: chipId(6) })).status).toBe(409);
      expect(cloud.state.writes).toEqual([]);
      expect((await act("confirm", { ruid: chipId(5) })).body).toMatchObject({ phase: "finished", reload: true }); // the box may still know the old story
      expect((await act("undo")).body.phase).toBe("waiting");
      expect(cloud.state.chips.get(chipId(5))).toMatchObject({ source: "lib://old.taf", tonie_model: "Old" });
    });
    test("never writes a bought figure, not even a new one without content", async () => {
      await start("kork-1");
      cloud.place(BOX, chipId(7), { cloud_auth: "ab".repeat(32) });
      expect((await tick()).phase).toBe("original");
      expect((await act("confirm", { ruid: chipId(7) })).status).toBe(409);
      expect(cloud.state.writes).toEqual([]);
    });
    test("a chip TeddyCloud has not identified yet is left alone until it is", async () => {
      const { items: [item] } = await start("kork-1");
      cloud.place(BOX, chipId(11), { cloud_auth: "", nocloud: false });
      expect((await tick()).phase).toBe("unknown"); expect((await tick()).phase).toBe("unknown");
      expect((await act("confirm", { ruid: chipId(11) })).status).toBe(409);
      cloud.state.chips.get(chipId(11))!.cloud_auth = "ab".repeat(32); // the token arrives: a brand-new figure
      expect((await tick()).phase).toBe("original");
      await act("next");
      // An old figure without a token looks like a used chip, but nothing proves that it is one.
      cloud.place(BOX, chipId(12), { cloud_auth: "", source: "lib://figure.taf", tonie_model: "Figure" });
      expect((await tick()).phase).toBe("unknown");
      cloud.place(BOX, chipId(13), { cloud_auth: "" }); await tick();
      expect(cloud.state.writes).toEqual([]);
      cloud.state.chips.get(chipId(13))!.cloud_auth = "0".repeat(64);
      expect(await tick()).toMatchObject({ phase: "finished", done: [item!.id] });
      expect(cloud.state.writes).toEqual([chipId(13)]);
    });
    test("nothing is written after cancelling", async () => {
      await start("kork-1");
      cloud.place(BOX, chipId(14));
      const running = tick(), stop = call("DELETE", "/api/mapping");
      await stop; const after = cloud.state.writes.length;
      await running; await Bun.sleep(20);
      expect(cloud.state.writes).toHaveLength(after);
    });
    test("offers an empty chip that already lies on the box", async () => {
      cloud.place(BOX, chipId(8));
      const { view } = await start("kork-1");
      expect(view).toMatchObject({ phase: "resting", ruid: chipId(8) });
      expect(cloud.state.writes).toEqual([]);
      expect((await act("confirm", { ruid: chipId(8) })).body.phase).toBe("finished");
    });
    test("a failed write can be repeated with the same chip", async () => {
      await start("kork-1");
      cloud.state.failWrites = true; cloud.place(BOX, chipId(9));
      expect((await tick()).phase).toBe("failed");
      cloud.state.failWrites = false; await act("next");
      expect((await tick()).phase).toBe("finished");
    });
    test("the other box does not matter", async () => {
      await start("kork-1");
      cloud.place("AAAA00000002", chipId(1));
      expect((await tick()).phase).toBe("waiting");
    });
  });

  test("everything in TeddyCloud is on the shelf, and only what is not bought goes onto other chips", async () => {
    const item = await ready("kork-1"), audio = { data: new Uint8Array(1), seconds: 60, tracks: 1 };
    for (const name of ["by/audioID/mine.taf", "by/audioID/123.taf", "by/audioID/456.taf", "loose.taf"]) cloud.state.files.set(name, audio);
    cloud.state.dirs.add("by/audioID");
    cloud.state.custom.push({ model: "Mine 1" });
    cloud.state.info["by/audioID/mine.taf"] = { model: "Mine 1", series: "Mine", episode: "Part 1", picture: "", tracks: ["a"] };
    cloud.state.info["by/audioID/123.taf"] = { model: "10-1", series: "Shop", episode: "", picture: "", tracks: [] };
    cloud.place(BOX, chipId(1), { source: "lib://by/audioID/456.taf", cloud_auth: "ab".repeat(32) });
    cloud.place(BOX, chipId(2), { source: "lib://by/audioID/mine.taf", tonie_model: "Mine 1" });
    const list = (await call("GET", "/api/library")).body;
    expect(list.map((file: any) => [file.path, file.kind, file.chips]).sort()).toEqual([["by/audioID/123.taf", "bought", 0], ["by/audioID/456.taf", "bought", 1], ["by/audioID/mine.taf", "own", 1], ["loose.taf", "file", 0]]);
    expect(list.some((file: any) => file.source === item.source)).toBe(false);
    expect((await call("POST", "/api/mapping", { items: ["file:by/audioID/123.taf"] })).body.error).toBe("bought-file");
    expect((await call("POST", "/api/mapping", { items: ["file:nowhere.taf"] })).status).toBe(404);
    cloud.place(BOX, chipId(3));
    const view = (await call("POST", "/api/mapping", { items: ["file:by/audioID/mine.taf"] })).body;
    expect([view.phase, view.files["file:by/audioID/mine.taf"].name]).toEqual(["resting", "Mine Part 1"]);
    await call("POST", "/api/mapping/confirm", { id: view.id, position: 0, ruid: chipId(3) });
    expect(cloud.state.chips.get(chipId(3))).toMatchObject({ source: "lib://by/audioID/mine.taf", tonie_model: "Mine 1" });
  });
  describe("when the latest episodes are renewed", () => {
    const at = (text: string) => new Date(text).getTime(), base = { auto: true, createdAt: at("2026-12-27T19:00") }; // a Sunday
    test("at once, at night, on one night of the week, or only by hand", () => {
      expect([isDue(base, base.createdAt + 1), nextMoment(base)]).toEqual([true, null]);
      const day = { ...base, every: "day" as const }, week = { ...base, every: "week" as const, weekday: 3 };
      expect(nextMoment(day, base.createdAt)).toBe(at("2026-12-28T04:00"));
      expect([isDue(day, at("2026-12-28T03:59")), isDue(day, at("2026-12-28T04:00")), isDue({ ...day, checkedAt: at("2026-12-28T04:10") }, at("2026-12-28T23:00"))]).toEqual([false, true, false]);
      expect(nextMoment(week, base.createdAt)).toBe(at("2026-12-30T04:00"));
      expect(nextMoment(week, at("2026-12-30T04:00"))).toBe(at("2027-01-06T04:00"));
      expect(isDue(week, at("2027-01-02T12:00"))).toBe(true); // was off that night
      expect(isDue({ ...base, auto: false }, at("2030-01-01T00:00"))).toBe(false);
    });
    test("the suggestion follows length and rhythm of the programme", () => {
      const now = at("2026-12-27T20:00"), show = (count: number, everyDays: number, minutes: number, ago = 0) => profileOf(Array.from({ length: count }, (_, i) => ({ at: now - 3_600_000 - (ago + i * everyDays) * 86_400_000, seconds: minutes * 60 })), now)!;
      const long = show(32, 1, 60.1), short = show(100, 1, 7), weekly = show(50, 7, 36), rare = show(20, 21, 50), over = show(12, 7, 20, 400);
      expect([long.perWeek, needed(long, "week"), needed(long, "day")]).toEqual([7, 7, 1]);
      expect(suggest(long)).toEqual({ every: "day", weekday: 1, perChip: 3 });
      expect(plans(long)).toEqual([suggest(long), { every: "week", weekday: 1, perChip: 7 }]);
      expect(plans(short).map((plan) => [plan.every, plan.perChip])).toEqual([["week", 7], ["day", 6]]);
      expect([plans(weekly).length, plans(rare).length, plans(over).length]).toEqual([1, 1, 1]);
      for (const profile of [long, short, weekly]) for (const plan of plans(profile)) expect(plan.perChip).toBeGreaterThanOrEqual(needed(profile, plan.every));
      expect(suggest(short)).toEqual({ every: "week", weekday: 1, perChip: 7 });
      expect(suggest(weekly)).toEqual({ every: "week", weekday: 1, perChip: 1 }); // comes out on Sundays
      expect([rare.perWeek, suggest(rare).every, suggest(rare).perChip]).toEqual([0, "day", 1]);
      expect([over.over, suggest(over).perChip]).toEqual([true, 2]);
      expect(profileOf([{ at: now - 1, seconds: 60 }], now)).toBeNull();
    });
    test("a failure is shown, the chip keeps playing, and it is tried again by itself", async () => {
      await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" }); await settle();
      const series = () => app.store.series()[0]!, item = () => app.store.items()[0]!, before = item().source, later = () => app.store.saveSeries({ ...series(), trouble: { ...series().trouble!, next: 0 } });
      cloud.place(BOX, chipId(1), { source: before, tonie_model: item().model });
      ard.state.down = true; await app.library.watch();
      const since = series().trouble!.since;
      expect(series().trouble).toMatchObject({ code: "ard", tries: 1 });
      ard.state.asked = 0; await app.library.watch();
      expect(ard.state.asked).toBe(0); // not before its time
      ard.state.down = false; ard.shows[0]!.episodes.push({ id: "99", title: "Nacht 99", seconds: 200, at: Date.now() - 50 });
      cloud.state.lostSeconds = 50; later(); await app.library.watch(); await settle();
      expect([item().state, series().trouble!.code, series().trouble!.since === since, cloud.state.chips.get(chipId(1))!.source]).toEqual(["failed", "too-short", true, before]);
      later(); await app.library.watch(); await settle();
      expect(series().trouble!.tries).toBe(3);
      cloud.state.lostSeconds = 0; later(); await app.library.watch(); await settle();
      expect([item().state, series().trouble, cloud.state.chips.get(chipId(1))!.source === item().source, item().source === before]).toEqual(["ready", undefined, true, false]);
    });
    test("a change during the preparation is made right after it", async () => {
      const series = (await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" })).body; await settle();
      cloud.state.encodeMs = 60;
      await call("PATCH", `/api/series/${series.id}`, { perChip: 2 });
      expect((await call("PATCH", `/api/series/${series.id}`, { perChip: 3, every: "week", weekday: 1 })).status).toBe(200);
      await settle();
      expect([app.store.items()[0]!.parts.length, app.store.items()[0]!.state, app.store.series()[0]!.changed]).toEqual([3, "ready", undefined]);
    });
    test("a preparation can be stopped and does not start again by itself", async () => {
      const series = (await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" })).body; await settle();
      const item = () => app.store.items()[0]!, before = item(), encoding = async () => { while (item().step !== "encoding") await Bun.sleep(5); }, stop = () => call("POST", `/api/items/${before.id}/cancel`);
      cloud.state.encodeMs = 3000;
      const same = () => expect([item().state, item().source, item().parts.map((part) => part.bookId), app.store.series()[0]!.perChip]).toEqual(["ready", before.source, before.parts.map((part) => part.bookId), 1]);
      // After a change of the settings.
      await call("PATCH", `/api/series/${series.id}`, { perChip: 3 }); await encoding();
      expect((await stop()).status).toBe(200); same(); await settle(); same();
      await app.library.watch(); same();
      // After a new episode: left alone until there is another one, or somebody asks for it.
      ard.shows[0]!.episodes.push({ id: "99", title: "Nacht 99", seconds: 200, at: Date.now() - 50 });
      await app.library.watch(); void app.library.work(); await encoding(); await stop(); await settle(); same();
      expect(await app.library.watch()).toBe(0); same();
      cloud.state.encodeMs = 0;
      expect((await call("POST", `/api/series/${series.id}/refresh`)).body.changed).toBe(true); await settle();
      expect([item().state, item().parts[0]!.bookId]).toEqual(["ready", "ard-99"]);
      expect((await stop()).status).toBeGreaterThanOrEqual(400);
      // A single story goes back to where it was before.
      cloud.state.encodeMs = 3000;
      const book = (await call("POST", "/api/items", { bookId: "kork-1" })).body; await call("POST", `/api/items/${book.id}/prepare`);
      while (app.store.item(book.id)!.step !== "encoding") await Bun.sleep(5);
      await call("POST", `/api/items/${book.id}/cancel`); await settle();
      expect([app.store.item(book.id)!.state, app.store.item(book.id)!.source]).toEqual(["new", ""]);
    });
    test("another choice stops the preparation, and going back needs no new file", async () => {
      const series = (await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" })).body; await settle();
      const item = () => app.store.items()[0]!, before = item(), choose = (perChip: number) => call("PATCH", `/api/series/${series.id}`, { perChip });
      cloud.place(BOX, chipId(1), { source: before.source, tonie_model: before.model });
      cloud.state.encodeMs = 3000;
      await choose(3);
      while (item().step !== "encoding") await Bun.sleep(5);
      expect(item().parts.length).toBe(3);
      const began = Date.now();
      await choose(1); // the list follows at once
      expect([item().parts.map((part) => part.bookId), item().state, item().seconds, item().source]).toEqual([before.parts.map((part) => part.bookId), "ready", before.seconds, before.source]);
      await settle();
      expect(Date.now() - began).toBeLessThan(1500);
      expect([item().state, cloud.state.chips.get(chipId(1))!.source, app.store.series()[0]!.changed]).toEqual(["ready", before.source, undefined]);
      // To something else: the first run is given up, only the last choice is made.
      await choose(3); while (item().step !== "encoding") await Bun.sleep(5);
      cloud.state.encodeMs = 0; await choose(2);
      expect(item().parts.length).toBe(2);
      await settle();
      expect([item().parts.length, item().state, item().source === before.source]).toEqual([2, "ready", false]);
      expect([...cloud.state.files.keys()].filter((name) => name.includes("tmp-"))).toEqual([]);
    });
    test("chips that could not be moved are counted until they are", async () => {
      await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" }); await settle();
      const item = () => app.store.items()[0]!;
      cloud.place(BOX, chipId(1), { source: item().source, tonie_model: item().model });
      ard.shows[0]!.episodes.push({ id: "99", title: "Nacht 99", seconds: 200, at: Date.now() - 50 });
      cloud.state.failWrites = true; await app.library.watch(); await settle();
      expect([item().state, item().behind]).toEqual(["ready", 1]);
      cloud.state.failWrites = false; await app.library.watch();
      expect([item().behind, cloud.state.chips.get(chipId(1))!.source]).toEqual([undefined, item().source]);
    });
    test("the chip keeps its episode until the moment has come, and a tap brings the new one", async () => {
      const series = (await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest", every: "week", weekday: 1 })).body; await settle();
      const item = () => app.store.items()[0]!, before = item().source;
      expect((await call("GET", "/api/state")).body.series[0].next).toBeGreaterThan(Date.now());
      ard.shows[0]!.episodes.push({ id: "99", title: "Nacht 99", seconds: 200, at: Date.now() - 50 });
      expect(await app.library.watch()).toBe(0); await settle();
      expect(item().source).toBe(before);
      expect((await call("POST", `/api/series/${series.id}/refresh`)).body).toEqual({ changed: true }); await settle();
      expect(item().source).not.toBe(before);
      expect(item().renewedAt).toBeGreaterThan(0);
      expect((await call("POST", `/api/series/${series.id}/refresh`)).body).toEqual({ changed: false });
      const saved = app.store.series()[0]!, now = item().source;
      app.store.saveSeries({ ...saved, checkedAt: Date.now() - 8 * 86_400_000 });
      ard.shows[0]!.episodes.push({ id: "100", title: "Nacht 100", seconds: 200, at: Date.now() });
      expect(await app.library.watch()).toBe(1); await settle();
      expect(item().source).not.toBe(now);
      expect((await call("PATCH", `/api/series/${series.id}`, { every: "hour" })).status).toBe(400);
    });
  });
  describe("what a stranger found in a review", () => {
    const has = (n: number, source: string, model: string) => cloud.place(BOX, chipId(n), { source, tonie_model: model }), clear = (n: number, source: string, model: string) => call("POST", `/api/chips/${chipId(n)}/clear`, { source, model });
    const restore = (n: number, undo: number) => call("POST", `/api/chips/${chipId(n)}/restore`, { undo }), on = (n: number) => cloud.state.chips.get(chipId(n))!.source;
    test("a file that never passed the checks is not offered and goes once TeddyCloud answers again", async () => {
      const remove = app.cloud.deleteFile;
      cloud.state.lostSeconds = 50; app.cloud.deleteFile = async () => { throw new Error("down"); };
      expect((await ready("kork-1")).state).toBe("failed");
      app.cloud.deleteFile = remove;
      const left = [...cloud.state.files.keys()].filter((name) => name.endsWith(".taf"));
      expect(left).toHaveLength(1);
      expect((await call("GET", "/api/library")).body).toEqual([]);
      expect((await call("POST", "/api/mapping", { items: [`file:${left[0]}`] })).status).toBe(404);
      await app.library.watch();
      expect([...cloud.state.files.keys()].filter((name) => name.endsWith(".taf"))).toEqual([]);
    });
    test("a lost answer still offers undo", async () => {
      has(1, "A", "a"); cloud.state.loseAnswer = true;
      const { status, body } = await clear(1, "A", "a"); cloud.state.loseAnswer = false;
      expect([status, on(1)]).toEqual([200, ""]);
      expect((await restore(1, body.undo)).status).toBe(200);
      expect(on(1)).toBe("A");
    });
    test("only the latest change can be taken back", async () => {
      has(1, "A", "a"); const first = (await clear(1, "A", "a")).body.undo;
      Object.assign(cloud.state.chips.get(chipId(1))!, { source: "B", tonie_model: "b" });
      const second = (await clear(1, "B", "b")).body.undo;
      expect((await restore(1, first)).status).toBe(409);
      expect(on(1)).toBe("");
      expect((await restore(1, second)).status).toBe(200);
      expect(on(1)).toBe("B");
    });
    test("a repair can be taken back", async () => {
      const a = await ready("kork-1"), b = await ready("kork-2"); has(1, a.source, b.model);
      const { undo } = (await call("POST", `/api/chips/${chipId(1)}/repair`, { keep: "label", source: a.source, model: b.model })).body;
      expect(on(1)).toBe(b.source);
      expect((await restore(1, undo)).status).toBe(200);
      expect(on(1)).toBe(a.source);
    });
    test("undo gives a rolling story its current episode, not a file that is gone", async () => {
      await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, auto: true, take: "newest" }); await settle();
      const item = app.store.items()[0]!; has(1, item.source, item.model);
      const { undo } = (await clear(1, item.source, item.model)).body;
      ard.shows[0]!.episodes.push({ id: "99", title: "Nacht 99", seconds: 200, at: Date.now() + 5 });
      app.library.keepOldMs = 0; await Bun.sleep(5);
      await app.library.watch(); await settle(); await app.library.watch();
      expect((await restore(1, undo)).status).toBe(200);
      expect(on(1)).not.toBe(item.source);
      expect(cloud.state.files.has(on(1).replace("lib://", ""))).toBe(true);
    });
    test("a story cannot be removed once its preparation has begun", async () => {
      const item = (await call("POST", "/api/items", { bookId: "kork-1" })).body, files = app.cloud.files.bind(app.cloud); let status = 0;
      app.cloud.files = async (path: string) => { status ||= (await call("DELETE", `/api/items/${item.id}`)).status; return files(path); };
      await call("POST", `/api/items/${item.id}/prepare`); await settle();
      expect([status, app.store.item(item.id)?.state]).toEqual([409, "ready"]);
    });
    test("filling from the chip page means exactly the chip shown there", async () => {
      const item = await ready("kork-1"); cloud.place(BOX, chipId(1)); cloud.place(BOX, chipId(2));
      expect((await call("POST", "/api/mapping", { items: [item.id], ruid: chipId(1) })).body.error).toBe("changed");
      expect((await call("POST", "/api/mapping", { items: [item.id], ruid: chipId(2) })).body).toMatchObject({ phase: "resting", ruid: chipId(2) });
      has(3, "A", "a");
      expect((await call("POST", "/api/mapping", { items: [item.id], ruid: chipId(3) })).body).toMatchObject({ phase: "used", ruid: chipId(3) });
      expect(on(3)).toBe("A");
    });
    test("what only another box knows as bought stays bought, and every file has a label", async () => {
      cloud.state.dirs.add("by"); cloud.state.files.set("by/1, zwei.taf", { data: new Uint8Array(1), seconds: 60, tracks: 1 });
      cloud.place("AAAA00000002", chipId(9), { source: "lib://by/1, zwei.taf", cloud_auth: "ab".repeat(32) });
      expect((await call("GET", "/api/library")).body[0].kind).toBe("bought");
      expect((await call("GET", `/api/labels?id=${encodeURIComponent("file:by/1, zwei.taf")}`)).body[0]).toMatchObject({ name: "1, zwei", rolling: false });
    });
  });
  describe("the chip placed last", () => {
    const clear = (n: number, source: string, model: string) => call("POST", `/api/chips/${chipId(n)}/clear`, { source, model });
    test("is shown with its content, can be emptied and brought back", async () => {
      expect((await call("GET", "/api/placed")).body).toEqual({ ruid: null });
      const item = await ready("kork-1"), content = { source: item.source, tonie_model: item.model, claimed: true };
      cloud.place(BOX, chipId(1), content);
      expect((await call("GET", "/api/placed")).body).toMatchObject({ ruid: chipId(1), at: 1798396988000, kind: "used", chip: { source: item.source, itemId: item.id } });
      const { body: { undo } } = await clear(1, item.source, item.model);
      expect(cloud.state.chips.get(chipId(1))).toMatchObject({ source: "", tonie_model: "", claimed: false });
      expect((await call("GET", "/api/placed")).body.kind).toBe("empty");
      expect(cloud.state.files.size).toBeGreaterThan(0);
      expect((await call("POST", `/api/chips/${chipId(2)}/restore`, { undo })).status).toBe(409);
      expect((await call("POST", `/api/chips/${chipId(1)}/restore`, { undo })).status).toBe(200);
      expect(cloud.state.chips.get(chipId(1))).toMatchObject(content);
      expect((await call("POST", `/api/chips/${chipId(1)}/restore`, { undo })).status).toBe(409);
    });
    test("bought, unproven and meanwhile changed chips are never emptied", async () => {
      cloud.place(BOX, chipId(1), { cloud_auth: "ab".repeat(32), source: "x" });
      expect((await call("GET", "/api/placed")).body.kind).toBe("original");
      cloud.place(BOX, chipId(2), { cloud_auth: "", source: "x" });
      expect((await call("GET", "/api/placed")).body.kind).toBe("unknown");
      cloud.place(BOX, chipId(3), { source: "new" });
      expect([(await clear(1, "x", "")).body.error, (await clear(2, "x", "")).body.error, (await clear(3, "old", "")).body.error]).toEqual(["original", "original", "changed"]);
      expect(cloud.state.writes).toEqual([]);
    });
    test("undo leaves alone what came onto the chip since, and nobody empties while chips are being filled", async () => {
      cloud.place(BOX, chipId(1), { source: "a" });
      const { undo } = (await clear(1, "a", "")).body;
      cloud.state.chips.get(chipId(1))!.source = "b";
      expect((await call("POST", `/api/chips/${chipId(1)}/restore`, { undo })).body.error).toBe("changed");
      const item = await ready("kork-1");
      await call("POST", "/api/mapping", { items: [item.id] }); await call("GET", "/api/mapping");
      expect((await clear(1, "b", "")).body.error).toBe("in-use");
    });
  });
  test("finds label and content that do not belong together and repairs them", async () => {
    const [a, b] = [await ready("kork-1"), await ready("kork-2")];
    cloud.place(BOX, chipId(1), { source: b.source, tonie_model: a.model });
    const { body: [chip] } = await call("GET", "/api/chips");
    expect(chip.mismatch).toEqual({ item: b.id });
    await call("POST", `/api/chips/${chipId(1)}/repair`, { keep: "label", source: b.source });
    expect(cloud.state.chips.get(chipId(1))).toMatchObject({ source: a.source, tonie_model: a.model });
  });
  test("boxes come from TeddyCloud, new ones are marked", async () => {
    await call("GET", "/api/state");
    cloud.state.boxes.push({ ID: "AAAA00000003", boxName: "Gartenhaus", boxModel: "" });
    const fresh = createApp({ store: app.store, workDir: dir, assets: () => null });
    const { boxes } = (await (await fresh.fetch(new Request("http://tg.test/api/state"))).json()) as any;
    expect(boxes.map((box: any) => [box.name, box.online, box.isNew])).toEqual([["Kinderzimmer", true, false], ["Reisebox", false, false], ["Gartenhaus", false, true]]);
  });

  test("changes need the header, secrets never leave, a new address drops the old key", async () => {
    expect((await call("PUT", "/api/settings", { theme: "light" }, {})).status).toBe(403);
    expect(JSON.stringify((await call("GET", "/api/state")).body)).not.toContain(TOKEN);
    await call("PUT", "/api/settings", { audiobookshelfUrl: "http://elsewhere.test" });
    expect(app.store.settings().audiobookshelfToken).toBe("");
  });
  test("the optional password locks everything but the health check", async () => {
    const set = await call("PUT", "/api/settings", { password: "correct horse" });
    expect((await call("GET", "/api/state")).status).toBe(401);
    expect((await call("GET", "/api/health")).status).toBe(200);
    expect((await call("POST", "/api/login", { password: "wrong" })).status).toBe(401);
    cookie = set.headers.get("set-cookie")!.split(";")[0]!;
    expect((await call("GET", "/api/state")).status).toBe(200);
  });
  test("a TeddyCloud busy with a box is slow, but not gone", async () => {
    await call("GET", "/api/state");
    cloud.state.tagsMs = 9_000; cloud.state.tagsAsked = 0;
    await call("DELETE", "/api/mapping");
    const start = performance.now(), answers = await Promise.all([1, 2, 3].map(() => call("GET", "/api/state")));
    expect(performance.now() - start).toBeLessThan(4_500);
    for (const { body } of answers) expect(body.connection).toBe("ok");
    expect(cloud.state.tagsAsked).toBe(1);
  }, 15_000);

  test("an unreachable TeddyCloud is reported, not thrown", async () => {
    cloud.stop();
    expect((await call("GET", "/api/state")).body).toMatchObject({ connection: "unreachable", boxes: [] });
  });
});
