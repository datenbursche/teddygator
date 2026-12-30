import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Store } from "../src/server/store.ts";
import { chipId, fakeArd, fakeCloud } from "./fakes.ts";

const HOUR = 3_600_000, KEY = "very-secret", BOX = "AAAA00000001";
let app: ReturnType<typeof createApp>, cloud: ReturnType<typeof fakeCloud>, ard: ReturnType<typeof fakeArd>, dir: string, got: { path: string; auth: string | null; body: any }[], answer: () => Response, other: ReturnType<typeof Bun.serve>;
const call = async (method: string, path: string, body?: unknown) => { const response = await app.fetch(new Request(`http://tg.test${path}`, { method, headers: { "x-teddygator": "1" }, body: body === undefined ? undefined : JSON.stringify(body) })); return { status: response.status, body: (await response.json()) as any }; };
const setUp = (input: object) => call("PUT", "/api/notify", { page: "http://tg.test/", language: "en", token: "", target: "", ...input });
const series = () => app.store.series()[0]!;
/** As if the trouble had begun earlier, and the next try were due. */
const older = (hours: number) => app.store.saveSeries({ ...series(), trouble: { ...series().trouble!, since: series().trouble!.since - hours * HOUR, next: 0 } });

beforeEach(async () => {
  got = []; answer = () => Response.json({});
  other = Bun.serve({ port: 0, async fetch(request) { const url = new URL(request.url); if (request.method === "GET") return url.pathname === "/api/services" && request.headers.get("authorization") === `Bearer ${KEY}` ? Response.json([{ domain: "light", services: { on: {} } }, { domain: "notify", services: { notify: {}, send_message: {}, mobile_app_phone: {} } }]) : new Response("", { status: 401 }); got.push({ path: url.pathname, auth: request.headers.get("authorization"), body: await request.json() }); return answer(); } });
  cloud = fakeCloud(); cloud.state.secondsOf = (data) => (data.length < 8 ? 0 : new DataView(data.buffer).getFloat64(0));
  ard = fakeArd([{ id: "77", title: "Mond", cover: "x", episodes: [{ id: "1", title: "Nacht 1", seconds: 100, at: Date.now() - 24 * HOUR }] }]);
  dir = await mkdtemp(join(tmpdir(), "teddygator-"));
  const store = new Store(join(dir, "db.sqlite")); store.saveSettings({ teddycloudUrl: cloud.url, box: BOX, ardOn: true });
  app = createApp({ store, workDir: join(dir, "work"), ardApi: ard.url, measure: async (path) => new DataView(await Bun.file(path).arrayBuffer()).getFloat64(0), assets: () => null });
  await call("POST", "/api/series", { name: "Mond", rule: { kind: "programme", value: "77" }, perChip: 1, take: "newest" }); await app.library.work();
});
afterEach(async () => { app.store.close(); await other.stop(true); await cloud.stop?.(); await ard.stop?.(); await rm(dir, { recursive: true, force: true }); });

test("one message after a day, none before, none twice, none when it is over, and one again for the next trouble", async () => {
  expect((await setUp({ kind: "webhook", url: `${other.url}hook` })).status).toBe(200);
  expect(got.splice(0)).toMatchObject([{ path: "/hook", body: { event: "test", url: "http://tg.test/" } }]);
  ard.state.down = true; await app.library.watch();
  expect(await app.notices.check()).toBe(false);
  older(23); expect(await app.notices.check()).toBe(false);
  older(2); await app.library.watch(); expect(series().trouble!.tries).toBe(2);
  answer = () => new Response("", { status: 500 });
  expect(app.notices.check()).rejects.toThrow(); await Bun.sleep(20); got = []; // not delivered, so it is tried again
  answer = () => Response.json({});
  expect(await app.notices.check()).toBe(true);
  const item = app.store.items()[0]!;
  expect(got).toMatchObject([{ body: { event: "update-failing", title: "“Mond” gets nothing new", url: `http://tg.test/#/item/${item.id}` } }]);
  expect(got[0]!.body.message).toContain("ARD Sounds");
  older(20); await app.library.watch(); expect(await app.notices.check()).toBe(false); // another failed try is the same trouble
  ard.state.down = false; older(0); await app.library.watch(); await app.library.work();
  expect(series().trouble).toBeUndefined(); expect(await app.notices.check()).toBe(false);
  ard.state.down = true; app.store.saveSeries({ ...series(), checkedAt: 0 }); await app.library.watch(); older(25);
  expect(await app.notices.check()).toBe(true); expect(got.length).toBe(2);
});

