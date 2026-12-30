/** These tests use the real ffmpeg, because the point is what comes out of it. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { inspect, LOUDNESS, polish, PRESETS } from "../src/server/sound.ts";
import { Store } from "../src/server/store.ts";
import { fakeCloud } from "./fakes.ts";

const BOX = "AAAA00000001";
let files = "", app: ReturnType<typeof createApp>, dir = "", cloud: ReturnType<typeof fakeCloud>;
const file = (name: string) => join(files, name);
const ffmpeg = async (...args: string[]) => { if (await Bun.spawn(["ffmpeg", "-v", "error", "-y", ...args]).exited) throw new Error(args.join(" ")); };
const loudness = async (path: string) => Number((await new Response(Bun.spawn(["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-af", "ebur128", "-f", "null", "-"], { stderr: "pipe", stdout: "ignore" }).stderr).text()).match(/I:\s+(-?[\d.]+) LUFS/g)!.at(-1)!.match(/-?[\d.]+/)![0]);
/** The number of samples stands in the header of a FLAC file. */
const flacSeconds = (data: Uint8Array) => { const at = data.indexOf(0x66), view = new DataView(data.buffer, data.byteOffset); return data.length > 40 && at === 0 ? ((view.getUint32(18) & 0xf) * 2 ** 32 + view.getUint32(22)) / (view.getUint32(18) >>> 12) : 0; };

beforeAll(async () => {
  files = await mkdtemp(join(tmpdir(), "tg-sound-"));
  // Quiet "speech": two seconds of silence, sound, a pause of four seconds, sound, silence.
  await ffmpeg("-f", "lavfi", "-i", "aevalsrc='0.02*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*4*t))*(between(t,2,6)+between(t,10,14))+0.0002*random(0)':s=44100:d=16", "-c:a", "aac", file("opa.m4a"));
  await ffmpeg("-f", "lavfi", "-i", "color=red:s=300x300:d=1", "-frames:v", "1", file("rot.jpg"));
  await ffmpeg("-f", "lavfi", "-i", "sine=440:d=5", "-i", file("rot.jpg"), "-map", "0", "-map", "1", "-c:v", "copy", "-metadata", "title=Regenlied", "-metadata", "album=Pfützen", "-disposition:v", "attached_pic", file("song.mp3"));
  await ffmpeg("-f", "lavfi", "-i", "color=blue:s=1600x1200:d=1", "-frames:v", "1", file("bild.png"));
  await Bun.write(file("list.mp3"), "#EXTM3U\n#EXTINF:5,\nsong.mp3\n");
  await Bun.write(file("concat.mp3"), "ffconcat version 1.0\nfile song.mp3\n");
  await Bun.write(file("text.mp3"), "Das ist keine Musik. ".repeat(500));
});
afterAll(() => rm(files, { recursive: true, force: true }));

describe("sound", () => {
  test("every kind of polishing keeps the promise about loudness and pauses", async () => {
    await Promise.all(PRESETS.map(async (preset) => {
      const out = file(`${preset}.flac`);
      await polish(file("opa.m4a"), out, { preset, cut: true, start: 0, end: null }, file(`work-${preset}`), ["-c:a", "flac", "-sample_fmt", "s16"]);
      const { seconds } = await inspect(out);
      if (preset === "none") return expect(Math.abs(seconds - 16)).toBeLessThan(0.1);
      expect(Math.abs((await loudness(out)) - LOUDNESS)).toBeLessThan(1.5);
      expect(seconds).toBeGreaterThan(8);
      expect(seconds).toBeLessThan(11.5);
    }));
    expect((await readdir(files)).filter((name) => name.startsWith("work"))).toEqual([]);
  }, 60_000);
  test("only the chosen part is used, and silence alone is refused", async () => {
    const encode = ["-c:a", "flac"], sound = { preset: "level", cut: false, start: 3, end: 5 } as const;
    await polish(file("opa.m4a"), file("part.flac"), sound, file("w1"), encode);
    expect(Math.abs((await inspect(file("part.flac"))).seconds - 2)).toBeLessThan(0.1);
    await ffmpeg("-f", "lavfi", "-i", "anullsrc=r=44100:d=3", file("still.wav"));
    for (const preset of ["level", "armchair"] as const) expect(polish(file("still.wav"), file("x.flac"), { preset, cut: true, start: 0, end: null }, file("w2"), encode)).rejects.toThrow("Only silence");
  });
  test("what only pretends to be sound is refused, so nothing else on the server is opened", async () => {
    for (const name of ["list.mp3", "concat.mp3", "text.mp3", "bild.png"]) expect(inspect(file(name))).rejects.toThrow();
  });
});

