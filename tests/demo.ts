/** Runs TeddyGator against invented data, so every page can be tried without a box. `bun run demo` */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { serve } from "../src/server/main.ts";
import { chipId, fakeArd, fakeCloud, fakeNavidrome, fakeShelf, PASSWORD, TOKEN, type FakeBook } from "./fakes.ts";

const COLOURS: Record<string, [string, string, string]> = { "Kapitän Kork": ["#2C6E8F", "#F2C14E", "#F78154"], "Mira Mondlicht": ["#4B3F72", "#FFC857", "#E9724C"], "Bagger Bodo": ["#C8553D", "#F4D35E", "#588B8B"] };
/** Paints a small PNG: sky, sun and three waves. SVG covers are refused by the server on purpose. */
function cover(series: string, n: number): Uint8Array {
  const size = 240, rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const [back, sun, wave] = (COLOURS[series] ?? ["#46703A", "#F6E7B4", "#C8553D"]).map(rgb), raw = new Uint8Array(size * (size * 3 + 1));
  const x0 = 60 + ((n * 53) % 120), y0 = 70 + ((n * 31) % 40);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const low = y > 160 + (n % 4) * 6 + Math.sin(x / 19 + n) * 13, colour = low ? wave! : Math.hypot(x - x0, y - y0) < 38 ? sun! : back!;
    raw.set(low && y > 205 + Math.sin(x / 15) * 6 ? colour.map((value) => value * 0.8) : colour, y * (size * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Uint8Array) => { const out = Buffer.alloc(data.length + 12); out.writeUInt32BE(data.length); out.write(type, 4); out.set(data, 8); out.writeUInt32BE(Bun.hash.crc32(out.subarray(4, data.length + 8)), data.length + 8); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(size); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]);
}
const TALES = [["Das Leuchten im Hafen", "Ein Anker für Zwei", "Die leise Insel"], ["Der Nebel ruft", "Post für die Möwe"], ["Wer klopft da?", "Das Boot ohne Segel", "Gute Nacht, Riff"]];
const story = (series: string, n: number): FakeBook => ({
  id: `${series.split(" ")[1]!.toLowerCase()}-${n}`, title: `Folge ${String(n).padStart(2, "0")}: ${TALES[n % 3]![0]}`, author: "Erzählwerkstatt", series, cover: cover(series, n), addedAt: n,
  chapters: [["Titellied", 48], ...TALES[n % 3]!.flatMap((title) => [1, 2, 3].map((k): [string, number] => [`Kapitel ${k}: ${title}`, 190 + k * 20 + n]))],
});
const books = [...Array.from({ length: 9 }, (_, i) => story("Kapitän Kork", i + 1)), ...Array.from({ length: 4 }, (_, i) => story("Mira Mondlicht", i + 1)), ...Array.from({ length: 5 }, (_, i) => story("Bagger Bodo", i + 1)),
  ...["Der verschwundene Vorrat", "Tannentage"].map((title, i): FakeBook => ({ id: `fips-${i + 1}`, title: `0${i + 1}: ${title}`, author: "Erzählwerkstatt", series: "Waldhörnchen Fips", cover: cover("", i + 3), addedAt: 45 + i, chapters: [1, 2, 3, 4].map((k): [string, number] => [`Geschichte ${k}`, 790 + k * 20 - i * 60]) })),
  { id: "garten", title: "Im Garten wohnt ein Drache", author: "Lena Beispiel", cover: cover("", 0), addedAt: 40, chapters: [["Der Drache zieht ein", 610], ["Feuer im Beet", 580]] as [string, number][] },
  ...["Die kalte Spur", "Mord am Deich"].map((title, i) => ({ id: `krimi-${i}`, title, author: "Rita Düster", library: "adults", cover: cover("", 7 + i), addedAt: 50 + i, chapters: [["Kapitel 1", 1800], ["Kapitel 2", 1700]] as [string, number][] }))];