test("chips that keep the older episode for a day are reported as well", async () => {
  await setUp({ kind: "webhook", url: `${other.url}hook` }); got = [];
  cloud.place(BOX, chipId(1), { source: app.store.items()[0]!.source, tonie_model: app.store.items()[0]!.model });
  ard.shows[0]!.episodes.push({ id: "2", title: "Nacht 2", seconds: 200, at: Date.now() - HOUR }); cloud.state.failWrites = true;
  await app.library.watch(); await app.library.work();
  const item = () => app.store.items()[0]!;
  expect(item().behind).toBe(1); expect(await app.notices.check()).toBe(false);
  expect(await app.notices.check(Date.now() + 25 * HOUR)).toBe(true); expect(await app.notices.check(Date.now() + 26 * HOUR)).toBe(false);
  expect(got.length).toBe(1);
  cloud.state.failWrites = false; await app.library.watch();
  expect([item().behind, item().behindSince, item().behindTold]).toEqual([undefined, undefined, undefined]);
});

test("Home Assistant and ntfy get what they expect", async () => {
  const url = other.url.origin;
  expect((await call("POST", "/api/notify/targets", { url, token: "wrong" })).body.error).toBe("notify-refused");
  expect((await call("POST", "/api/notify/targets", { url, token: KEY })).body).toEqual(["mobile_app_phone", "notify"]);
  expect((await setUp({ kind: "homeassistant", url, token: KEY })).status).toBe(400); // nobody chosen
  await setUp({ kind: "homeassistant", url, token: KEY, target: "mobile_app_phone" });
  expect(got.pop()).toMatchObject({ path: "/api/services/notify/mobile_app_phone", auth: `Bearer ${KEY}`, body: { title: "TeddyGator says hello", data: { url: "http://tg.test/", clickAction: "http://tg.test/" } } });
  expect((await setUp({ kind: "ntfy", url })).body.error).toBe("notify-topic");
  await setUp({ kind: "ntfy", url: `${url}/sub/my-topic`, language: "de" });
  expect(got.pop()).toMatchObject({ path: "/sub", auth: null, body: { topic: "my-topic", title: "TeddyGator sagt hallo", click: "http://tg.test/" } });
});

test("the key stays inside, never goes to another address, and nothing is kept that did not work", async () => {
  const url = other.url.origin, before = { kind: "homeassistant", url, target: "mobile_app_phone" };
  await setUp({ ...before, token: KEY }); await setUp(before);
  expect(got.pop()!.auth).toBe(`Bearer ${KEY}`);
  const state = (await call("GET", "/api/state")).body;
  expect(state.settings).toMatchObject({ notifyKind: "homeassistant", hasNotifyToken: true });
  for (const path of ["/api/state", "/api/backup"]) expect(JSON.stringify((await call("GET", path)).body)).not.toContain(KEY);
  expect(JSON.stringify((await call("GET", "/api/backup")).body)).not.toContain("notify");
  await setUp({ ...before, kind: "webhook", url: `${url}/elsewhere` }); expect(got.pop()!.auth).toBeNull();
  answer = () => Response.redirect(`${url}/away`, 307); got = [];
  expect((await setUp({ kind: "webhook", url: `${url}/moved`, token: KEY })).body.error).toBe("notify-failed");
  expect([got.length, app.store.settings().notifyUrl]).toEqual([1, `${url}/elsewhere`]);
  await call("DELETE", "/api/notify"); expect(app.store.settings()).toMatchObject({ notifyKind: "", notifyUrl: "", notifyToken: "" });
});
