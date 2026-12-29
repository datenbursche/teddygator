/**
 * Puts stories on chips. Rules that protect existing chips:
 * bought figures are never written, used chips only after a confirmation for exactly that chip,
 * and anything we cannot read or not identify yet is refused.
 */
import { isBlank, isBought, TeddyCloudError, type ChipContent, type TeddyCloud } from "./teddycloud.ts";

export class MappingError extends Error { constructor(public code: "changed" | "nothing-to-undo" | "no-chip") { super(code); } }
export type ChipKind = "empty" | "used" | "original" | "unknown";
export type Phase = "waiting" | "resting" | "used" | "original" | "unknown" | "written" | "failed" | "finished";
/** `show` describes a file that is not a story of our own, so the page can name it. */
export interface Target { id: string; source: string; model: string; /** An address instead of a file. */ live?: boolean; show?: { name: string; picture: string; seconds: number } }
export interface MappingView {
  id: string; box: string; phase: Phase; queue: string[]; files: Record<string, NonNullable<Target["show"]>>; position: number; done: string[]; ruid: string | null;
  current: { source: string; model: string } | null; error: string | null; canUndo: boolean; /** The box may still hold what one of these chips played before. */ reload: boolean;
}
export interface MappingLog { record(entry: { ruid: string; box: string; before: ChipContent; after: Target }): number; markUndone(id: number): void; /** Whether this chip was filled or emptied before the latest change. */ played(ruid: string): boolean; current<T extends { source: string; tonie_model: string }>(chip: T): T }

export function classify(chip: ChipContent): ChipKind {
  if (isBought(chip)) return "original";
  if (!isBlank(chip)) return "unknown";
  return chip.source || chip.tonie_model ? "used" : "empty";
}

const same = (a: ChipContent, b: ChipContent) => a.source === b.source && a.tonie_model === b.tonie_model && a.cloud_auth === b.cloud_auth;

export class Mapping {
  readonly id = crypto.randomUUID();
  private phase: Phase = "waiting";
  private position = 0;
  private done: string[] = [];
  private baseline: string | null = null;
  private ruid: string | null = null;
  private before: ChipContent | null = null;
  private error: string | null = null;
  private last: { logId: number; ruid: string; before: ChipContent; after: Target; position: number } | null = null;
  private reload = false;
  private busy = false;
  private stopped = false;

  private constructor(private cloud: TeddyCloud, private log: MappingLog, readonly box: string, private targets: Target[]) {}

  static async start(cloud: TeddyCloud, log: MappingLog, box: string, targets: Target[], shown?: string): Promise<Mapping> {
    if (!targets.length) throw new Error("Nothing to put on a chip");
    const mapping = new Mapping(cloud, log, box, targets);
    mapping.baseline = await cloud.lastChip(box);
    // The page showed one certain chip. It is offered right away, and no other in its place.
    if (shown) {
      if (mapping.baseline !== shown) throw new MappingError("changed");
      const chip = await cloud.chip(shown, box), kind = classify(chip);
      Object.assign(mapping, { ruid: shown, before: chip, phase: kind === "empty" ? "resting" : kind, baseline: kind === "unknown" ? null : shown });
      return mapping;
    }
    // TeddyCloud reports a chip only when it differs from the previous one, so an empty chip already lying there is offered.
    if (mapping.baseline) {
      const chip = await cloud.chip(mapping.baseline, box).catch(() => null);
      if (chip && classify(chip) === "empty") { mapping.phase = "resting"; mapping.ruid = mapping.baseline; mapping.before = chip; }
    }
    return mapping;
  }

  view(): MappingView {
    return {
      id: this.id, box: this.box, phase: this.phase, queue: this.targets.map((t) => t.id), files: Object.fromEntries(this.targets.flatMap((t) => (t.show ? [[t.id, t.show]] : []))), position: this.position, done: [...this.done], ruid: this.ruid,
      current: this.before && this.phase === "used" ? { source: this.before.source, model: this.before.tonie_model } : null,
      error: this.error, canUndo: !!this.last, reload: this.reload,
    };
  }

  /** Nothing is written any more once this has returned. */
  async stop(): Promise<void> { this.stopped = true; await this.exclusive(async () => {}); }

