/** HTTP interface. Every changing call needs the X-TeddyGator header, so other websites cannot trigger it. */
import { nextMoment, type Rhythm } from "./rhythm.ts";
import { Ard } from "./ard.ts";
import { Audiobookshelf, matchesRule, type Book, type SeriesRule } from "./audiobookshelf.ts";
import { coverOf, fingerprint, Library, MAX_CHAPTERS, PrepareError, selected, type Meter, type Splitter } from "./library.ts";
import { Covers } from "./covers.ts";
import { Broadcaster, findStream, LiveError, stations, type Live } from "./live.ts";
import { classify, Mapping, MappingError } from "./mapping.ts";
import { Navidrome, type AlbumOrder, type SongPlace } from "./navidrome.ts";
import { isArd, isMusic, isOwn, SourceError, Sources } from "./sources.ts";
import { PRESETS, type Preset } from "./sound.ts";
import type { Item, Settings, Store } from "./store.ts";
import { uploadCover, UploadError, uploadId, Uploads, type Upload } from "./uploads.ts";
import { nameOf, storedName, type StoredFile } from "./stories.ts";
import { Known } from "./known.ts";
import { type Channel, Notices, NotifyError, NOTIFY_KINDS, targets } from "./notify.ts";
import { isFinishedFile, Listening } from "./listen.ts";
import { isBlank, isBought, RUID, TeddyCloud, TeddyCloudError, type Box } from "./teddycloud.ts";

class HttpError extends Error { constructor(public status: number, public code: string) { super(code); } }
function need(ok: unknown, code: string, status = 400): asserts ok { if (!ok) throw new HttpError(status, code); }
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
const httpUrl = (value: string) => { try { return /^https?:$/.test(new URL(value).protocol); } catch { return false; } };

export interface AppOptions { store: Store; workDir: string; /** Where own recordings are kept. */ uploadDir?: string; /** Where small copies of the covers are kept. */ coverDir?: string; split?: Splitter; measure?: Meter; /** Only the tests ask somebody else. */ ardApi?: string; radioApi?: string; /** Endless content may go on chips. Off, because TeddyCloud 0.7.1 crashes when such a chip is taken off and put back (toniebox-reverse-engineering/teddycloud#606). */ liveChips?: boolean; /** Address TeddyCloud reaches this service at, if not the one in the browser. */ publicUrl?: string; live?: ConstructorParameters<typeof Broadcaster>[3]; assets: (path: string) => Response | null | Promise<Response | null> }

