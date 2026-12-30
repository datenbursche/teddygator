/** Read-only client for Navidrome. It speaks the Subsonic protocol. */
import { createHash } from "node:crypto";
import type { Book, BookDetail } from "./audiobookshelf.ts";
import { sortAlbums } from "./order.ts";
import { ask, part, SourceError, type Source } from "./sources.ts";

export interface Song { id: string; title: string; by: string; album: string; seconds: number }
/** `year` is 0 when nobody wrote it down. */
export interface Album { id: string; title: string; by: string; byId: string; year: number; seconds: number; count: number }
export interface Artist { id: string; name: string; count: number; /** Id of an album whose picture stands for them. */ cover: string }
/** What endless music can be made of. */
export interface Music { playlists: Album[]; albums: Album[] }
export type AlbumOrder = "added" | "newest" | "oldest" | "title";
export type SongPlace = "all" | "title" | "artist";
const PAGE = 500;

export class Navidrome implements Source {
  private known?: { key: string; at: number; albums: Promise<Album[]> };
  constructor(private config: () => { url: string; user: string; password: string }) {}
  get configured(): boolean { const { url, user, password } = this.config(); return !!url && !!user && !!password; }

  /** Sent as a form, so that nothing of the account ends up in the log of a proxy. The password itself is never sent. */
  private request(method: string, values: Record<string, string>, timeoutMs?: number, range?: string): Promise<Response> {
    const { url, user, password } = this.config(), salt = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const body = new URLSearchParams({ u: user, s: salt, t: createHash("md5").update(password + salt).digest("hex"), v: "1.16.1", c: "TeddyGator", f: "json", ...values });
    return ask("navidrome", `${url.replace(/\/+$/, "")}/rest/${method}`, { method: "POST", body, headers: part(range) }, timeoutMs);
  }
  private async json(method: string, values: Record<string, string> = {}): Promise<any> {
    const answer = ((await (await this.request(method, values)).json().catch(() => ({}))) as any)["subsonic-response"];
    // Subsonic numbers its problems: 40 and 41 are a wrong name or password, 50 is an account that may not do this. No such answer at all means that something else lives at this address.
    const problem = Number(answer?.error?.code);
    if (answer?.status !== "ok") throw new SourceError("navidrome", answer?.error?.message ?? "Navidrome sent something unexpected", !answer ? 404 : problem === 40 || problem === 41 ? 401 : problem === 50 ? 403 : undefined);
    return answer;
  }
  /** Whether address, name and password are right. */
  check = async (): Promise<void> => void (await this.json("ping"));
  /** Problems arrive as JSON with status 200, also where a file was asked for. */
  private async file(method: string, values: Record<string, string>, timeoutMs?: number, range?: string): Promise<Response> {
    const response = await this.request(method, values, timeoutMs, range);
    if (/json|xml/.test(response.headers.get("content-type") ?? "")) throw new SourceError("navidrome", "Navidrome did not send the file");
    return response;
  }

