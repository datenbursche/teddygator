import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { isFinishedFile, pieceOf } from "../src/server/listen.ts";
import { Store } from "../src/server/store.ts";
import { chipId, fakeCloud, fakeShelf, TOKEN } from "./fakes.ts";

const sound = Uint8Array.from({ length: 5_000 }, (_, i) => i % 251);
/** Like a source that knows parts, and like one that always sends everything. */
const knows = async (range?: string) => { const [, a, b] = range?.match(/(\d+)-(\d+)/) ?? []; return a ? new Response(sound.slice(+a, +b! + 1), { status: 206, headers: { "Content-Range": `bytes ${a}-${Math.min(+b!, 4_999)}/5000` } }) : new Response(sound, { headers: { "Content-Length": "5000" } }); };
const ignores = async () => new Response(sound, { headers: { "Content-Length": "5000" } });

describe("a part of a sound", () => {
  for (const [name, load] of [["a source that knows parts", knows], ["a source that sends everything", ignores]] as const) test(name, async () => {
    for (const [range, from, to] of [["bytes=0-1", 0, 1], ["bytes=0-", 0, 4_999], ["bytes=1000-1999", 1_000, 1_999], ["bytes=4990-9999", 4_990, 4_999]] as const) {
      const answer = await pieceOf(load, "audio/ogg", range);
      expect(answer.status).toBe(206);
      expect(answer.headers.get("content-range")).toBe(`bytes ${from}-${to}/5000`);
      expect(new Uint8Array(await answer.arrayBuffer())).toEqual(sound.slice(from, to + 1));
    }
    expect((await pieceOf(load, "audio/ogg", null)).status).toBe(200);
  });
  test("behind the end there is nothing", async () => {
    const answer = await pieceOf(ignores, "audio/ogg", "bytes=5000-");
    expect([answer.status, answer.headers.get("content-range")]).toEqual([416, "bytes */5000"]);
  });
  test("only finished files, and no way out of the library", () => {
    expect(["teddygator/a.taf", "a.taf"].every(isFinishedFile)).toBe(true);
    expect(["../a.taf", "x/../../a.taf", "/a.taf", "a//b.taf", "a.json", "./a.taf", ""].some(isFinishedFile)).toBe(false);
  });
});

describe("listening", () => {
  let cloud: ReturnType<typeof fakeCloud>, shelf: ReturnType<typeof fakeShelf>, dir: string, app: ReturnType<typeof createApp>;
  const get = async (path: string, headers = {}) => { const answer = await app.fetch(new Request(`http://x/api${path}`, { headers })); return { status: answer.status, type: answer.headers.get("content-type"), answer }; };
  beforeEach(async () => {
    cloud = fakeCloud();
    shelf = fakeShelf([{ id: "one", title: "Eins", author: "A", cover: "x", chapters: [["Anfang", 60], ["Ende", 40]] }, { id: "whole", title: "Ganz", author: "A", cover: "x", chapters: [["Anfang", 60], ["Ende", 40]], singleFile: true }]);
    dir = await mkdtemp(join(tmpdir(), "tg-"));
    const store = new Store(":memory:");
    store.saveSettings({ teddycloudUrl: cloud.url, audiobookshelfUrl: shelf.url, audiobookshelfToken: TOKEN });
    app = createApp({ store, workDir: join(dir, "w"), uploadDir: join(dir, "u"), assets: async () => null } as any);
  });
  afterEach(async () => { cloud.stop(); shelf.stop(); await rm(dir, { recursive: true, force: true }); });

  test("the tracks of a source, one file each or all in one", async () => {
    const one = await (await get("/listen?id=one")).answer.json(), whole = await (await get("/listen?id=whole")).answer.json();
    expect(one.map((track: any) => [track.title, track.start, track.seconds])).toEqual([["Anfang", 0, 60], ["Ende", 0, 40]]);
    expect(new Set(one.map((track: any) => track.url)).size).toBe(2);
    expect(whole.map((track: any) => [track.title, track.start, track.seconds])).toEqual([["Anfang", 0, 60], ["Ende", 60, 40]]);
    expect(new Set(whole.map((track: any) => track.url)).size).toBe(1);
    const heard = await get(one[0].url.replace("/api", ""), { range: "bytes=0-1" });
    expect([heard.status, heard.type, (await heard.answer.arrayBuffer()).byteLength]).toEqual([206, "audio/mpeg", 2]);
  });
  test("a finished file, also a bought one without titles", async () => {
    cloud.state.files.set("by/1.taf", { data: sound, seconds: 90, tracks: 3 }); cloud.state.dirs.add("by");
    const tracks = await (await get("/listen?file=by%2F1.taf")).answer.json();
    expect(tracks).toHaveLength(3);
    expect(tracks[0]).toMatchObject({ title: "", start: 0, mp3: true });
    const heard = await get("/sound?file=by%2F1.taf", { range: "bytes=10-19" });
    expect([heard.status, heard.type]).toEqual([206, "audio/ogg"]);
    expect(new Uint8Array(await heard.answer.arrayBuffer())).toEqual(sound.slice(10, 20));
  });
  test("a chip hidden in TeddyCloud stays hidden, and its file still counts as bought", async () => {
    cloud.state.files.set("by/2.taf", { data: sound, seconds: 90, tracks: 1 }); cloud.state.dirs.add("by");
    cloud.place("b1", chipId(1), { source: "lib://by/2.taf", tonie_model: "01-1", cloud_auth: "ab".repeat(32), hide: true });
    cloud.place("b1", chipId(2), { source: "", tonie_model: "01-2" });
    expect((await (await get("/chips")).answer.json()).map((chip: any) => chip.ruid)).toEqual([chipId(2)]);
    expect((await (await get("/library")).answer.json()).map((file: any) => file.kind)).toEqual(["bought"]);
  });
  test("nothing else can be fetched this way", async () => {
    for (const path of ["/listen?file=..%2Fsecret.taf", "/sound?file=by%2Fx.json", "/sound?id=..%2Fme&ino=1", "/sound?id=one&ino=..%2F..", "/listen?id=a%2Fb", "/sound?file=a.taf&as=mp3&from=-1"]) expect((await get(path)).status).toBe(400);
    expect((await get("/listen?file=by%2Fgone.taf")).status).toBe(404);
  });
});