const day = 86_400_000, TITLES = ["Der Mond hat Schnupfen", "Ein Igel im Zug", "Wo schläft der Wind?", "Frau Eule sucht ihre Brille", "Das Schaf, das nicht zählen wollte", "Post vom Nordpol", "Der leiseste Drache der Welt"];
const SHOWS: [string, string, number, number][] = [["Traumsandbank", "Jeden Abend eine kurze Geschichte zum Einschlafen, erzählt am Strand der Träume.", 190, 1], ["Rätselrabe Rolf", "Rolf löst Fälle, die sonst keiner lösen will.", 42, 7], ["Klangforscher", "Wie klingt ein Regenwurm? Wir hören nach.", 88, 7], ["Märchen neu erzählt", "Alte Märchen, frisch gelüftet.", 26, 30], ["Die Nachrichtenmaus", "Was heute los war, kurz und ohne Schrecken.", 160, 1], ["Kapitän Funkspruch", "Hörspiel in Fortsetzungen von hoher See.", 12, 14]];
const ard = fakeArd(SHOWS.map(([title, about, count, every], s) => ({ id: String(500 + s), title, about, cover: cover("", s + 11), episodes: Array.from({ length: count }, (_, i) => ({ id: String(s * 1000 + i), title: TITLES[(i + s) % 7]!, seconds: 240 + ((i * 37) % 300), at: Date.now() - i * every * day - 3_600_000 })) })));
const SONGS = ["Regentropfentanz", "Mein Fahrrad kann fliegen", "Zähneputzen, Weltmeister", "Der Bagger singt", "Gute Nacht, Laterne", "Pfützenpolka", "Sieben müde Bären", "Sommer im Zelt"];
const ALBUMS: [string, string, number][] = [["Pfützenlieder", "Die Gummistiefel", 2026], ["Laut im Auto", "Kapelle Krach", 2025], ["Sterne zählen", "Lena Beispiel", 2024], ["Bauernhofdisco", "Kapelle Krach", 2021], ["Winterwarm", "Die Gummistiefel", 2019], ["Krach im Hafen", "Ankerbande", 2023], ["Leinen los", "Ankerbande", 2018], ["Pilzpolka", "Lotte Laut", 2022], ["Kein Krach im Wald", "Klara Klee", 0], ["Achtung, Schafe", "Flausenchor", 2011]];
const BANDS = ["Anton Allerlei", "Blechbande", "Bruno Brumm", "Drei Dudler", "Hinz und die Kunzen", "Kaugummi Combo", "Luftpost", "Mondscheintrio", "Nussknacker", "Oma Elektra", "Rolf und Rassel", "Tante Trommel", "Ümit Übermut", "Zeltlager", "99 Kinder"];
for (let i = 0; i < 90; i++) ALBUMS.push([`${["Abendwind", "Komet im Garten", "Höhlenkonzert", "Matschhose", "Rakete aus Pappe", "Türen zu"][i % 6]} ${1 + Math.floor(i / 6)}`, BANDS[(i * 7) % BANDS.length]!, 1990 + ((i * 11) % 36)]);
const music = fakeNavidrome(ALBUMS.map(([title, by, year], a) => ({ id: `al${a}x`, title, by, year, cover: cover("", a + 21), songs: Array.from({ length: 8 }, (_, i): [string, number] => [SONGS[(i * 3 + a) % 8]!, 130 + ((i * 41 + a * 17) % 110)]) })),
  [{ id: "plauto", name: "Lange Autofahrt", songs: ["al1x0", "al3x2", "al0x1", "al1x4", "al0x5"] }, { id: "plbett", name: "Zum Einschlafen", songs: ["al2x0", "al2x3", "al4x1"] }]);
const cloud = fakeCloud(), shelf = fakeShelf(books, [{ id: "kids", name: "Hörspiele für Kinder" }, { id: "adults", name: "Hörbücher für Erwachsene" }]);
cloud.state.secondsOf = (data) => (data.length === 10 ? new DataView(data.buffer).getFloat64(0) : data[0] === 0x66 && data.length > 40 ? ((((data[21]! & 15) * 2 ** 32) + new DataView(data.buffer, data.byteOffset).getUint32(22)) / (new DataView(data.buffer, data.byteOffset).getUint32(18) >>> 12)) : 60);
/** A small invented melody, so that listening works in the demo as well. */
const melody = (() => { const rate = 22050, notes = [262, 330, 392, 523, 392, 330, 294, 349, 440, 349, 294, 262], data = new DataView(new ArrayBuffer(44 + rate * notes.length)), text = (at: number, value: string) => [...value].forEach((letter, i) => data.setUint8(at + i, letter.charCodeAt(0)));
  text(0, "RIFF"); data.setUint32(4, data.byteLength - 8, true); text(8, "WAVEfmt "); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true); text(36, "data"); data.setUint32(40, data.byteLength - 44, true);
  for (let i = 0; i < (rate * notes.length) / 2; i++) { const note = Math.floor(i / (rate / 2)), t = (i % (rate / 2)) / rate; data.setInt16(44 + i * 2, 6000 * Math.sin(2 * Math.PI * notes[note]! * t) * Math.exp(-3 * t), true); }
  return data.buffer; })();