describe("own recordings", () => {
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.fetch(new Request(`http://tg.test/api${path}`, { method, headers: { "x-teddygator": "1" }, body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) }));
    return { status: response.status, type: response.headers.get("content-type"), body: (await (response.headers.get("content-type")?.includes("json") ? response.json() : response.bytes()).catch(() => null)) as any };
  };
  const send = (id: string, name: string, as = name) => call("POST", `/uploads/${id}/tracks?name=${encodeURIComponent(as)}`, Bun.file(file(name)));
  const start = async (recorded: boolean, ...names: string[]) => { const { body } = await call("POST", "/uploads", { recorded }); for (const name of names) expect((await send(body.id, name)).status).toBe(201); return body.id as string; };
  const finish = async (id: string) => { const answer = await call("POST", `/uploads/${id}/finish`); await app.uploads.idle(); await app.library.work(); return answer; };
  const inside = (id: string) => readdir(join(dir, "uploads", id));

  beforeEach(async () => {
    cloud = fakeCloud(); cloud.state.secondsOf = (data) => flacSeconds(data) || 60; dir = await mkdtemp(join(tmpdir(), "tg-own-"));
    const store = new Store(join(dir, "db.sqlite"));
    store.saveSettings({ teddycloudUrl: cloud.url, box: BOX });
    app = createApp({ store, workDir: join(dir, "work"), uploadDir: join(dir, "uploads"), assets: () => null });
  });
  afterEach(async () => { await app.uploads.idle(); await app.library.work(); cloud.stop(); app.store.close(); await rm(dir, { recursive: true, force: true }); });

  test("a recording is polished, lands on the shelf and is prepared", async () => {
    const id = await start(true, "opa.m4a");
    expect(app.uploads.need(id)).toMatchObject({ title: "opa", preset: "armchair", cut: true });
    await call("PATCH", `/uploads/${id}`, { title: "Opa erzählt", tracks: [{ id: app.uploads.need(id).tracks[0]!.id, title: "Der Fuchs", start: 1, end: 15 }] });
    await finish(id);
    const [item] = app.store.items(), upload = (await call("GET", `/uploads/${id}`)).body;
    expect(upload).toMatchObject({ state: "done", item: item!.id });
    expect(item).toMatchObject({ title: "Opa erzählt", state: "ready" });
    expect(item!.parts[0]!.stories.map((story) => story.title)).toEqual(["Der Fuchs"]);
    expect(item!.seconds).toBeLessThan(11.5);
    const kept = await inside(id);
    expect(kept.map((name) => name.split(".").pop()).sort()).toEqual(["flac", "m4a"]);
    expect(kept).toContain(`${upload.tracks[0].id}.m4a`);
  }, 30_000);
  test("polishing again replaces the story on the shelf, and only what changed is made again", async () => {
    const id = await start(false, "song.mp3", "opa.m4a"), [song, opa] = app.uploads.need(id).tracks;
    expect(app.uploads.need(id)).toMatchObject({ title: "Pfützen", preset: "none", cover: 1 });
    await finish(id);
    const first = app.store.items()[0]!;
    expect(first.state).toBe("ready");
    await call("PATCH", `/uploads/${id}`, { title: "Neu", tracks: [{ id: opa!.id, start: 2, end: 8 }, { id: song!.id }] });
    await finish(id);
    const items = app.store.items(), now = app.uploads.need(id);
    expect(items.length).toBe(1);
    expect(items[0]).toMatchObject({ id: first.id, title: "Neu", state: "ready" });
    expect(items[0]!.source).not.toBe(first.source);
    expect(items[0]!.parts[0]!.stories.map((story) => story.title)).toEqual(["opa", "Regenlied"]);
    expect([now.tracks[0]!.made!.file, now.tracks[1]!.made!.file]).toEqual([expect.stringMatching(/flac$/), null]);
  }, 30_000);
  test("a file that is no sound leaves nothing behind", async () => {
    const id = await start(true);
    for (const name of ["list.mp3", "text.mp3", "bild.png"]) expect((await send(id, name, "../../böse.mp3")).body.error).toBe("no-sound");
    expect(await inside(id)).toEqual([]);
    expect((await call("POST", `/uploads/${id}/finish`)).body.error).toBe("nothing-uploaded");
  });
  test("a picture is made smaller, and something else is refused", async () => {
    const id = await start(true, "opa.m4a");
    expect((await call("GET", `/cover/own-${id}-0`)).status).toBe(404);
    expect((await call("POST", `/uploads/${id}/cover`, Bun.file(file("text.mp3")))).body.error).toBe("no-picture");
    expect((await call("POST", `/uploads/${id}/cover`, Bun.file(file("bild.png")))).body.cover).toBe(1);
    const cover = await call("GET", `/cover/own-${id}-1`);
    expect([cover.status, cover.type]).toEqual([200, "image/jpeg"]);
    expect([...cover.body.slice(0, 2)]).toEqual([0xff, 0xd8]);
  });
  test("listening gives a short piece of both sides", async () => {
    const id = await start(true, "opa.m4a"), path = `/uploads/${id}/tracks/${app.uploads.need(id).tracks[0]!.id}/listen`;
    for (const side of ["before", "after"]) { const { status, type, body } = await call("GET", `${path}?side=${side}&from=2&preset=outside&cut=0`); expect([status, type, body.length > 20_000]).toEqual([200, "audio/mpeg", true]); }
    expect((await call("GET", `${path}?side=after&from=2&preset=nix`)).status).toBe(400);
    expect((await inside(id)).length).toBe(1);
  });
  test("polishing can be stopped, and nothing is changed meanwhile", async () => {
    const id = await start(true, "opa.m4a");
    await call("POST", `/uploads/${id}/finish`);
    for (const [method, path, body] of [["PATCH", "", { title: "x" }], ["DELETE", ""], ["POST", "/finish"]] as const) expect((await call(method, `/uploads/${id}${path}`, body)).body.error).toBe("working");
    await call("POST", `/uploads/${id}/stop`); await app.uploads.idle();
    expect(app.uploads.need(id)).toMatchObject({ state: "draft", progress: 0 });
    expect([app.store.items().length, (await inside(id)).length]).toEqual([0, 1]);
  });
  test("a recording on the shelf is not deleted, and a wrong range is refused", async () => {
    const id = await start(false, "song.mp3"), track = app.uploads.need(id).tracks[0]!.id;
    for (const range of [{ start: 4.5 }, { start: -1 }, { end: 99 }, { start: "x" }]) expect((await call("PATCH", `/uploads/${id}`, { tracks: [{ id: track, ...range }] })).body.error).toBe("bad-range");
    await finish(id);
    expect((await call("DELETE", `/uploads/${id}`)).body.error).toBe("on-shelf");
    await call("DELETE", `/items/${app.store.items()[0]!.id}`);
    expect((await call("DELETE", `/uploads/${id}`)).status).toBe(200);
    expect(await readdir(join(dir, "uploads"))).toEqual([]);
  });
  test("a large recording arrives whole over a real connection, and one that breaks off leaves nothing behind", async () => {
    await ffmpeg("-f", "lavfi", "-i", "sine=300:d=400", "-ac", "2", file("gross.wav"));
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", maxRequestBodySize: 2 ** 31, fetch: app.fetch }), base = `http://127.0.0.1:${server.port}/api/uploads`, headers = { "x-teddygator": "1" };
    try {
      const { id } = (await (await fetch(base, { method: "POST", headers, body: "{}" })).json()) as { id: string };
      const sent = await fetch(`${base}/${id}/tracks?name=gross.wav`, { method: "POST", headers, body: Bun.file(file("gross.wav")) });
      expect(sent.status).toBe(201);
      expect(app.uploads.need(id).tracks[0]).toMatchObject({ size: Bun.file(file("gross.wav")).size, seconds: 400 });
      // A connection that is cut does not always say so. Then silence ends the waiting, here after half a second.
      app.uploads.idleMs = 500;
      const breaks = new AbortController();
      const lost = fetch(`${base}/${id}/tracks?name=halb.wav`, { method: "POST", headers, signal: breaks.signal, body: new ReadableStream({ async pull(out) { out.enqueue(new Uint8Array(65536)); await Bun.sleep(20); } }) }).catch(() => null);
      await Bun.sleep(200); breaks.abort(); await lost;
      const kept = async () => (await readdir(join(dir, "uploads", id))).filter((name) => name.endsWith(".wav"));
      for (let i = 0; i < 100 && (await kept()).length > 1; i++) await Bun.sleep(50);
      expect(await kept()).toHaveLength(1);
      expect(app.uploads.need(id).tracks).toHaveLength(1);
    } finally { await server.stop(true); }
  }, 20_000);
  /** Sends a piece of sound and then says nothing more, like a phone that has lost its Wi-Fi. */
  const stalls = () => new Response(new ReadableStream({ start(out) { out.enqueue(new Uint8Array(65536)); } }));
  test("a file that stops arriving is given up, whether the connection reports it or not, and nothing of it stays", async () => {
    const id = await start(true), gone = new AbortController();
    const reported = app.uploads.add(id, "weg.wav", stalls(), { stop: gone.signal }).catch((error) => error.code);
    await Bun.sleep(50); gone.abort();
    expect(await reported).toBe("broken");
    app.uploads.idleMs = 200;
    expect(await app.uploads.add(id, "still.wav", stalls()).catch((error) => error.code)).toBe("broken");
    expect(await inside(id)).toEqual([]);
    expect(app.uploads.need(id).tracks).toEqual([]);
  }, 5_000);
  test("a file that ends before its announced length is not taken for the whole one", async () => {
    const id = await start(true), whole = await Bun.file(file("song.mp3")).bytes(), half = whole.slice(0, whole.length >> 1);
    expect(await app.uploads.add(id, "song.mp3", new Response(half), { length: whole.length }).catch((error) => error.code)).toBe("broken");
    expect((await app.uploads.add(id, "song.mp3", new Response(whole), { length: whole.length })).tracks).toHaveLength(1);
    expect((await inside(id)).filter((name) => name.endsWith(".mp3"))).toHaveLength(1);
  });
  test("a file that claims to be longer than allowed is refused before it is decoded, and a long one never fills the memory", async () => {
    await ffmpeg("-f", "lavfi", "-i", "sine=300:d=400", "-ac", "1", "-ar", "8000", file("lang.wav"));
    const began = Date.now();
    expect(await inspect(file("lang.wav"), 60).catch((error) => error.code)).toBe("too-long");
    expect(Date.now() - began).toBeLessThan(2_000);
    const facts = await inspect(file("lang.wav"));
    expect([Math.round(facts.seconds), facts.peaks.length, Math.min(...facts.peaks) > 90]).toEqual([400, 200, true]);
  }, 20_000);
  test("a track of less than a second does not block changes to the others", async () => {
    await ffmpeg("-f", "lavfi", "-i", "sine=500:d=0.7", file("kurz.wav"));
    const id = await start(false, "song.mp3", "kurz.wav"), [song, short] = app.uploads.need(id).tracks;
    expect(short!.seconds).toBeLessThan(1);
    const answer = await call("PATCH", `/uploads/${id}`, { title: "Neu", tracks: [{ id: short!.id, start: 0, end: null }, { id: song!.id, start: 0, end: null, title: "Lied" }] });
    expect([answer.status, answer.body.title, answer.body.tracks.map((track: any) => track.title)]).toEqual([200, "Neu", ["kurz", "Lied"]]);
    expect((await call("PATCH", `/uploads/${id}`, { tracks: [{ id: song!.id, start: 4.5 }] })).body.error).toBe("bad-range");
  });
  test("a picture inside a second file is not left lying around when the upload already has a cover", async () => {
    const id = await start(false, "song.mp3"), pictures = async () => (await inside(id)).filter((name) => name.endsWith(".jpg"));
    const first = await pictures();
    expect(first).toHaveLength(1);
    expect((await send(id, "song.mp3")).status).toBe(201);
    expect(await pictures()).toEqual(first);
  });
  test("a file that is refused after its picture was taken out leaves neither behind", async () => {
    const id = await start(false), uploads = app.uploads as unknown as { change: (...args: unknown[]) => unknown }, change = uploads.change;
    // The upload fills up or goes away while the file is still being looked at.
    uploads.change = () => { throw new Error("too late"); };
    try { expect(await app.uploads.add(id, "song.mp3", new Response(Bun.file(file("song.mp3")))).catch((error) => error.message)).toBe("too late"); } finally { uploads.change = change; }
    expect(await inside(id)).toEqual([]);
  });
  test("polishing that fails halfway leaves no file behind that nobody uses any more", async () => {
    await ffmpeg("-f", "lavfi", "-i", "anullsrc=r=44100:d=3", file("stumm.wav"));
    const id = await start(false, "song.mp3", "stumm.wav"), [song] = app.uploads.need(id).tracks;
    await call("PATCH", `/uploads/${id}`, { tracks: [{ id: song!.id, start: 1 }] });
    await finish(id);
    const first = app.uploads.need(id).tracks[0]!.made!.file;
    expect(await inside(id)).toContain(first!);
    // The song is made again, then the silent file cannot be levelled.
    await call("PATCH", `/uploads/${id}`, { preset: "level" });
    await finish(id);
    const now = app.uploads.need(id), kept = (await inside(id)).filter((name) => name.endsWith(".flac"));
    expect(now.state).toBe("failed");
    expect(kept).toEqual([now.tracks[0]!.made!.file!]);
    expect(kept).not.toContain(first!);
  }, 30_000);
});
