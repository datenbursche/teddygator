/** In-memory stand-ins for TeddyCloud and Audiobookshelf. All titles and pictures are invented. */
import type { ChipContent } from "../src/server/teddycloud.ts";

const EMPTY = "0".repeat(64);
export const chipId = (n: number) => `${n.toString(16).padStart(8, "0")}500304e0`;
export const emptyChip = (): ChipContent => ({ source: "", tonie_model: "", live: false, nocloud: true, hide: false, claimed: false, cloud_auth: EMPTY });

/** One Ogg page header whose position says how long the audio is. */
export function ogg(seconds: number): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x4f, 0x67, 0x67, 0x53], 20);
  new DataView(bytes.buffer).setBigInt64(26, BigInt(Math.round(seconds * 48_000)), true);
  return bytes;
}

export function fakeCloud() {
  const files = new Map<string, { data: Uint8Array; seconds: number; tracks: number }>(), dirs = new Set<string>(["by"]);
  const state = {
    boxes: [{ ID: "AAAA00000001", boxName: "Kinderzimmer", boxModel: "03-0009" }, { ID: "AAAA00000002", boxName: "Reisebox", boxModel: "03-0009" }],
    online: { AAAA00000001: true } as Record<string, boolean>, last: {} as Record<string, string>, chips: new Map<string, ChipContent>(), custom: [] as any[], info: {} as Record<string, any>,
    lostSeconds: 0, failWrites: false, loseAnswer: false, noTracks: false, encodeMs: 0, tagsMs: 0, tagsAsked: 0, writes: [] as string[], files, dirs,
    /** Chips with a sound file right in their folder, which their entry does not name. */ sound: new Set<string>(), /** Chips whose entry lacks fields. */ broken: new Set<string>(), /** The list of chips comes without chips, or without the list. */ tagsAnswer: null as object | null,
    /** After the next write, chips cannot be read. */ blindAfterWrite: false, blind: false, chipAsked: 0, filesAsked: 0, ranges: [] as string[], secondsOf: (_data: Uint8Array) => 60,
  };
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1", idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url), path = url.pathname, box = url.searchParams.get("overlay") ?? "";
      if (/%2f/i.test(request.url)) return new Response("like the real one", { status: 500 });
      if (path === "/api/getBoxes") return Response.json({ boxes: state.boxes });
      if (path.endsWith("/internal.online")) return new Response(String(!!state.online[box]));
      if (path.endsWith("/internal.last_ruid")) return new Response(state.last[box] ?? "0".repeat(16));
      if (path.endsWith("/internal.last_ruid_time")) return new Response(state.last[box] ? "1798396988" : "0");
      if (path.startsWith("/content/json/get/")) {
        state.chipAsked++;
        if (state.blind) return new Response("busy", { status: 500 });
        if (state.broken.has(path.split("/").at(-1)!)) return Response.json({ source: "" });
        return Response.json(state.chips.get(path.split("/").at(-1)!) ?? emptyChip());
      }
      if (path.startsWith("/content/json/set/")) {
        if (state.failWrites) return new Response("no", { status: 500 });
        const ruid = path.split("/").at(-1)!, form = new URLSearchParams(await request.text()), chip = state.chips.get(ruid) ?? emptyChip();
        state.chips.set(ruid, { ...chip, source: form.get("source") ?? chip.source, tonie_model: form.get("tonie_model") ?? chip.tonie_model, claimed: form.get("claimed") === "true", live: form.get("live") === "true", nocloud: form.get("nocloud") === "true" });
        state.writes.push(ruid);
        if (state.blindAfterWrite) state.blind = true;
        if (state.loseAnswer) return new Response("lost", { status: 500 });
        return new Response("OK");
      }
      if (path === "/api/getTagIndex") { state.tagsAsked++; await Bun.sleep(state.tagsMs); }
      if (path === "/api/getTagIndex" && state.tagsAnswer) return Response.json(state.tagsAnswer);
      if (path === "/api/getTagIndex") return Response.json({ tags: [...state.chips].map(([ruid, chip]) => {
        const entry = state.custom.find((tonie) => tonie.model === chip.tonie_model);
        return { ruid, type: "tag", valid: !!chip.source || state.sound.has(ruid), exists: !!chip.source || state.sound.has(ruid), live: false, claimed: chip.claimed, hide: chip.hide, source: chip.source, tonieInfo: { model: chip.tonie_model, series: entry?.series ?? "", episode: entry?.episodes ?? "", picture: entry?.pic ?? "", tracks: entry?.tracks ?? [] } };
      }) });
      if (path === "/api/toniesCustomJson") return Response.json(state.custom);
      if (path === "/api/toniesCustomJsonUpsert") { const entry: any = await request.json(); state.custom = [...state.custom.filter((tonie) => tonie.model !== entry.model), entry]; return new Response("OK"); }
      if (path === "/api/fileIndexV2") {
        state.filesAsked++;
        const dir = url.searchParams.get("path") ?? "", prefix = dir ? `${dir}/` : "";
        const inside = (name: string) => name.startsWith(prefix) && name !== dir && !name.slice(prefix.length).includes("/");
        return Response.json({ files: [
          ...[...dirs].filter(inside).map((name) => ({ name: name.slice(prefix.length), size: 0, isDir: true })),
          ...[...files].filter(([name]) => inside(name)).map(([name, file]) => ({ name: name.slice(prefix.length), size: file.data.length, isDir: false, tonieInfo: state.info[name] ?? null, ...(name.endsWith(".taf") ? { tafHeader: { audioId: 1234, sha1Hash: "ABCD", ...(state.noTracks ? {} : { trackSeconds: Array(file.tracks).fill(0) }) } } : {}) })),
        ] });
      }
      if (path === "/api/dirCreate") { const name = await request.text(); if (dirs.has(name)) return new Response("exists", { status: 500 }); dirs.add(name); return new Response("OK"); }
      if (path === "/api/fileUpload" && !request.headers.has("content-length")) return new Response("like the real one", { status: 500 });
      if (path === "/api/fileUpload") { for (const [name, file] of (await request.formData()).entries()) { const data = new Uint8Array(await (file as unknown as File).arrayBuffer()); files.set(`${url.searchParams.get("path")}/${name}`, { data, seconds: state.secondsOf(data), tracks: 1 }); } return new Response("OK"); }
      if (path === "/api/fileEncode") {
        const form = new URLSearchParams(await request.text()), sources = form.getAll("source");
        await Bun.sleep(state.encodeMs);
        const seconds = sources.reduce((sum, name) => sum + files.get(name)!.seconds, 0) - state.lostSeconds;
        files.set(form.get("target")!, { data: ogg(seconds), seconds, tracks: sources.length });
        return new Response("OK");
      }
      if (path === "/api/fileDelete") { files.delete(await request.text()); return new Response("OK"); }
      if (path === "/api/dirDelete") { const name = await request.text(); if ([...files.keys()].some((file) => file.startsWith(`${name}/`))) return new Response("not empty", { status: 500 }); dirs.delete(name); return new Response("OK"); }
      const name = decodeURIComponent(path.replace(/^\/(content|library)\//, "")), file = files.get(name);
      const from = Number(request.headers.get("range")?.match(/^bytes=(\d+)-$/)?.[1] ?? NaN);
      if (request.headers.has("range")) state.ranges.push(request.headers.get("range")!);
      if (file && from >= 0) return new Response(file.data.subarray(from) as unknown as BodyInit, { status: 206, headers: { "Content-Range": `bytes ${from}-${file.data.length - 1}/${file.data.length}` } });
      return file ? new Response(file.data as unknown as BodyInit, { headers: { "Content-Type": /\.png$/.test(name) ? "image/png" : "application/octet-stream" } }) : new Response("missing", { status: 404 });
    },
  });
  const place = (box: string, ruid: string, chip?: Partial<ChipContent>) => { if (!state.chips.has(ruid)) state.chips.set(ruid, { ...emptyChip(), ...chip }); state.last[box] = ruid; };
  return { state, place, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

export interface FakeBook { id: string; title: string; author: string; series?: string; cover: string | Uint8Array; chapters: [string, number][]; singleFile?: boolean; broken?: boolean; library?: string; addedAt?: number; /** What the source claims as the ending of its files. */ ext?: string }
export const TOKEN = "test-token";

export function fakeShelf(books: FakeBook[], libraries = [{ id: "kids", name: "Kinder" }]) {
  const item = (book: FakeBook, full: boolean) => {
    let at = 0;
    const chapters = book.chapters.map(([title, seconds]) => ({ title, start: at, end: (at += seconds) }));
    const parts = book.singleFile ? [[book.title, at] as [string, number]] : book.chapters;
    return {
      id: book.id, libraryId: book.library ?? "kids", relPath: `${book.author}/${book.title}`, addedAt: book.addedAt ?? 0,
      media: { duration: at, numAudioFiles: parts.length, metadata: { title: book.title, authorName: book.author, seriesName: book.series ?? "" },
        ...(full ? { chapters, audioFiles: parts.map(([title, seconds], index) => ({ index: index + 1, ino: String(index), duration: seconds, metadata: { filename: `${index + 1}.mp3`, ext: book.ext ?? ".mp3", size: 10 }, metaTags: { tagTitle: title } })) } : {}) },
    };
  };
  const state = { detailMs: 0, coverMs: 0, covers: 0, mostCovers: 0, /** Whether the user of the key may download. */ download: true, /** Answers every file with this status instead. */ fileStatus: 0 };
  let coversNow = 0;
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response("no", { status: 401 });
      if (path === "/api/me") return Response.json({ id: "u", permissions: { download: state.download } });
      if (path === "/api/libraries") return Response.json({ libraries: [...libraries.map((library) => ({ ...library, mediaType: "book" })), { id: "pods", mediaType: "podcast" }] });
      const library = path.match(/^\/api\/libraries\/(\w+)\/items$/)?.[1];
      if (library) return Response.json({ results: books.filter((book) => (book.library ?? "kids") === library).map((book) => item(book, false)) });
      const [, , , id, kind, ino] = path.split("/"), book = books.find((entry) => entry.id === id);
      if (!book || (book.broken && !kind)) return new Response("no", { status: 404 });
      if (kind === "cover") { state.covers++; state.mostCovers = Math.max(state.mostCovers, ++coversNow); await Bun.sleep(state.coverMs); coversNow--; }
      if (kind === "cover") return new Response(book.cover as BodyInit, { headers: { "Content-Type": "image/png" } });
      if (kind === "file" && state.fileStatus) return new Response("no", { status: state.fileStatus });
      if (kind === "file") { const data = new Uint8Array(10); new DataView(data.buffer).setFloat64(0, book.singleFile ? 0 : book.chapters[Number(ino)]![1]); return new Response(data); }
      await Bun.sleep(state.detailMs);
      return Response.json(item(book, true));
    },
  });
  return { books, libraries, state, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

export interface FakeEpisode { id: string; title: string; seconds: number; at: number; locked?: boolean }
export interface FakeShow { id: string; title: string; about?: string; children?: boolean; cover: string | Uint8Array; episodes: FakeEpisode[] }
const soundOf = (seconds: number) => { const data = new Uint8Array(10); new DataView(data.buffer).setFloat64(0, seconds); return data; };

/** Answers the four questions we ask the ARD Audiothek. */
export function fakeArd(shows: FakeShow[]) {
  const state = { down: false, asked: 0 };
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url), [, kind, id] = url.pathname.split("/");
      state.asked++;
      if (state.down) return new Response("no", { status: 503 });
      const picture = (show: FakeShow) => ({ url1X1: `${url.origin}/picture/${show.id}?w={width}` });
      const all = shows.flatMap((show) => show.episodes.map((episode) => ({ show, episode })));
      if (kind === "picture") return new Response(shows.find((show) => show.id === id)!.cover as BodyInit, { headers: { "Content-Type": "image/png" } });
      if (kind === "audio") return new Response(soundOf(all.find(({ episode }) => `${episode.id}.mp3` === id)!.episode.seconds));
      const { query, variables } = (await request.json()) as any;
      const node = ({ show, episode }: (typeof all)[number]) => ({
        id: episode.id, title: episode.title, duration: Math.round(episode.seconds) + 4, publishDate: new Date(episode.at).toISOString(), isPublished: episode.at <= Date.now(), image: picture(show), programSet: { title: show.title },
        audios: [{ downloadUrl: null }, { downloadUrl: episode.locked ? null : `${url.origin}/audio/${episode.id}.mp3` }],
      });
      const head = (show: FakeShow) => ({ id: show.id, title: show.title, synopsis: show.about ?? "", numberOfElements: show.episodes.length, lastItemAdded: new Date(Math.max(0, ...show.episodes.map((entry) => entry.at))).toISOString(), image: picture(show) });
      if (query.includes("editorialCategory")) return Response.json({ data: { editorialCategory: { programSets: { nodes: shows.filter((show) => show.children !== false).map(head) } } } });
      if (query.includes("search(")) return Response.json({ data: { search: { programSets: { nodes: shows.filter((show) => show.title.toLowerCase().split(/\s+/).includes(variables.q.toLowerCase())).map(head) } } } });
      if (query.includes("item(")) { const found = all.find(({ episode }) => episode.id === variables.id); return Response.json({ data: { item: found ? node(found) : null } }); }
      const show = shows.find((entry) => entry.id === variables.id);
      return Response.json({ data: { programSet: show ? { ...head(show), items: { nodes: all.filter((entry) => entry.show === show).sort((a, b) => b.episode.at - a.episode.at).map(node) } } : null } });
    },
  });
  return { shows, state, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

export interface FakeAlbum { id: string; title: string; by: string; year?: number; cover: string | Uint8Array; songs: [string, number][] }
export const PASSWORD = "test-password";
const artistId = (name: string) => `ar${Bun.hash.crc32(name)}`;
export function fakeNavidrome(albums: FakeAlbum[], playlists: { id: string; name: string; songs: string[] }[] = []) {
  const state = { queries: [] as string[] };
  const songs = () => albums.flatMap((album) => album.songs.map(([title, seconds], i) => ({ id: `${album.id}${i}`, title, album: album.title, artist: album.by, duration: Math.round(seconds), size: 10, suffix: "flac", exact: seconds, cover: album.cover })));
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url), method = url.pathname.split("/").at(-1)!, form = new URLSearchParams(await request.text()), id = form.get("id") ?? "";
      state.queries.push(url.search);
      const send = (data: object) => Response.json({ "subsonic-response": { status: "ok", version: "1.16.1", ...data } });
      const fail = (message: string) => Response.json({ "subsonic-response": { status: "failed", error: { code: 40, message } } });
      if (form.get("t") !== new Bun.CryptoHasher("md5").update(PASSWORD + form.get("s")).digest("hex")) return fail("Wrong username or password");
      const list = songs(), head = (album: FakeAlbum) => ({ id: album.id, name: album.title, artist: album.by, artistId: artistId(album.by), ...(album.year ? { year: album.year } : {}), songCount: album.songs.length, duration: Math.round(album.songs.reduce((sum, [, s]) => sum + s, 0)) });
      const entries = (ids: string[]) => ids.flatMap((entry) => list.find((song) => song.id === entry) ?? []);
      const artists = [...new Set(albums.map((album) => album.by))].map((name) => ({ id: artistId(name), name, albumCount: albums.filter((album) => album.by === name).length }));
      if (method === "ping") return send({});
      if (method === "getAlbumList2") { const from = Number(form.get("offset") ?? 0); return send({ albumList2: { album: albums.slice(from, from + Math.min(500, Number(form.get("size") ?? 10))).map(head) } }); }
      if (method === "getArtists") return send({ artists: { index: artists.map((artist) => ({ name: artist.name[0], artist: [artist] })) } });
      if (method === "getArtist") { const artist = artists.find((entry) => entry.id === id); return artist ? send({ artist: { ...artist, album: albums.filter((album) => album.by === artist.name).map(head) } }) : fail("Not found"); }
      if (method === "getPlaylists") return send({ playlists: { playlist: playlists.map((entry) => ({ id: entry.id, name: entry.name, songCount: entry.songs.length, duration: 60 })) } });
      if (method === "search3") { const q = form.get("query")!.toLowerCase(), fits = (text: string) => text.toLowerCase().includes(q); return send({ searchResult3: { artist: artists.filter((artist) => fits(artist.name)), album: albums.filter((album) => fits(`${album.title} ${album.by}`)).map(head), song: list.filter((song) => fits(`${song.title} ${song.artist} ${song.album}`)) } }); }
      const album = albums.find((entry) => entry.id === id), song = list.find((entry) => entry.id === id), playlist = playlists.find((entry) => entry.id === id);
      if (method === "getAlbum" && album) return send({ album: { ...head(album), song: list.filter((entry) => entry.album === album.title) } });
      if (method === "getPlaylist" && playlist) return send({ playlist: { name: playlist.name, entry: entries(playlist.songs) } });
      if (method === "getSong" && song) return send({ song });
      if (method === "stream" && song) return new Response(soundOf(song.exact), { headers: { "Content-Type": "audio/flac" } });
      if (method === "getCoverArt") return new Response((album?.cover ?? song?.cover ?? entries(playlist?.songs ?? [])[0]?.cover) as BodyInit, { headers: { "Content-Type": "image/png" } });
      return fail("Not found");
    },
  });
  return { albums, playlists, state, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}