const radio: ReturnType<typeof Bun.serve> = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request): Response => (new URL(request.url).pathname.startsWith("/json") ? Response.json(["Radio Pfütze", "Kinderwelle Süd", "Schlummerfunk", "Trommelbauch FM"].map((name, i) => ({ stationuuid: String(i), name, url_resolved: `${radio.url.origin}/${i}`, codec: "MP3", bitrate: 128, countrycode: "DE" }))) : new Response(melody, { headers: { "Content-Type": "audio/wav" } })) });
const { app, server } = await serve({
  radioApi: radio.url.origin,
  port: Number(process.env.PORT) || 8099, ardApi: ard.url, measure: async (path) => new DataView(await Bun.file(path).arrayBuffer()).getFloat64(0), dataDir: await mkdtemp(join(tmpdir(), "teddygator-demo-")),
  env: process.env.DEMO_EMPTY ? {} : { TEDDYCLOUD_URL: cloud.url, AUDIOBOOKSHELF_URL: shelf.url, AUDIOBOOKSHELF_TOKEN: TOKEN, NAVIDROME_URL: music.url, NAVIDROME_USER: "demo", NAVIDROME_PASSWORD: PASSWORD },
});
if (!process.env.DEMO_EMPTY) {
  app.store.saveSettings({ box: "AAAA00000001", language: "de", audiobookshelfLibraries: ["kids"], ardOn: true });
  const wait = async () => { while (app.store.items().some((item) => ["queued", "preparing"].includes(item.state))) await Bun.sleep(50); };
  const add = async (...ids: string[]) => { for (const id of ids) { const item = await app.library.addBook(id, null, false); await app.library.prepare(item.id); } await wait(); };
  for (const [name, perChip] of [["Kapitän Kork", 1], ["Bagger Bodo", 3]] as const) await app.library.addSeries(name, { kind: "series", value: name }, perChip, false, "all");
  for (const item of app.store.items().filter((entry) => entry.title === "Kapitän Kork" && entry.episode !== "09")) await app.library.prepare(item.id);
  await wait(); await add("mondlicht-1", "garten");
  await app.library.addSeries("Traumsandbank", { kind: "programme", value: "500" }, 1, true, "newest"); await app.library.work();
  // One that cannot be updated at the moment.
  const stuck = await app.library.addSeries("Rätselrabe Rolf", { kind: "programme", value: "501" }, 1, true, "newest", false, { every: "week", weekday: 1 }); await app.library.work();
  app.store.saveSeries({ ...app.store.series().find((entry) => entry.id === stuck.id)!, trouble: { code: "ard", since: Date.now() - 5 * 3_600_000, tries: 4, next: Date.now() + 2 * 3_600_000 } });
  const ready = app.store.items().filter((item) => item.state === "ready");
  ready.slice(3).forEach((item, i) => cloud.place("AAAA00000002", chipId(0x100 + i), { source: item.source, tonie_model: i === 1 ? ready[2]!.model : item.model, claimed: true }));
  // One of another series, one twice, one that lost its file: something for every filter.
  const other = ready.find((item) => item.title === "Mira Mondlicht")!, twin = ready.at(-1)!;
  cloud.place("AAAA00000002", chipId(0x180), { source: other.source, tonie_model: other.model, claimed: true });
  cloud.place("AAAA00000002", chipId(0x181), { source: twin.source, tonie_model: twin.model, claimed: true });
  cloud.place("AAAA00000002", chipId(0x182), { tonie_model: ready[4]!.model, claimed: true });
  cloud.place("AAAA00000002", chipId(0x200)); cloud.place("AAAA00000002", chipId(0x201));
  // Files that were there before TeddyGator, and what a bought figure has loaded.
  cloud.state.dirs.add("by/audioID"); const audio = [...cloud.state.files].find(([name]) => name.endsWith(".taf"))![1];
  for (let n = 1; n <= 9; n++) { const name = `by/audioID/wurzel${n}.taf`; cloud.state.files.set(name, audio); cloud.state.custom.push({ model: `Wurzel ${n}`, series: "Wurzel und Wicht", episodes: `Folge ${n}` }); cloud.state.info[name] = { model: `Wurzel ${n}`, series: "Wurzel und Wicht", episode: `Folge ${n}`, picture: "", tracks: ["Der Anfang", "Das Ende"] }; if (n < 7) cloud.place("AAAA00000002", chipId(0x300 + n), { source: `lib://${name}`, tonie_model: `Wurzel ${n}` }); }
  cloud.state.files.set("by/audioID/170.taf", audio); cloud.state.info["by/audioID/170.taf"] = { model: "10-7", series: "Gekaufter Drache", episode: "", picture: "", tracks: [] };
  cloud.state.files.set("by/audioID/171.taf", audio); cloud.place("AAAA00000002", chipId(0x320), { source: "lib://by/audioID/171.taf", cloud_auth: "ab".repeat(32) });
  cloud.state.encodeMs = 6000;
  app.store.saveSettings({ audiobookshelfLibraries: null }); // so the question can be tried
}
/** Plays the part of the hand that puts a chip on the box: /place?chip=empty|used|bought|unsure, /box?online=0|1, /cloud?up=0 */
// Starts above every chip that is placed beforehand, so the first one is already the kind that was asked for.
let fresh = 0x400;
Bun.serve({ port: Number(server.port) + 1, hostname: "0.0.0.0", fetch(request) {
  const url = new URL(request.url), kind = url.searchParams.get("chip");
  if (url.pathname === "/place") cloud.place("AAAA00000001", chipId(++fresh), kind === "used" ? { source: "lib://old/lullabies.taf", tonie_model: "Schlaflieder" } : kind === "bought" ? { cloud_auth: "ab".repeat(32) } : kind === "unsure" ? { cloud_auth: "" } : {});
  if (url.pathname === "/box") cloud.state.online.AAAA00000001 = url.searchParams.get("online") === "1";
  if (url.pathname === "/newbox") cloud.state.boxes.push({ ID: "AAAA00000003", boxName: "Gartenhaus", boxModel: "" });
  if (url.pathname === "/fail") cloud.state.failWrites = url.searchParams.get("on") === "1";
  return new Response("OK");
} });
console.log(`Demo hand on port ${Number(server.port) + 1}`);