  /** Called about once per second while the page is open. */
  async tick(): Promise<void> {
    if (!["waiting", "resting", "used", "original", "unknown"].includes(this.phase)) return;
    await this.exclusive(async () => {
      const ruid = await this.cloud.lastChip(this.box);
      if (!ruid || ruid === this.baseline) { if (this.phase === "unknown") this.reset(); return; }
      const chip = await this.cloud.chip(ruid, this.box), kind = classify(chip);
      this.ruid = ruid; this.before = chip;
      // Not known yet: the baseline stays, so the same chip is looked at again with the next tick.
      if (kind === "unknown") { this.phase = kind; return; }
      this.baseline = ruid;
      if (kind === "empty") await this.write(ruid, chip);
      else this.phase = kind;
    });
  }

  /** For a chip that has been lying on the box all along: TeddyCloud does not report it again, so the person points us to it. */
  async look(): Promise<void> {
    await this.exclusive(async () => {
      if (this.phase !== "waiting") return;
      const ruid = await this.cloud.lastChip(this.box);
      if (!ruid) throw new MappingError("no-chip");
      const chip = await this.cloud.chip(ruid, this.box), kind = classify(chip);
      this.baseline = kind === "unknown" ? null : ruid; this.ruid = ruid; this.before = chip;
      this.phase = kind === "empty" ? "resting" : kind;
    });
  }

  /** Confirms the chip that is shown: an empty one lying there, or a used one to overwrite. */
  async confirm(ruid: string): Promise<void> {
    await this.exclusive(async () => {
      if ((this.phase !== "resting" && this.phase !== "used") || ruid !== this.ruid || !this.before) throw new MappingError("changed");
      const now = await this.cloud.chip(ruid, this.box);
      const kind = classify(now);
      if (kind === "original" || kind === "unknown" || !same(now, this.before)) { this.before = now; this.phase = kind === "empty" ? "resting" : kind; return; }
      await this.write(ruid, now);
    });
  }

  /** Go back to waiting: another chip, a retry, or the next story. */
  async next(): Promise<void> {
    await this.exclusive(async () => {
      if (this.phase === "finished") return;
      if (this.phase === "written") this.position++;
      if (this.phase === "unknown") this.baseline = this.ruid; // put aside by the person
      // The baseline stays the chip we know, so one that was placed in the meantime is noticed at once.
      if (this.phase === "failed") this.baseline = null; // the same chip may be tried again
      this.reset();
    });
  }

  async skip(): Promise<void> {
    await this.exclusive(async () => {
      if (this.phase === "finished" || this.phase === "written") return;
      this.position++; this.reset();
      if (this.position >= this.targets.length) this.phase = "finished";
    });
  }

  async undo(): Promise<void> {
    await this.exclusive(async () => {
      const last = this.last;
      if (!last) throw new MappingError("nothing-to-undo");
      const now = await this.cloud.chip(last.ruid, this.box);
      if (isBought(now) || now.source !== last.after.source || now.tonie_model !== last.after.model) throw new MappingError("changed");
      const { cloud_auth: _, ...content } = last.before;
      await this.cloud.writeChip(last.ruid, this.box, this.log.current(content));
      this.log.markUndone(last.logId);
      this.done = this.done.filter((id) => id !== last.after.id);
      this.position = last.position; this.last = null; this.baseline = last.ruid; this.reset();
    });
  }

  private reset(): void { this.phase = "waiting"; this.ruid = null; this.before = null; this.error = null; }

  private async write(ruid: string, before: ChipContent): Promise<void> {
    if (this.stopped) return;
    const target = this.targets[this.position]!;
    try {
      await this.cloud.writeChip(ruid, this.box, { source: target.source, tonie_model: target.model, live: !!target.live, nocloud: true, hide: false, claimed: true });
    } catch (error) {
      // Perhaps only the answer got lost. What counts is what is on the chip now.
      const now = await this.cloud.chip(ruid, this.box).catch(() => null);
      if (now?.source !== target.source || now.tonie_model !== target.model) {
        this.phase = "failed"; this.error = error instanceof TeddyCloudError ? error.code : "rejected";
        return;
      }
    }
    this.last = { logId: this.log.record({ ruid, box: this.box, before, after: target }), ruid, before, after: target, position: this.position };
    this.done.push(target.id);
    if (classify(before) === "used" || this.log.played(ruid)) this.reload = true;
    this.baseline = ruid;
    this.phase = this.position + 1 >= this.targets.length ? "finished" : "written";
  }

  private async exclusive(work: () => Promise<void>): Promise<void> {
    while (this.busy) await Bun.sleep(20);
    this.busy = true;
    try { await work(); } finally { this.busy = false; }
  }
}
