/** SQLite storage for stories, series, settings and the chip history. */
import type { Profile, Rhythm, Trouble } from "./rhythm.ts";
import { Database } from "bun:sqlite";
import type { ChipContent } from "./teddycloud.ts";
import type { MappingLog, Target } from "./mapping.ts";
import type { SeriesRule } from "./audiobookshelf.ts";
import type { Story } from "./stories.ts";
import type { Live } from "./live.ts";
import type { Upload } from "./uploads.ts";

export type ItemState = "new" | "waiting" | "queued" | "preparing" | "ready" | "failed";
/** One part is one audiobook; a group of episodes on one chip has several parts. */
export interface Part { bookId: string; title: string; /** When it was published. */ at?: number; stories: (Story & { on: boolean })[] }
export interface Item {
  id: string; seriesId: string | null; title: string; episode: string; parts: Part[]; state: ItemState; step: string; error: string;
  source: string; model: string; seconds: number; createdAt: number; seen: boolean;
  /** When a rolling story got its present episodes. */ renewedAt?: number;
  /** What the present file of a rolling story holds, so going back to it needs no new one. */ made?: { key: string; seconds: number; parts?: Part[]; latestFirst?: boolean };
  /** So many chips could not be moved to the present file yet. */ behind?: number; /** Since when, and whether a message about it was sent. */ behindSince?: number; behindTold?: boolean;
  /** Only in data of older versions, see `unfinished`. */ pending?: string;
  /** Always holds the latest episodes: the content changes, and the chips that play it move along. */ rolling?: boolean; /** Nobody follows the programme any more, so the content stays. */ frozen?: boolean;
  /** Files a rolling story has left behind. They go once no chip plays them any more. */ old?: { source: string; since: number }[];
  /** Id of the picture if it is not that of the first part, and where TeddyCloud keeps it. */ cover?: string; picture?: string;
  /** Endless content instead of a file. It has no parts and no length. */ live?: Live;
}
export interface Series { id: string; name: string; rule: SeriesRule; perChip: number; auto: boolean; createdAt: number; /** Books that existed when the series was added and were not wanted. */ skipped: string[]; /** One story with the latest episodes instead of one for each. */ newest?: boolean; /** Several episodes on one chip play the latest one first. */ latestFirst?: boolean; /** How often one story with the latest episodes is renewed. */ every?: Rhythm; weekday?: number; /** The last look at the source that worked. */ checkedAt?: number; /** Somebody stopped the preparation when this was the latest episode, so it is left alone until there is another one. */ held?: string; /** Settings changed since then. */ changed?: boolean; /** How the programme usually appears. */ profile?: Profile | null; trouble?: Trouble }

const DEFAULTS = {
  teddycloudUrl: "", audiobookshelfUrl: "", audiobookshelfToken: "", /** Chosen libraries, null: never asked. */ audiobookshelfLibraries: null as string[] | null, ardOn: true, navidromeUrl: "", navidromeUser: "", navidromePassword: "", box: "", language: "auto", theme: "dark", passwordHash: "",
  /** Where messages go, empty: nowhere. */ notifyKind: "" as string, notifyUrl: "", notifyToken: "", notifyTarget: "", /** Address and language of the page they were set up on. */ notifyPage: "", notifyLanguage: "en", knownBoxes: [] as string[],
};
export type Settings = typeof DEFAULTS;

