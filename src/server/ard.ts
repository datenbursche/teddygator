/** Read-only client for the public ARD Sounds, the former ARD Audiothek, whose interface still answers under the old name. No account, no key. */
import type { Book, BookDetail, SeriesRule } from "./audiobookshelf.ts";
import { ask, part, SourceError, type Source } from "./sources.ts";

export interface Show { id: string; title: string; about: string; count: number; cover: string }

const CHILDREN = "42914714";
/** Some programmes have more than a thousand episodes. Older ones than these are not offered. */
export const MAX_EPISODES = 200;
/** Addresses of pictures that are kept in mind. Enough for every programme somebody looks at, and it does not grow with every search. */
const PICTURES = 3000;
const PICTURE = "image{url url1X1}", SHOW = `id title synopsis numberOfElements lastItemAdded ${PICTURE}`, EPISODE = `id title duration publishDate isPublished audios{downloadUrl} ${PICTURE}`;

export class Ard implements Source {
  private pictures = new Map<string, string>();
  private list?: { at: number; shows: Promise<Show[]> };
  constructor(private on: () => boolean, private api = "https://api.ardaudiothek.de") {}
  get configured(): boolean { return this.on(); }

  private async query(query: string, variables: Record<string, string>): Promise<any> {
    if (!this.on()) throw new SourceError("ard", "ARD Sounds is switched off");
    const response = await ask("ard", `${this.api}/graphql`, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "podcast-client/1.0" }, body: JSON.stringify({ query, variables }) });
    const { data } = (await response.json().catch(() => ({}))) as { data?: any };
    if (!data) throw new SourceError("ard", "ARD Sounds sent no data");
    return data;
  }

  private show = (raw: any): Show => {
    this.remember(`show-${raw.id}`, raw);
    return { id: String(raw.id), title: String(raw.title ?? "").trim(), about: String(raw.synopsis ?? ""), count: raw.numberOfElements ?? 0, cover: `show-${raw.id}` };
  };
  /** The programmes for children, the ones with the latest news first. */
  private children(): Promise<Show[]> {
    if (this.list && Date.now() - this.list.at < 10 * 60_000) return this.list.shows;
    const shows = this.query(`query($id:ID!){editorialCategory(id:$id){programSets(first:200){nodes{${SHOW}}}}}`, { id: CHILDREN })
      .then((data) => (data.editorialCategory?.programSets?.nodes ?? []).filter(filled).sort((a: any, b: any) => String(b.lastItemAdded ?? "").localeCompare(String(a.lastItemAdded ?? ""))).map(this.show));
    this.list = { at: Date.now(), shows };
    shows.catch(() => { if (this.list?.shows === shows) this.list = undefined; });
    return shows;
  }
  /** The search of the ARD knows whole words only, so what fits among the programmes for children comes first. */
  async shows(search: string): Promise<Show[]> {
    const children = await this.children();
    if (!search) return children;
    const words = plain(search).split(/\s+/), near = children.filter((show) => words.every((word) => plain(show.title).includes(word)));
    const nodes: any[] = (await this.query(`query($q:String!){search(query:$q,limit:48){programSets{nodes{${SHOW}}}}}`, { q: search })).search?.programSets?.nodes ?? [];
    return [...near, ...nodes.filter(filled).map(this.show).filter((show) => !near.some((entry) => entry.id === show.id))];
  }

  /** Oldest first. Announced episodes and those the ARD does not release for download are left out. */
  async episodes(rule: SeriesRule): Promise<Book[]> {
    const { programSet } = await this.query(`query($id:ID!){programSet(id:$id){${SHOW} items(first:${MAX_EPISODES},orderBy:PUBLISH_DATE_DESC){nodes{${EPISODE}}}}}`, { id: rule.value });
    if (!programSet) throw new SourceError("ard", "The programme does not exist any more");
    const { title } = this.show(programSet);
    return (programSet.items?.nodes ?? []).filter(released).map((node: any) => this.book(node, title)).sort((a: Book, b: Book) => a.addedAt - b.addedAt);
  }

  private book(node: any, show = ""): Book {
    this.remember(`ard-${node.id}`, node);
    return { id: `ard-${node.id}`, title: cleanTitle(node.title), author: show, path: "", series: show, libraryId: "", seconds: node.duration ?? 0, addedAt: Date.parse(node.publishDate) || 0, audioFiles: 1 };
  }

  private async episode(id: string): Promise<any> {
    const { item } = await this.query(`query($id:ID!){item(id:$id){${EPISODE} programSet{title}}}`, { id: id.replace(/^ard-/, "") });
    if (!item || !released(item)) throw new SourceError("ard", "The episode is not available any more");
    return item;
  }
  async detail(id: string): Promise<BookDetail> {
    const node = await this.episode(id), book = this.book(node, node.programSet?.title), ext = new URL(audioOf(node)!).pathname.match(/\.(mp3|m4a|mp4|aac|ogg|opus)$/i)?.[1] ?? "mp3";
    // The announced length is off by some seconds now and then, so the file itself is measured.
    return { ...book, measure: true, chapters: [], files: [{ ino: "0", ext: ext.toLowerCase(), size: null, seconds: book.seconds, title: book.title }] };
  }
  /** Listening asks for it again and again. */
  private sounds = new Map<string, { url: string; until: number }>();
  private async sound(id: string): Promise<string> {
    const known = this.sounds.get(id);
    if (known && known.until > Date.now()) return known.url;
    const url = audioOf(await this.episode(id))!;
    if (this.sounds.size > 200) this.sounds.clear();
    this.sounds.set(id, { url, until: Date.now() + 10 * 60_000 });
    return url;
  }
  download = async (id: string, _ino?: string, range?: string) => ask("ard", await this.sound(id), { headers: { "User-Agent": "podcast-client/1.0", ...part(range) } }, 280_000);

  async cover(id: string, width = 800): Promise<Response> {
    if (!this.pictures.has(id)) {
      const number = id.replace(/^\w+-/, "");
      if (id.startsWith("show-")) { const { programSet } = await this.query(`query($id:ID!){programSet(id:$id){${SHOW}}}`, { id: number }); if (programSet) this.show(programSet); }
      else this.book(await this.episode(id));
    }
    const url = this.pictures.get(id);
    if (!url) throw new SourceError("ard", "There is no picture");
    return ask("ard", url.replace("{width}", String(width)), { headers: { "User-Agent": "podcast-client/1.0" } });
  }
  private remember(id: string, node: any): void {
    const url = node.image?.url1X1 || node.image?.url;
    if (typeof url !== "string" || !/^https?:\/\//.test(url)) return;
    // Put at the end again, so the ones asked for longest ago go first.
    this.pictures.delete(id);
    this.pictures.set(id, url);
    for (const old of this.pictures.keys()) { if (this.pictures.size <= PICTURES) break; this.pictures.delete(old); }
  }
}

const filled = (node: any) => node.numberOfElements > 0;
/** "Sandmann" also finds "Sandmännchen". */
const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
/** An episode has several addresses, and only those marked for download may be fetched. */
const audioOf = (node: any): string | undefined => (node.audios ?? []).map((audio: any) => audio?.downloadUrl).find((url: unknown) => typeof url === "string" && /^https?:\/\//.test(url));
const released = (node: any) => node.isPublished !== false && !!audioOf(node) && Date.parse(node.publishDate) <= Date.now();
/** "Der Fuchs | Eine Gute-Nacht-Geschichte ab 5 Jahren" would never fit on a label. */
const cleanTitle = (title: unknown) => String(title ?? "").replace(/\s*\|[^|]*\bab \d+ Jahren\b.*$/i, "").trim();