  /** Every album, the latest addition first. Kept for a minute, because going back and forth asks for it again and again. */
  private albums(): Promise<Album[]> {
    const { url, user } = this.config(), key = JSON.stringify([url, user]);
    if (this.known?.key === key && Date.now() - this.known.at < 60_000) return this.known.albums;
    const albums = (async () => {
      const all: Album[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const page = (await this.json("getAlbumList2", { type: "newest", size: String(PAGE), offset: String(offset) })).albumList2?.album ?? [];
        all.push(...page.map(toAlbum));
        if (page.length < PAGE) return all;
      }
    })();
    this.known = { key, at: Date.now(), albums };
    albums.catch(() => { if (this.known?.albums === albums) this.known = undefined; });
    return albums;
  }
  private toArtists = (artists: any[], albums: Album[]): Artist[] => {
    const covers = new Map<string, string>();
    for (const album of albums) if (!covers.has(album.byId)) covers.set(album.byId, album.id);
    return artists.filter((artist) => artist.albumCount > 0).map((artist) => ({ id: String(artist.id), name: String(artist.name), count: artist.albumCount, cover: covers.get(String(artist.id)) ?? "" }));
  };
  /** What came last, and everybody who has an album. */
  async overview(): Promise<{ added: Album[]; total: number; artists: Artist[] }> {
    const [albums, answer] = await Promise.all([this.albums(), this.json("getArtists")]);
    const artists = this.toArtists((answer.artists?.index ?? []).flatMap((entry: any) => entry.artist ?? []), albums);
    return { added: albums.slice(0, 12), total: albums.length, artists: artists.sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true })) };
  }
  async allAlbums(order: AlbumOrder, count: number): Promise<{ total: number; albums: Album[] }> {
    const albums = await this.albums();
    return { total: albums.length, albums: sortAlbums(albums, order).slice(0, count) };
  }
  /** Artists and albums that fit. Songs have a search of their own. */
  async find(search: string): Promise<{ artists: Artist[]; albums: Album[] }> {
    const [albums, answer] = await Promise.all([this.albums(), this.json("search3", { query: search, songCount: "0", albumCount: "100", artistCount: "30" })]), found = answer.searchResult3 ?? {};
    return { artists: this.toArtists(found.artist ?? [], albums), albums: (found.album ?? []).map(toAlbum) };
  }
  async artist(id: string): Promise<{ name: string; albums: Album[] }> {
    const { artist } = await this.json("getArtist", { id });
    return { name: String(artist.name), albums: (artist.album ?? []).map(toAlbum) };
  }
  async album(id: string): Promise<{ album: Album; songs: Song[] }> {
    const { album } = await this.json("getAlbum", { id: id.replace(/^album-/, "") });
    return { album: toAlbum(album), songs: (album.song ?? []).map(toSong) };
  }
  /** The server also finds words in the name of the album. Whoever asks for a title or an artist gets only those. */
  async findSongs(search: string, place: SongPlace): Promise<Song[]> {
    const words = plain(search).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const { searchResult3: found } = await this.json("search3", { query: search, songCount: place === "all" ? "100" : "500", albumCount: "0", artistCount: "0" });
    const fits = (song: Song) => { const text = plain(place === "title" ? song.title : place === "artist" ? song.by : `${song.title} ${song.by}`); return words.every((word) => text.includes(word)); };
    return (found?.song ?? []).map(toSong).filter(fits).slice(0, 100);
  }

  /** The newest albums and all playlists, or everything that fits the search. */
  async browse(search: string): Promise<Music> {
    const [lists, albums] = await Promise.all([this.json("getPlaylists"), search ? this.find(search).then((found) => found.albums) : this.albums().then((all) => all.slice(0, 60))]);
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return {
      playlists: (lists.playlists?.playlist ?? []).filter((list: any) => list.songCount > 0 && words.every((word) => String(list.name).toLowerCase().includes(word))).map((list: any) => ({ id: `list-${list.id}`, title: list.name, by: "", byId: "", year: 0, seconds: list.duration ?? 0, count: list.songCount })),
      albums,
    };
  }

  private async content(id: string): Promise<{ title: string; by: string; songs: any[] }> {
    const [, kind, key] = id.match(/^(album|list|song)-(.+)$/) ?? [];
    if (!kind) throw new SourceError("navidrome", "Unknown id");
    if (kind === "song") { const { song } = await this.json("getSong", { id: key! }); return { title: song.title, by: song.artist ?? "", songs: [song] }; }
    if (kind === "album") { const { album } = await this.json("getAlbum", { id: key! }); return { title: album.name, by: album.artist ?? "", songs: album.song ?? [] }; }
    const { playlist } = await this.json("getPlaylist", { id: key! });
    return { title: playlist.name, by: "", songs: playlist.entry ?? [] };
  }

  songs = async (id: string): Promise<Song[]> => (await this.content(id)).songs.map(toSong);

  async detail(id: string): Promise<BookDetail> {
    const { title, by, songs } = await this.content(id);
    // Only whole seconds are known. Over many songs that adds up, so the files are measured.
    const files = songs.map((song) => ({ ino: String(song.id), ext: String(song.suffix || "mp3").toLowerCase().replace(/[^a-z0-9]/g, ""), size: typeof song.size === "number" ? song.size : null, seconds: song.duration ?? 0, title: String(song.title ?? "") }));
    return { id, title: String(title ?? ""), author: by, path: "", series: "", libraryId: "", addedAt: 0, seconds: files.reduce((sum, file) => sum + file.seconds, 0), audioFiles: files.length, measure: true, files, chapters: [] };
  }
  download = (_id: string, song: string, range?: string) => this.file("stream", { id: song, format: "raw" }, 280_000, range);
  cover = (id: string, width?: number) => this.file("getCoverArt", { id: id.replace(/^\w+?-/, ""), ...(width ? { size: String(width) } : {}) }, 60_000);
  /** Everything there is a picture of on the page for adding. */
  pictures = async (): Promise<string[]> => (await this.albums()).map((album) => album.id);
  /** Music is put together by hand. Nothing here is followed. */
  episodes = async (): Promise<Book[]> => [];
}
const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const toAlbum = (album: any): Album => ({ id: `album-${album.id}`, title: String(album.name ?? ""), by: String(album.artist ?? ""), byId: String(album.artistId ?? ""), year: Number(album.year) || 0, seconds: album.duration ?? 0, count: album.songCount ?? 0 });
const toSong = (song: any): Song => ({ id: `song-${song.id}`, title: String(song.title ?? ""), by: String(song.artist ?? ""), album: String(song.album ?? ""), seconds: song.duration ?? 0 });