export class Store implements MappingLog {
  private db: Database;
  /** Audio files of runs that never passed the checks. They are not offered anywhere and removed as soon as TeddyCloud allows it. */
  unfinished = {
    add: (path: string) => void this.db.query("INSERT OR IGNORE INTO unfinished VALUES (?, ?)").run(path, Date.now()),
    remove: (path: string) => void this.db.query("DELETE FROM unfinished WHERE path = ?").run(path),
    all: () => this.db.query("SELECT path, since FROM unfinished").all() as { path: string; since: number }[],
  };
  constructor(path: string, private env: Partial<Settings> = {}) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS series (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS item (id TEXT PRIMARY KEY, series_id TEXT REFERENCES series(id) ON DELETE SET NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mapping (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, ruid TEXT NOT NULL, box TEXT NOT NULL, item_id TEXT NOT NULL, before TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS unfinished (path TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS upload (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS heard (item_id TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (item_id, key));`);
    // What a change put on the chip. Added later, older rows do not know it.
    if (!(this.db.query("PRAGMA table_info(mapping)").all() as { name: string }[]).some((column) => column.name === "after")) this.db.exec("ALTER TABLE mapping ADD COLUMN after TEXT");
    for (const item of this.items()) if (item.pending) { this.unfinished.add(item.pending); this.saveItem({ ...item, pending: undefined }); }
    // Work that was interrupted by a restart starts over.
    this.db.exec("UPDATE item SET state = 'queued' WHERE state = 'preparing'");
  }

  settings(): Settings {
    const saved = Object.fromEntries((this.db.query("SELECT key, value FROM setting").all() as { key: string; value: string }[]).map((row) => [row.key, JSON.parse(row.value)]));
    const env = Object.fromEntries(Object.entries(this.env).filter(([, value]) => value));
    return { ...DEFAULTS, ...env, ...saved };
  }
  saveSettings(patch: Partial<Settings>): void {
    const save = this.db.query("INSERT INTO setting VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    for (const [key, value] of Object.entries(patch)) if (key in DEFAULTS) save.run(key, JSON.stringify(value));
  }

  series = (): Series[] => (this.db.query("SELECT data FROM series ORDER BY created_at DESC").all() as { data: string }[]).map((row) => JSON.parse(row.data));
  saveSeries(series: Series): void {
    this.db.query("INSERT INTO series VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(series.id, series.createdAt, JSON.stringify(series));
  }
  /** The stories stay on the shelf, they just no longer belong to a series. */
  removeSeries = (id: string) => void this.db.query("DELETE FROM series WHERE id = ?").run(id);

  private parse = (row: { data: string; state: string; series_id: string | null }): Item => ({ ...JSON.parse(row.data), state: row.state as ItemState, seriesId: row.series_id });
  items = (): Item[] => (this.db.query("SELECT * FROM item ORDER BY created_at DESC, rowid DESC").all() as any[]).map(this.parse);
  item = (id: string): Item | null => { const row = this.db.query("SELECT * FROM item WHERE id = ?").get(id) as any; return row ? this.parse(row) : null; };
  /** A series may be gone by the time a long run saves its story. The story then simply stands alone. */
  saveItem(item: Item): void {
    this.db.query("INSERT INTO item VALUES ($id, (SELECT id FROM series WHERE id = $series), $state, $at, $data) ON CONFLICT(id) DO UPDATE SET series_id = excluded.series_id, state = $state, data = $data")
      .run({ id: item.id, series: item.seriesId, state: item.state, at: item.createdAt, data: JSON.stringify(item) });
  }
  removeItem = (id: string) => { this.db.query("DELETE FROM item WHERE id = ?").run(id); this.forgetHeard(id); };

  /** What endless content has already played, so that it does not repeat itself. */
  heard = (id: string): string[] => (this.db.query("SELECT key FROM heard WHERE item_id = ?").all(id) as { key: string }[]).map((row) => row.key);
  addHeard = (id: string, key: string) => void this.db.query("INSERT OR IGNORE INTO heard VALUES (?, ?)").run(id, key);
  forgetHeard = (id: string) => void this.db.query("DELETE FROM heard WHERE item_id = ?").run(id);

  uploads = (): Upload[] => (this.db.query("SELECT data FROM upload ORDER BY created_at DESC, rowid DESC").all() as { data: string }[]).map((row) => JSON.parse(row.data));
  saveUpload = (upload: Upload) => void this.db.query("INSERT INTO upload VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(upload.id, upload.createdAt, JSON.stringify(upload));
  removeUpload = (id: string) => void this.db.query("DELETE FROM upload WHERE id = ?").run(id);

  record(entry: { ruid: string; box: string; before: ChipContent; after: Target }): number {
    const { cloud_auth: _, ...before } = entry.before;
    return Number(this.db.query("INSERT INTO mapping (at, ruid, box, item_id, before, after) VALUES (?, ?, ?, ?, ?, ?)").run(Date.now(), entry.ruid, entry.box, entry.after.id, JSON.stringify(before), JSON.stringify({ source: entry.after.source, model: entry.after.model })).lastInsertRowid);
  }
  /** The latest change of a chip, as long as nobody has taken it back. Older ones would overwrite what came after them. */
  recorded(id: number, ruid: string): { box: string; before: Omit<ChipContent, "cloud_auth">; after: { source: string; model: string } } | null {
    const row = this.db.query("SELECT id, box, before, after FROM mapping WHERE ruid = ? AND undone = 0 ORDER BY id DESC LIMIT 1").get(ruid) as { id: number; box: string; before: string; after: string | null } | null;
    return row?.id === id && row.after ? { box: row.box, before: JSON.parse(row.before), after: JSON.parse(row.after) } : null;
  }
  /** The older file of a rolling story may be gone by now, so its chip gets the current episode back. */
  current<T extends { source: string; tonie_model: string }>(chip: T): T {
    const items = this.items(), item = items.find((entry) => entry.rolling && entry.source && entry.model === chip.tonie_model);
    return item && chip.source.startsWith("lib://teddygator/") && !items.some((entry) => entry.source === chip.source) ? { ...chip, source: item.source } : chip;
  }
  played = (ruid: string): boolean => (this.db.query("SELECT count(*) AS n FROM mapping WHERE ruid = ?").get(ruid) as { n: number }).n > 1;
  markUndone = (id: number) => void this.db.query("UPDATE mapping SET undone = 1 WHERE id = ?").run(id);
  /** Everything needed to move to another server. Keys and passwords stay behind, and so do the files of own recordings. */
  backup() {
    const { teddycloudUrl: _t, audiobookshelfToken: _a, navidromePassword: _n, passwordHash: _p, notifyKind: _k, notifyUrl: _u, notifyToken: _o, notifyTarget: _g, notifyPage: _e, notifyLanguage: _l, ...settings } = this.settings();
    return { teddygator: 1, at: Date.now(), settings, series: this.series(), items: this.items(), mappings: this.db.query("SELECT at, ruid, box, item_id, before, after, undone FROM mapping ORDER BY id").all(), unfinished: this.unfinished.all() };
  }
  get empty(): boolean { return !this.items().length && !this.series().length; }
  /** All or nothing. Only an empty shelf is filled, so nothing is ever lost. */
  restore(data: ReturnType<Store["backup"]>): void {
    this.db.transaction(() => {
      // An address that was given here belongs to this server.
      const own = this.settings();
      this.saveSettings(Object.fromEntries(Object.entries(data.settings).filter(([key]) => !["teddycloudUrl", "audiobookshelfToken", "navidromePassword", "passwordHash"].includes(key) && !key.startsWith("notify") && !(key.endsWith("Url") && own[key as keyof Settings]))));
      for (const series of data.series) this.saveSeries(series);
      for (const item of [...data.items].reverse()) this.saveItem(item.state === "preparing" ? { ...item, state: "queued" } : item);
      const add = this.db.query("INSERT INTO mapping (at, ruid, box, item_id, before, after, undone) VALUES ($at, $ruid, $box, $item_id, $before, $after, $undone)");
      for (const row of data.mappings as Record<string, string | number>[]) add.run({ at: row.at!, ruid: row.ruid!, box: row.box!, item_id: row.item_id!, before: row.before!, after: row.after ?? null, undone: row.undone ?? 0 });
      for (const { path } of data.unfinished) this.unfinished.add(path);
    })();
  }
  close = () => this.db.close();
}
