/** Uploading to TeddyCloud: with a length, byte for byte, without keeping the file in memory, and with a clear error. */
import { afterAll, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { post } from "../src/server/send.ts";
import { TeddyCloud, type TeddyCloudError } from "../src/server/teddycloud.ts";
const open: { stop(): void }[] = [], dir = await mkdtemp(join(tmpdir(), "teddygator-send-"));
afterAll(async () => { for (const one of open) one.stop(); await rm(dir, { recursive: true, force: true }); });

const raw = async (talk: (socket: Socket) => void) => {
  const server: Server = createServer((socket) => { socket.on("error", () => {}); talk(socket); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ stop: () => server.close() });
  return new TeddyCloud(() => `http://127.0.0.1:${(server.address() as { port: number }).port}`);
};
const failure = (work: Promise<unknown>) => work.then(() => "none", (error: TeddyCloudError) => error.code);

test("a file arrives complete, with its name and a length", async () => {
  const data = crypto.getRandomValues(new Uint8Array(65_536)), whole = new Uint8Array(65_536 * 50).map((_, i) => data[i % 65_536]! ^ (i >> 16)), path = join(dir, "story.mp3");
  await Bun.write(path, whole);
  let seen: { length: string | null; chunked: string | null; path: string | null; names: string[]; same: boolean } | undefined;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { headers } = request, form = await request.formData(), [[name, file]] = [...form.entries()] as unknown as [string, File][] as [[string, File]];
    seen = { length: headers.get("content-length"), chunked: headers.get("transfer-encoding"), path: new URL(request.url).searchParams.get("path"), names: [name, file.name], same: Bun.hash(await file.arrayBuffer()) === Bun.hash(whole) };
    return new Response("OK");
  } });
  open.push({ stop: () => void server.stop(true) });
  await new TeddyCloud(() => `http://127.0.0.1:${server.port}/`).upload("TeddyGator/ä b", "01 größer.mp3", Bun.file(path));
  expect(seen).toMatchObject({ chunked: null, path: "TeddyGator/ä b", names: ["01 größer.mp3", "01 größer.mp3"], same: true });
  expect(Number(seen!.length)).toBeGreaterThan(whole.length);
});

test("the content begins in the same packet as the lines before it", async () => {
  // Otherwise TeddyCloud 0.7.1 keeps an empty file and says OK (multipart_handle in server_helpers.c).
  // The pause stands for a disk that needs a moment: what was ready before must not leave alone.
  let first = "";
  const cloud = await raw((socket) => socket.on("data", (data: Buffer) => { first ||= data.toString("latin1"); if (data.subarray(-3).toString() === "end") socket.end("HTTP/1.1 200 OK\r\n\r\n"); }));
  const body = async function* () { yield Buffer.from("lines before\r\n\r\n"); await Bun.sleep(60); yield Buffer.from("content"); yield Buffer.from("end"); };
  expect(await post(`${cloud.url}/x`, "text/plain", 26, body(), 2_000)).toBe(200);
  expect(first).toEndWith("lines before\r\n\r\ncontentend");
});

test("a slow TeddyCloud does not fill the memory", async () => {
  const path = join(dir, "long.mp3"), size = 150_000_000;
  await Bun.write(path, new Uint8Array(size));
  let got = 0;
  const cloud = await raw((socket) => socket.on("data", (data: Buffer) => {
    got += data.length; socket.pause(); setTimeout(() => socket.resume(), 0);
    if (got > size && data.subarray(-4).toString() === "--\r\n") socket.end("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
  }));
  Bun.gc(true);
  const before = process.memoryUsage.rss(); let peak = before;
  const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 5);
  await cloud.upload("a", "long.mp3", Bun.file(path));
  clearInterval(watch);
  expect(got).toBeGreaterThan(size);
  expect((peak - before) / 1e6).toBeLessThan(110);
}, 20_000);

test("every way to fail has its name", async () => {
  const small = new Blob(["abc"]), large = new Blob([new Uint8Array(30_000_000)]);
  expect(await failure((await raw((socket) => socket.once("data", () => socket.end("HTTP/1.1 500 No\r\n\r\n")))).upload("a", "b", small))).toBe("rejected");
  expect(await failure((await raw((socket) => socket.once("data", () => { socket.pause(); socket.write("HTTP/1.1 413 Too much\r\n\r\n"); }))).upload("a", "b", large)), "refused while still sending").toBe("rejected");
  expect(await failure((await raw((socket) => socket.once("data", () => socket.destroy()))).upload("a", "b", large))).toBe("unreachable");
  expect(await failure((await raw((socket) => socket.once("data", () => socket.end("hello\r\n\r\n")))).upload("a", "b", small))).toBe("unreachable");
  expect(await failure((await raw((socket) => socket.pause())).upload("a", "b", large, 150)), "takes nothing").toBe("busy");
  expect(await failure(new TeddyCloud(() => "http://127.0.0.1:1").upload("a", "b", small))).toBe("unreachable");
});