export function createApp({ store, workDir, uploadDir = `${workDir}-uploads`, coverDir = `${workDir}-covers`, split, measure, ardApi, radioApi, liveChips = false, publicUrl, live: liveOptions, assets }: AppOptions) {
  const cloud = new TeddyCloud(() => store.settings().teddycloudUrl);
  const books = new Audiobookshelf(() => { const s = store.settings(); return { url: s.audiobookshelfUrl, token: s.audiobookshelfToken, libraries: s.audiobookshelfLibraries }; });
  const ard = new Ard(() => store.settings().ardOn, ardApi);
  const music = new Navidrome(() => { const s = store.settings(); return { url: s.navidromeUrl, user: s.navidromeUser, password: s.navidromePassword }; });
  const uploads = new Uploads(store, uploadDir, { ready: async (upload) => void (await library.addOwn(`own-${upload.id}`, uploadCover(upload))), onShelf: (id) => !!shelfItem(id) });
  const shelfItem = (id: string) => store.items().find((item) => uploadId(item.parts[0]?.bookId ?? "") === id);
  const uploadView = (upload: Upload) => ({ ...upload, tracks: upload.tracks.map(({ made, ...track }) => ({ ...track, polished: made?.seconds ?? null })), item: shelfItem(upload.id)?.id ?? null });
  const sources = new Sources(books, ard, music, uploads);
  const covers = new Covers(coverDir, sources.of, (id) => { const s = store.settings(); return isArd(id) ? "ard" : isMusic(id) ? `${s.navidromeUrl} ${s.navidromeUser}` : s.audiobookshelfUrl; });
  const library = new Library(store, cloud, sources, workDir, split, measure);
  const notices = new Notices(store);
  const listening = new Listening(cloud, sources);
  const broadcaster = new Broadcaster(store, sources, workDir, liveOptions);
  const sessions = new Map<string, number>();
  /** From here on the round writes nothing more. */
  const endMapping = async () => { const old = mapping; mapping = null; forgetTags(); await old?.stop(); };
  let mapping: Mapping | null = null, mappingSeen = 0, mappingPolled = 0;
  let boxCache: { at: number; boxes: Box[] } | null = null;
  const tagLists = new Map<string, Known<Awaited<ReturnType<TeddyCloud["tags"]>>>>(), forgetTags = () => tagLists.forEach((list) => list.touch());

  const boxes = async (fresh = false) => {
    if (!fresh && boxCache && Date.now() - boxCache.at < 3_000) return boxCache.boxes;
    const known = boxCache;
    try { boxCache = { at: Date.now(), boxes: await cloud.boxes() }; }
    catch (error) {
      // One late answer does not mean that TeddyCloud is gone.
      if (fresh || !known || Date.now() - known.at > 60_000 || !(error instanceof TeddyCloudError && error.code === "busy")) throw error;
      return known.boxes;
    }
    return boxCache.boxes;
  };
  const currentBox = (list: Box[]) => { const saved = store.settings().box; return list.find((box) => box.id === saved)?.id ?? (list.length === 1 ? list[0]!.id : null); };
  const tags = (box: string, otherwise?: Awaited<ReturnType<TeddyCloud["tags"]>>) => {
    const key = `${cloud.url} ${box}`;
    if (!tagLists.has(key)) tagLists.set(key, new Known(() => cloud.tags(box)));
    return tagLists.get(key)!.get(otherwise);
  };
  const publicSettings = () => {
    const { passwordHash, audiobookshelfToken, navidromePassword, notifyToken, notifyPage: _p, notifyLanguage: _l, knownBoxes: _, ...rest } = store.settings();
    return { ...rest, hasPassword: !!passwordHash, hasAudiobookshelfToken: !!audiobookshelfToken, hasNavidromePassword: !!navidromePassword, hasNotifyToken: !!notifyToken };
  };
  const cookie = (request: Request) => request.headers.get("cookie")?.match(/(?:^|;\s*)tg_session=([\w-]+)/)?.[1] ?? "";
  const signedIn = (request: Request) => !store.settings().passwordHash || (sessions.get(cookie(request)) ?? 0) > Date.now();

  async function state() {
    const settings = store.settings();
    let list: Box[] = [], connection: "ok" | "missing" | "unreachable" = settings.teddycloudUrl ? "ok" : "missing";
    let onChip: string[] = [];
    if (connection === "ok") try {
      list = await boxes();
      const box = currentBox(list) ?? list[0]?.id;
      if (box) onChip = [...new Set((await tags(box, [])).map((tag) => tag.source).filter(Boolean))];
    } catch { connection = "unreachable"; }
    let known = settings.knownBoxes;
    // The boxes of the first visit are the household, only later ones are news.
    if (!known.length && list.length) store.saveSettings({ knownBoxes: (known = list.map((box) => box.id)) });
    return {
      connection, boxes: list.map((box) => ({ ...box, isNew: !known.includes(box.id) })), box: currentBox(list), settings: publicSettings(), liveChips,
      series: store.series().map(({ skipped: _, ...series }) => ({ ...series, next: series.newest ? nextMoment(series) : null })), items: store.items().map((item) => ({ ...item, onChip: !!item.source && onChip.includes(item.source) })),
      mapping: mapping?.view() ?? null,
    };
  }

  /** Bought covers are not proxied: only pictures from the TeddyCloud library itself. */
  const chipView = async (box: string, only?: string) => {
    const items = store.items(), custom = await cloud.customTonies().catch(() => []), list = (await tags(box)).filter((tag) => tag.type === "tag" && RUID.test(tag.ruid) && (!only || tag.ruid === only));
    // Whether a chip is a bought figure is written on the chip only. Our own ones need no question. A few at a time, TeddyCloud drops connections otherwise.
    const bought = new Set<string>(), ask = list.filter((tag) => !items.some((item) => item.source && item.source === tag.source) && !custom.some((tonie) => tonie.model === tag.tonieInfo?.model));
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let tag = ask.pop(); tag; tag = ask.pop()) {
        const chip = await cloud.chip(tag.ruid, box);
        // Something is on it, but nothing proves a blank chip: then it is treated like a figure.
        if (isBought(chip) || ((tag.source || tag.tonieInfo?.model) && !isBlank(chip))) bought.add(tag.ruid);
      }
    }));
    return list.map((tag) => {
      const model = tag.tonieInfo?.model ?? "", item = items.find((entry) => entry.source && entry.source === tag.source);
      const entry = custom.find((tonie) => tonie.model === model);
      return {
        ruid: tag.ruid, source: tag.source, model, live: tag.live, exists: tag.exists, series: tag.tonieInfo?.series ?? "", episode: tag.tonieInfo?.episode ?? "",
        picture: tag.tonieInfo?.picture ?? "", tracks: tag.tonieInfo?.tracks ?? [], itemId: item?.id ?? null, own: !!entry, bought: bought.has(tag.ruid), claimed: tag.claimed, hidden: !!tag.hide,
        // Only our own stories are compared, because only there we know what belongs together.
        mismatch: !!item && !!model && item.model !== model ? { item: item.id } : null,
      };
    });
  };

  const fileLists = new Map<string, Known<Awaited<ReturnType<TeddyCloud["audioFiles"]>>>>();
  /** What lies in TeddyCloud without being one of our stories: files made elsewhere, and what bought figures have loaded. */
  const libraryView = async (): Promise<StoredFile[]> => {
    const list = await boxes();
    if (!fileLists.has(cloud.url)) fileLists.set(cloud.url, new Known(() => cloud.audioFiles()));
    // Always asked anew: a file deleted just now would otherwise show up as one made elsewhere.
    const lists = fileLists.get(cloud.url)!;
    lists.touch();
    const files = await lists.get(), custom = await cloud.customTonies().catch(() => []), chips: Awaited<ReturnType<typeof chipView>> = [];
    // A figure may be known to one box only, and its content must not pass for a file of our own.
    for (const box of list) chips.push(...(await chipView(box.id)));
    const ours = new Set([...store.items().flatMap((item) => [item.source, ...(item.old ?? []).map((entry) => entry.source)]), ...store.unfinished.all().map((entry) => `lib://${entry.path}`)]);
    return files.filter((file) => !ours.has(`lib://${file.path}`)).map((file) => {
      const source = `lib://${file.path}`, on = chips.filter((chip) => chip.source === source), named = on.find((chip) => chip.model), info = file.tonieInfo;
      const model = info?.model || named?.model || "", own = custom.some((tonie) => tonie.model === model);
      return {
        path: file.path, source, model, series: info?.series || named?.series || "", episode: info?.episode || named?.episode || "", picture: info?.picture || named?.picture || "", tracks: info?.tracks ?? named?.tracks ?? [],
        seconds: file.tafHeader!.lengthSeconds ?? 0, chips: new Set(on.map((chip) => chip.ruid)).size, kind: own ? "own" : model || on.some((chip) => chip.bought) ? "bought" : "file",
      };
    });
  };
  let placedCache: { key: string; until: number; view: object } | null = null;
  /** The chip placed last, with everything needed to show it. The page asks every few seconds, so the long list is read rarely. */
  const placed = async (box: string) => {
    const [ruid, at] = await Promise.all([cloud.lastChip(box), cloud.lastChipAt(box)]), key = `${box} ${ruid} ${at}`;
    if (!ruid) return { ruid: null };
    if (placedCache?.key === key && Date.now() < placedCache.until) return placedCache.view;
    if (placedCache?.key !== key) forgetTags();
    const kind = classify(await cloud.chip(ruid, box)), view = { ruid, at, kind, chip: (await chipView(box, ruid))[0] ?? null };
    placedCache = { key, until: Date.now() + 10_000, view };
    return view;
  };
  const written = () => { forgetTags(); placedCache = null; };
  /** Writes, and looks at the chip when the answer is lost: what counts is what is on it now. */
  const putOn = async (ruid: string, box: string, content: Parameters<TeddyCloud["writeChip"]>[2]) => {
    try { await cloud.writeChip(ruid, box, content); }
    catch (error) {
      const now = await cloud.chip(ruid, box).catch(() => null);
      if (!now || now.source !== content.source || now.tonie_model !== content.tonie_model) throw error;
    } finally { written(); }
  };
  /** While somebody fills chips, nobody else changes them. */
  const notFilling = () => need(!mapping || mapping.view().phase === "finished" || Date.now() - mappingPolled > 3_000, "in-use", 409);

  const body = async (request: Request): Promise<any> => { try { return (await request.json()) ?? {}; } catch { throw new HttpError(400, "bad-request"); } };
  const targetOf = (item: Item) => ({ id: item.id, source: item.source, model: item.model });
  const activeMapping = () => { need(mapping, "no-mapping", 409); return mapping; };

  type Handler = (request: Request, match: string[], url: URL) => Promise<Response> | Response;
  const routes: [string, RegExp, Handler][] = [
    ["GET", /^\/api\/health$/, () => json({ ok: true })],
    ["GET", /^\/api\/state$/, async () => json(await state())],
    ["PUT", /^\/api\/settings$/, async (request) => {
      const input = await body(request), patch: Partial<Settings> = {};
      for (const key of ["teddycloudUrl", "audiobookshelfUrl", "navidromeUrl"] as const) if (key in input) {
        need(typeof input[key] === "string" && (input[key] === "" || httpUrl(input[key])), "bad-url");
        patch[key] = input[key].trim().replace(/\/+$/, "");
      }
      if (typeof input.audiobookshelfToken === "string" && input.audiobookshelfToken) patch.audiobookshelfToken = input.audiobookshelfToken.trim();
      // A stored key must never be sent to a new address.
      if (patch.audiobookshelfUrl !== undefined && patch.audiobookshelfUrl !== store.settings().audiobookshelfUrl) {
        patch.audiobookshelfToken ??= "";
        patch.audiobookshelfLibraries = null;
      }
      if (typeof input.navidromeUser === "string") patch.navidromeUser = input.navidromeUser.trim();
      if (typeof input.navidromePassword === "string" && input.navidromePassword) patch.navidromePassword = input.navidromePassword;
      if (patch.navidromeUrl !== undefined && patch.navidromeUrl !== store.settings().navidromeUrl) patch.navidromePassword ??= "";
      if (typeof input.ardOn === "boolean") patch.ardOn = input.ardOn;
      if (["dark", "light", "auto"].includes(input.theme)) patch.theme = input.theme;
      if (["auto", "de", "en"].includes(input.language)) patch.language = input.language;
      if (typeof input.box === "string") { need((await boxes()).some((box) => box.id === input.box), "unknown-box"); patch.box = input.box; }
      const headers: Record<string, string> = {};
      if (typeof input.password === "string") {
        need(input.password === "" || input.password.length >= 8, "password-short");
        patch.passwordHash = input.password ? await Bun.password.hash(input.password) : "";
        sessions.clear();
        if (input.password) headers["Set-Cookie"] = session();
      }
      store.saveSettings(patch);
      if (patch.teddycloudUrl !== undefined) { boxCache = null; await endMapping(); }
      return json(publicSettings(), 200, headers);
    }],
    ["POST", /^\/api\/notify\/targets$/, async (request) => { const { url, token } = channelFrom({ ...(await body(request)), kind: "homeassistant" }); return json(await targets(url, token)); }],
    // Kept only once a test message got through, so nobody relies on something that never worked.
    ["PUT", /^\/api\/notify$/, async (request) => {
      const input = await body(request), channel = channelFrom(input), page = String(input.page ?? "").replace(/\/+$/, "");
      need(httpUrl(page) && (channel.kind !== "homeassistant" || channel.target), "bad-request");
      store.saveSettings({ notifyLanguage: input.language === "de" ? "de" : "en" });
      await notices.test(channel, page);
      store.saveSettings({ notifyKind: channel.kind, notifyUrl: channel.url, notifyToken: channel.token, notifyTarget: channel.target, notifyPage: page });
      return json(publicSettings());
    }],
    ["DELETE", /^\/api\/notify$/, () => { store.saveSettings({ notifyKind: "", notifyUrl: "", notifyToken: "", notifyTarget: "", notifyPage: "" }); return json(publicSettings()); }],
    ["GET", /^\/api\/backup$/, () => json(store.backup(), 200, { "Content-Disposition": `attachment; filename="teddygator-${new Date().toISOString().slice(0, 10)}.json"` })],
    ["POST", /^\/api\/backup$/, async (request) => {
      const data = await body(request);
      need(data.teddygator === 1 && data.settings && [data.series, data.items, data.mappings, data.unfinished].every(Array.isArray) && data.items.every((item: any) => typeof item?.id === "string" && Array.isArray(item.parts)) && data.series.every((series: any) => typeof series?.id === "string" && series.rule), "bad-backup");
      need(store.empty, "not-empty", 409);
      try { store.restore(data); } catch { throw new HttpError(400, "bad-backup"); }
      void library.work();
      return json({ items: store.items().length });
    }],
    ["POST", /^\/api\/boxes\/seen$/, async () => { store.saveSettings({ knownBoxes: (await boxes(true)).map((box) => box.id) }); return json({ ok: true }); }],
    ["POST", /^\/api\/check$/, async (request) => {
      const input = await body(request);
      need(typeof input.url === "string" && httpUrl(input.url), "bad-url");
      return json({ boxes: await new TeddyCloud(() => input.url).boxes() });
    }],

    ["GET", /^\/api\/libraries$/, async () => { need(books.configured, "not-configured", 409); return json(await books.libraries(true)); }],
    ["PUT", /^\/api\/libraries$/, async (request) => {
      const { ids } = await body(request);
      need(books.configured, "not-configured", 409);
      const known = await books.libraries();
      need(Array.isArray(ids) && ids.length > 0 && ids.every((id: unknown) => known.some((library) => library.id === id)), "no-library");
      await library.chooseLibraries([...new Set<string>(ids)]);
      return json(await books.libraries());
    }],
    ["GET", /^\/api\/books$/, async (_request, _match, url) => {
      need(books.configured, "not-configured", 409);
      // Nothing is shown before somebody has said which libraries are meant for the chips.
      const libraries = await books.libraries();
      if (libraries.length > 1 && !libraries.some((entry) => entry.on)) return json({ choose: true, libraries: [], more: true, total: 0, groups: [], books: [] });
      const all = await books.books(), query = (url.searchParams.get("q") ?? "").trim();
      const rule: SeriesRule = { kind: "search", value: query };
      const found = query ? await library.episodes(rule) : [];
      const groups = new Map<string, { rule: SeriesRule; name: string; books: Book[] }>();
      for (const book of query ? found : all) {
        const series = book.series.replace(/\s*#[\d.]+$/, "");
        const entry = series ? { kind: "series" as const, value: series } : book.author ? { kind: "author" as const, value: book.author } : null;
        if (!entry) continue;
        const key = `${entry.kind}:${entry.value.toLowerCase()}`;
        if (!groups.has(key)) groups.set(key, { rule: entry, name: entry.value, books: [] });
        groups.get(key)!.books.push(book);
      }
      return json({
        choose: false, libraries: libraries.filter((entry) => entry.on).map((entry) => entry.name), more: libraries.length > 1,
        total: query ? found.length : all.length,
        groups: [...groups.values()].filter((group) => group.books.length > 1).sort((a, b) => b.books.length - a.books.length).slice(0, 24)
          .map(({ rule, name, books: list }) => ({ rule, name, count: all.filter((book) => matchesRule(book, rule)).length, cover: list[0]!.id })), // as many as following it brings
        books: (query ? found : [...all].sort((a, b) => b.addedAt - a.addedAt)).slice(0, 60).map(({ id, title, author, series, seconds }) => ({ id, title, by: series.replace(/\s*#[\d.]+$/, "") || author, seconds })),
      });
    }],
    ["GET", /^\/api\/ard$/, async (_request, _match, url) => { need(ard.configured, "not-configured", 409); return json(await ard.shows((url.searchParams.get("q") ?? "").trim().slice(0, 100))); }],
    ["GET", /^\/api\/music$/, async (_request, _match, url) => { need(music.configured, "not-configured", 409); return json(await music.browse((url.searchParams.get("q") ?? "").trim().slice(0, 100))); }],
    ["GET", /^\/api\/music\/overview$/, async () => { need(music.configured, "not-configured", 409); return json(await music.overview()); }],
    ["GET", /^\/api\/music\/find$/, async (_request, _match, url) => { need(music.configured, "not-configured", 409); const query = (url.searchParams.get("q") ?? "").trim().slice(0, 100); need(query, "bad-request"); return json(await music.find(query)); }],
    ["GET", /^\/api\/music\/albums$/, async (_request, _match, url) => {
      need(music.configured, "not-configured", 409);
      const order = url.searchParams.get("sort") ?? "added";
      need(["added", "newest", "oldest", "title"].includes(order), "bad-request");
      return json(await music.allAlbums(order as AlbumOrder, Math.min(20_000, Math.max(1, Number(url.searchParams.get("count")) || 60))));
    }],
    ["GET", /^\/api\/music\/songs$/, async (_request, _match, url) => {
      need(music.configured, "not-configured", 409);
      const place = url.searchParams.get("in") ?? "all";
      need(["all", "title", "artist"].includes(place), "bad-request");
      return json(await music.findSongs((url.searchParams.get("q") ?? "").trim().slice(0, 100), place as SongPlace));
    }],
    ["GET", /^\/api\/music\/artist\/([\w-]+)$/, async (_request, [, id]) => { need(music.configured, "not-configured", 409); return json(await music.artist(id!)); }],
    ["GET", /^\/api\/music\/(album-[\w-]+)$/, async (_request, [, id]) => { need(music.configured, "not-configured", 409); return json(await music.album(id!)); }],
    ["GET", /^\/api\/stations$/, async (_request, _match, url) => json(await stations((url.searchParams.get("q") ?? "").trim().slice(0, 100), radioApi))],
    ["POST", /^\/api\/live$/, async (request) => {
      const input = await body(request), name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "", token = crypto.randomUUID().replaceAll("-", "");
      need(name, "name-missing");
      if (input.kind === "station") {
        need(typeof input.url === "string" && httpUrl(input.url), "bad-url");
        return json(library.addLive(name, "", { token, kind: "station", url: await findStream(input.url) }), 201);
      }
      if (input.kind === "music") {
        need(music.configured, "not-configured", 409);
        need(typeof input.id === "string" && /^(album|list)-[\w-]+$/.test(input.id), "bad-request");
        need((await music.songs(input.id)).length, "live-empty", 409);
        return json(library.addLive(name, input.id, { token, kind: "music", id: input.id, shuffle: input.shuffle !== false }), 201);
      }
      need(input.kind === "stories", "bad-request");
      const rule = ruleOf(input.rule), found = await library.episodes(rule);
      need(found.length, "live-empty", 409);
      return json(library.addLive(name, rule.kind === "programme" ? `show-${rule.value}` : found[0]!.id, { token, kind: "stories", rule }), 201);
    }],
    ["PATCH", /^\/api\/live\/([\w-]+)$/, async (request, [, id]) => {
      const item = library.need(id!), { shuffle } = await body(request);
      need(item.live?.kind === "music" && typeof shuffle === "boolean", "bad-request");
      store.saveItem({ ...item, live: { ...item.live, shuffle } });
      return json({ ok: true });
    }],
    ["GET", /^\/api\/live\/([\w-]+)\/listen$/, (request, [, id]) => { const item = library.need(id!); need(item.live, "not-found", 404); return play(item, request); }],
    // What there is to listen to, and then the sound itself, piece by piece.
    ["GET", /^\/api\/listen$/, async (_request, _match, url) => {
      const path = url.searchParams.get("file"), id = url.searchParams.get("id") ?? "";
      need(path === null ? /^[\w-]+$/.test(id) : isFinishedFile(path), "bad-request");
      if (path === null) return json(await listening.source(id));
      const item = store.items().find((entry) => entry.source === `lib://${path}`);
      const tracks = await listening.file(path, (item?.made?.parts ?? item?.parts ?? []).flatMap((part) => part.stories.filter((story) => story.on).map((story) => story.title)));
      need(tracks.length, "not-found", 404);
      return json(tracks);
    }],
    ["GET", /^\/api\/sound$/, async (request, _match, url) => {
      const path = url.searchParams.get("file"), id = url.searchParams.get("id") ?? "", ino = url.searchParams.get("ino") ?? "", range = request.headers.get("range");
      if (path !== null) {
        need(isFinishedFile(path), "bad-request");
        const from = Number(url.searchParams.get("from") ?? 0);
        need(from >= 0 && Number.isFinite(from), "bad-request");
        return url.searchParams.get("as") === "mp3" ? listening.fileAsMp3(path, from, request.signal) : listening.fileSound(path, range);
      }
      need(/^[\w-]+$/.test(id) && /^[\w-]+$/.test(ino), "bad-request");
      return listening.sourceSound(id, ino, url.searchParams.get("ext") ?? "", range);
    }],
    ["GET", /^\/api\/uploads$/, () => json(store.uploads().map((upload) => { const { tracks, ...view } = uploadView(upload); return { ...view, files: tracks.length, seconds: tracks.reduce((sum, track) => sum + track.seconds, 0) }; }))],
    ["POST", /^\/api\/uploads$/, async (request) => json(uploadView(uploads.create((await body(request)).recorded === true)), 201)],
    ["GET", /^\/api\/uploads\/([0-9a-f]{8})$/, (_request, [, id]) => json(uploadView(uploads.need(id!)))],
    ["PATCH", /^\/api\/uploads\/([0-9a-f]{8})$/, async (request, [, id]) => json(uploadView(uploads.edit(id!, await body(request))))],
    ["DELETE", /^\/api\/uploads\/([0-9a-f]{8})$/, async (_request, [, id]) => { await uploads.remove(id!); return json({ ok: true }); }],
    // Files come as they are, not inside a form, so they never have to fit into memory.
    ["POST", /^\/api\/uploads\/([0-9a-f]{8})\/tracks$/, async (request, [, id], url) => json(uploadView(await uploads.add(id!, (url.searchParams.get("name") ?? "").slice(0, 200), new Response(request.body))), 201)],
    ["DELETE", /^\/api\/uploads\/([0-9a-f]{8})\/tracks\/([0-9a-f]{8})$/, async (_request, [, id, track]) => json(uploadView(await uploads.drop(id!, track!)))],
    ["POST", /^\/api\/uploads\/([0-9a-f]{8})\/cover$/, async (request, [, id]) => {
      const upload = await uploads.image(id!, new Response(request.body)), item = shelfItem(id!);
      if (item) store.saveItem({ ...item, cover: uploadCover(upload) });
      return json(uploadView(upload));
    }],
    ["GET", /^\/api\/uploads\/([0-9a-f]{8})\/tracks\/([0-9a-f]{8})\/listen$/, async (_request, [, id, track], url) => {
      const preset = url.searchParams.get("preset") as Preset, from = Number(url.searchParams.get("from"));
      need(PRESETS.includes(preset) && from >= 0, "bad-request");
      return new Response(await uploads.listen(id!, track!, url.searchParams.get("side") === "before" ? "before" : "after", from, preset, url.searchParams.get("cut") === "1", Number(url.searchParams.get("to")) || undefined), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
    }],
    ["POST", /^\/api\/uploads\/([0-9a-f]{8})\/finish$/, (_request, [, id]) => { need(shelfItem(id!)?.state !== "preparing", "busy", 409); return json(uploadView(uploads.finish(id!))); }],
    ["POST", /^\/api\/uploads\/([0-9a-f]{8})\/stop$/, (_request, [, id]) => { uploads.stop(id!); return json({ ok: true }); }],
    ["POST", /^\/api\/series\/preview$/, async (request) => {
      const rule = ruleOf((await body(request)).rule), found = (await library.episodes(rule)).map(({ id, title, seconds, addedAt }) => ({ id, title, seconds, at: addedAt }));
      return json(rule.kind === "programme" ? found.reverse() : found); // the latest news on top
    }],
    ["POST", /^\/api\/series$/, async (request) => {
      const input = await body(request), take = input.take;
      need(typeof input.name === "string" && input.name.trim(), "name-missing");
      need(take === "all" || take === "new" || (take === "newest" && input.rule?.kind === "programme") || (Array.isArray(take) && take.every((id: unknown) => typeof id === "string")), "bad-request");
      const series = await library.addSeries(input.name.trim().slice(0, 80), ruleOf(input.rule), Number(input.perChip) || 1, take === "newest" ? input.auto !== false : !!input.auto, take, input.latestFirst === true, rhythmOf(input), input.wait !== false);
      void library.work();
      return json(series, 201);
    }],
    ["DELETE", /^\/api\/series\/([\w-]+)$/, (_request, [, id]) => {
      // What was the latest episode is now a story like any other, with its own title.
      for (const item of store.items()) if (item.seriesId === id && item.rolling) store.saveItem({ ...item, frozen: true, title: item.parts.length > 1 ? item.title : item.parts[0]!.title });
      store.removeSeries(id!);
      return json({ ok: true }); }],
    ["PATCH", /^\/api\/series\/([\w-]+)$/, async (request, [, id]) => {
      const series = store.series().find((entry) => entry.id === id), input = await body(request);
      need(series, "not-found", 404);
      if (typeof input.auto === "boolean") series.auto = input.auto;
      if (typeof input.name === "string" && input.name.trim()) series.name = input.name.trim().slice(0, 80);
      Object.assign(series, rhythmOf(input));
      if (Number.isInteger(input.perChip)) series.perChip = Math.min(9, Math.max(1, input.perChip));
      if (typeof input.latestFirst === "boolean") library.setOrder(series, input.latestFirst);
      const again = series.newest && ("perChip" in input || "latestFirst" in input);
      // Remembered, in case the source is down or the story is just being prepared.
      if (again) series.changed = true;
      store.saveSeries(series);
      if (again) { await library.refresh(series); void library.work(); }
      return json(store.series().find((entry) => entry.id === id) ?? series);
    }],
    ["POST", /^\/api\/series\/([\w-]+)\/refresh$/, async (_request, [, id]) => {
      const series = store.series().find((entry) => entry.id === id), item = store.items().find((entry) => entry.seriesId === id);
      need(series?.newest, "not-found", 404);
      need(item?.state !== "queued" && item?.state !== "preparing", "busy", 409);
      const changed = await library.refresh(series);
      void library.work();
      return json({ changed });
    }],
    ["POST", /^\/api\/items$/, async (request) => {
      const { bookId, songs, name } = await body(request);
      if (songs !== undefined) {
        need(music.configured, "not-configured", 409);
        need(typeof name === "string" && name.trim(), "name-missing");
        need(Array.isArray(songs) && songs.length > 0 && songs.every((id: unknown) => typeof id === "string" && /^song-[\w-]+$/.test(id)), "bad-request");
        need(songs.length <= MAX_CHAPTERS, "too-many-chapters");
        return json(await library.addMixtape(name.trim().slice(0, 80), songs), 201);
      }
      need(typeof bookId === "string", "bad-request");
      need(isMusic(bookId) ? music.configured : (await books.books()).some((book) => book.id === bookId), "not-found", 404);
      const item = await library.addBook(bookId, null, false);
      return json(item, 201);
    }],
    ["POST", /^\/api\/items\/([\w-]+)\/prepare$/, (_request, [, id]) => json(library.prepare(id!))],
    ["POST", /^\/api\/items\/([\w-]+)\/cancel$/, (_request, [, id]) => { library.cancel(id!); return json({ ok: true }); }],
    ["POST", /^\/api\/items\/([\w-]+)\/story$/, async (request, [, id]) => { const input = await body(request); return json(library.toggleStory(id!, Number(input.part), Number(input.story), !!input.on)); }],
    ["POST", /^\/api\/items\/([\w-]+)\/seen$/, (_request, [, id]) => { store.saveItem({ ...library.need(id!), seen: true }); return json({ ok: true }); }],
    ["DELETE", /^\/api\/items\/([\w-]+)$/, (_request, [, id]) => {
      const item = library.need(id!);
      need(item.state !== "preparing", "busy", 409);
      library.remove(item.id);
      return json({ ok: true });
    }],
    ["GET", /^\/api\/cover\/([\w-]+)$/, async (request, [, id], url) => {
      const width = Math.min(1000, Math.max(80, Number(url.searchParams.get("width")) || 300));
      // Own pictures are files here already, and a new one gets a new id.
      const own = isOwn(id!) ? await uploads.cover(id!) : null, picture = own ? { type: own.headers.get("content-type") ?? "", data: await own.bytes() } : await covers.get(id!, width);
      need(picture?.type && (!own || own.ok), "not-found", 404);
      // The browser shows what it has at once and looks for a changed picture behind the scenes. Asking first would leave grey tiles on every page.
      const mark = fingerprint(picture.data.buffer), headers = { "Cache-Control": "private, max-age=600, stale-while-revalidate=2592000", ETag: `"${mark}"` };
      return request.headers.get("if-none-match")?.includes(mark) ? new Response(null, { status: 304, headers }) : new Response(picture.data, { headers: { ...headers, "Content-Type": picture.type } });
    }],

    ["GET", /^\/api\/chips$/, async () => { forgetTags(); const box = currentBox(await boxes()) ?? (await boxes())[0]?.id; // What a person has put out of sight in TeddyCloud stays out of sight here.
      return json(box ? (await chipView(box)).filter((chip) => !chip.hidden) : []); }],
    ["GET", /^\/api\/library$/, async () => json(await libraryView())],
    ["GET", /^\/api\/placed$/, async () => { const box = currentBox(await boxes()); return json(box ? await placed(box) : null); }],
    ["POST", /^\/api\/chips\/([0-9a-f]{16})\/clear$/, async (request, [, ruid]) => {
      const { source, model } = await body(request), box = currentBox(await boxes());
      need(box, "no-box", 409);
      notFilling();
      const chip = await cloud.chip(ruid!, box), kind = classify(chip);
      need(kind === "used" || kind === "empty", "original", 409);
      // Only what the page showed is cleared.
      need(chip.source === source && chip.tonie_model === model, "changed", 409);
      if (kind === "empty") return json({ undo: null });
      await putOn(ruid!, box, { source: "", tonie_model: "", live: false, nocloud: true, hide: false, claimed: false });
      return json({ undo: store.record({ ruid: ruid!, box, before: chip, after: { id: "", source: "", model: "" } }) });
    }],
    ["POST", /^\/api\/chips\/([0-9a-f]{16})\/restore$/, async (request, [, ruid]) => {
      const { undo } = await body(request), old = Number.isInteger(undo) ? store.recorded(undo, ruid!) : null;
      need(old, "changed", 409);
      notFilling();
      // Whatever was put on it since then stays.
      const now = await cloud.chip(ruid!, old.box);
      need(["empty", "used"].includes(classify(now)) && now.source === old.after.source && now.tonie_model === old.after.model, "changed", 409);
      await putOn(ruid!, old.box, store.current(old.before));
      store.markUndone(undo);
      return json({ ok: true });
    }],
    ["POST", /^\/api\/chips\/([0-9a-f]{16})\/repair$/, async (request, [, ruid]) => {
      // Either play what the label says, or name it after what it plays.
      const { keep, source, model } = await body(request), box = currentBox(await boxes());
      need(box, "no-box", 409);
      notFilling();
      const chip = await cloud.chip(ruid!, box);
      need(classify(chip) === "used", "original", 409);
      need(chip.source === source && (model === undefined || chip.tonie_model === model), "changed", 409);
      const item = store.items().find((entry) => entry.source && (keep === "sound" ? entry.source === chip.source : entry.model === chip.tonie_model));
      need(item, "not-found", 404);
      await putOn(ruid!, box, { source: item.source, tonie_model: item.model, live: false, nocloud: true, hide: false, claimed: true });
      return json({ undo: store.record({ ruid: ruid!, box, before: chip, after: targetOf(item) }) });
    }],

    ["GET", /^\/api\/picture$/, async (_request, _match, url) => {
      const path = url.searchParams.get("path") ?? "";
      need(/^\/library\/[\w./ -]+\.(jpe?g|png|webp)$/i.test(path) && !path.includes(".."), "not-found", 404);
      const response = await cloud.request(encodeURI(path)), type = response.headers.get("content-type") ?? "";
      need(/^image\/(jpeg|png|webp)/.test(type), "not-found", 404);
      return new Response(response.body, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=86400" } });
    }],
    ["GET", /^\/api\/mapping$/, async () => {
      // A forgotten page keeps asking. Only a chip or a tap counts as a sign of life, so nothing is written much later.
      if (mapping && Date.now() - mappingSeen > 10 * 60_000) await endMapping();
      mappingPolled = Date.now();
      if (mapping) {
        const before = mapping.view().ruid;
        await mapping.tick();
        if (mapping?.view().ruid !== before) mappingSeen = Date.now();
      }
      return json(mapping?.view() ?? null);
    }],
    ["POST", /^\/api\/mapping$/, async (request) => {
      const { items, ruid } = await body(request), box = currentBox(await boxes(true));
      need(box, "no-box", 409);
      need(Array.isArray(items) && items.length > 0 && items.length <= 50 && (ruid === undefined || RUID.test(String(ruid))), "bad-request");
      const files = items.some((id: unknown) => String(id).startsWith("file:")) ? await libraryView() : [];
      const list = items.map((entry: unknown) => {
        const id = String(entry);
        if (!id.startsWith("file:")) { const item = library.need(id); need(item.state === "ready", "not-ready", 409); need(!item.live || liveChips, "live-off", 409); return targetOf(item); }
        const file = files.find((one) => `file:${one.path}` === id);
        need(file, "not-found", 404);
        // What a bought figure plays belongs to that figure.
        need(file.kind !== "bought", "bought-file", 409);
        return { id, source: file.source, model: file.model, show: { name: storedName(file), picture: file.picture, seconds: file.seconds } };
      });
      // The page asks every second, so a recent question means somebody is filling chips on another device.
      need(!mapping || mapping.view().phase === "finished" || Date.now() - mappingPolled > 3_000, "in-use", 409);
      for (const target of list) {
        const item = store.item(target.id);
        if (!item?.live) continue;
        const address = item.live.kind === "station" ? item.live.url : `${(publicUrl || new URL(request.url).origin).replace(/\/+$/, "")}/live/${item.live.token}.mp3`;
        Object.assign(target, targetOf(await library.registerLive(item, address)), { live: true });
      }
      mappingSeen = Date.now();
      await endMapping();
      mapping = await Mapping.start(cloud, store, box, list, ruid);
      return json(mapping.view(), 201);
    }],
    ["POST", /^\/api\/mapping\/(confirm|next|skip|undo|look)$/, async (request, [, action]) => {
      const active = activeMapping(), input = await body(request), shown = active.view();
      // A second device or a double tap must not act on a chip or story it does not show.
      need(input.id === shown.id && input.position === shown.position, "changed", 409);
      mappingSeen = Date.now();
      if (action === "confirm") await active.confirm(String(input.ruid));
      else await active[action as "next" | "skip" | "undo" | "look"]();
      forgetTags();
      return json(active.view());
    }],
    ["DELETE", /^\/api\/mapping$/, async () => { await endMapping(); return json({ ok: true }); }],

    ["GET", /^\/api\/labels$/, async (_request, _match, url) => {
      const ids = url.searchParams.getAll("id"), files = ids.some((id) => id.startsWith("file:")) ? await libraryView() : [];
      need(ids.length <= 300, "bad-request");
      return json(ids.map((id) => {
      if (id.startsWith("file:")) {
        const file = files.find((one) => `file:${one.path}` === id);
        need(file, "not-found", 404);
        return { id, name: storedName(file), cover: "", picture: file.picture, seconds: file.seconds, rolling: false, stories: file.tracks };
      }
      const item = library.need(id);
      return { id: item.id, name: nameOf(item), cover: coverOf(item), picture: "", seconds: item.seconds, rolling: !!item.rolling && !item.frozen, stories: item.rolling && !item.frozen ? [] : selected(item).map((story) => story.title) };
      }));
    }],
  ];

  function channelFrom(input: any): Channel {
    need(NOTIFY_KINDS.includes(input.kind) && typeof input.url === "string", "bad-request");
    const kind = input.kind as Channel["kind"], url = input.url.trim().replace(/\/+$/, ""), saved = store.settings();
    need(httpUrl(url) && (kind !== "ntfy" || new URL(url).pathname.length > 1), kind === "ntfy" && httpUrl(url) ? "notify-topic" : "bad-url");
    // A stored key must never be sent to a new address.
    const same = saved.notifyKind === kind && saved.notifyUrl === url, token = typeof input.token === "string" ? input.token.trim() : "";
    return { kind, url, token: token || (same ? saved.notifyToken : ""), target: kind === "homeassistant" ? String(input.target ?? "") : "" };
  }
  function rhythmOf(input: any): { every?: Rhythm; weekday?: number } {
    need(input.every === undefined || ["new", "day", "week"].includes(input.every), "bad-request");
    need(input.weekday === undefined || (Number.isInteger(input.weekday) && input.weekday >= 0 && input.weekday <= 6), "bad-request");
    return { ...(input.every === undefined ? {} : { every: input.every }), ...(input.weekday === undefined ? {} : { weekday: input.weekday }) };
  }
  function ruleOf(rule: any): SeriesRule {
    need(rule && ["series", "author", "search", "programme"].includes(rule.kind) && typeof rule.value === "string" && rule.value.trim(), "bad-rule");
    need(rule.kind !== "programme" || /^\d+$/.test(rule.value), "bad-rule");
    return { kind: rule.kind, value: rule.value.trim().slice(0, 200) };
  }
  function session(): string {
    const id = crypto.randomUUID();
    sessions.set(id, Date.now() + 30 * 86_400_000);
    return `tg_session=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 86_400}`;
  }
  const play = (item: Item & { live?: Live }, request: Request) => (item.live!.kind === "station" ? broadcaster.relay(item.live!.url, request.signal) : broadcaster.stream(item, request.signal));
  /** For boxes: they cannot sign in, so the long address is the key. It leads to this one sound and nowhere else. */
  async function openLive(request: Request, token: string): Promise<Response> {
    const item = store.items().find((entry) => entry.live?.token === token);
    if (!item) return new Response("Not found", { status: 404 });
    if (request.method === "HEAD") return new Response(null, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
    try { return await play(item, request); }
    catch (error) { return new Response("Not available", { status: error instanceof LiveError && error.code === "too-many-listeners" ? 503 : 502 }); }
  }
  let failures = 0, lockedUntil = 0;

  async function fetchHandler(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const token = ["GET", "HEAD"].includes(request.method) && url.pathname.match(/^\/live\/([0-9a-f]{32})\.mp3$/)?.[1];
    if (token) return openLive(request, token);
    if (!url.pathname.startsWith("/api/")) return (await assets(url.pathname)) ?? new Response("Not found", { status: 404 });
    try {
      if (!["GET", "HEAD"].includes(request.method)) need(request.headers.get("x-teddygator") === "1", "missing-header", 403);
      if (url.pathname === "/api/login" && request.method === "POST") {
        const { password } = await body(request), hash = store.settings().passwordHash;
        need(Date.now() > lockedUntil, "locked", 429);
        // Counted before the slow comparison, so many attempts at once do not slip through.
        if (++failures >= 5) { failures = 0; lockedUntil = Date.now() + 60_000; }
        if (!hash || typeof password !== "string" || !(await Bun.password.verify(password, hash))) throw new HttpError(401, "wrong-password");
        lockedUntil = 0;
        failures = 0;
        return json({ ok: true }, 200, { "Set-Cookie": session() });
      }
      if (url.pathname !== "/api/health" && !signedIn(request)) throw new HttpError(401, "login");
      for (const [method, pattern, handler] of routes) {
        const match = method === request.method ? url.pathname.match(pattern) : null;
        if (match) return await handler(request, [...match], url);
      }
      throw new HttpError(404, "not-found");
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.code }, error.status);
      if (error instanceof TeddyCloudError) return json({ error: `teddycloud-${error.code}` }, 502);
      if (error instanceof SourceError) return json({ error: error.code }, 502);
      if (error instanceof MappingError) return json({ error: error.code }, 409);
      if (error instanceof NotifyError) return json({ error: error.code }, 502);
      if (error instanceof UploadError) return json({ error: error.code }, error.code === "gone" ? 404 : error.code === "too-big" ? 413 : 409);
      if (error instanceof LiveError) return json({ error: error.code }, 409);
      if (error instanceof PrepareError) return json({ error: error.code }, 409);
      console.error(error);
      return json({ error: "unknown", detail: (error as Error).message }, 409);
    }
  }
  /** Gets the covers of everything that can be added, so that no list has to wait for a slow source. */
  const warmCovers = async () => {
    const ask = async (source: { configured: boolean }, list: () => Promise<string[]>) => (source.configured ? list().catch(() => []) : []);
    const shelf = store.items().map(coverOf).filter((id) => id && !isOwn(id));
    const [stories, albums] = await Promise.all([ask(books, async () => (await books.books()).map((book) => book.id)), ask(music, music.pictures)]);
    await covers.tidy([...shelf, ...stories, ...albums]);
    return covers.warm([...shelf, ...stories, ...albums]);
  };
  return { fetch: fetchHandler, library, covers, warmCovers, notices, broadcaster, uploads, store, cloud };
}
