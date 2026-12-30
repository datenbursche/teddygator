/**
 * Puts stories on chips. Rules that protect existing chips:
 * bought figures are never written, used chips only after a confirmation for exactly that chip,
 * and anything we cannot read or not identify yet is refused.
 */
import { isBlank, isBought, TeddyCloudError, type ChipContent, type TeddyCloud } from "./teddycloud.ts";

export class MappingError extends Error { constructor(public code: "changed" | "nothing-to-undo" | "no-chip" | "live-off") { super(code); } }
export type ChipKind = "empty" | "used" | "original" | "unknown";
export type Phase = "waiting" | "resting" | "used" | "original" | "unknown" | "written" | "failed" | "finished";
/** `show` describes a file that is not a story of our own, so the page can name it. */
export interface Target { id: string; source: string; model: string; /** An address instead of a file. */ live?: boolean; show?: { name: string; picture: string; seconds: number } }
export interface MappingView {
  id: string; box: string; phase: Phase; queue: string[]; files: Record<string, NonNullable<Target["show"]>>; position: number; done: string[]; ruid: string | null;
  current: { source: string; model: string } | null; error: string | null; canUndo: boolean; /** The box may still hold what one of these chips played before. */ reload: boolean;
}
export interface MappingLog { record(entry: { ruid: string; box: string; before: ChipContent; after: Target }): number; markUndone(id: number): void; /** A change that was noted before writing and certainly did not happen. */ forget(id: number): void; /** Whether this chip was filled or emptied before the latest change. */ played(ruid: string): boolean; current<T extends { source: string; tonie_model: string }>(chip: T): T }

export function classify(chip: ChipContent): ChipKind {
  if (isBought(chip)) return "original";
  if (!isBlank(chip)) return "unknown";
  return chip.source || chip.tonie_model ? "used" : "empty";
}

/** Endless content: marked as such, or an address instead of a file. */
export const isLive = (chip: { source: string; live?: boolean }) => !!chip.live || /^https?:\/\//i.test(chip.source);

interface Change { logId: number; ruid: string; before: ChipContent; after: Target; position: number }
const same = (a: ChipContent, b: ChipContent) => a.source === b.source && a.tonie_model === b.tonie_model && a.cloud_auth === b.cloud_auth;

/** TeddyCloud has answered, and said no. A lost answer says nothing about what it does. */
export const refused = (error: unknown) => error instanceof TeddyCloudError && error.code === "rejected";

export class Mapping {
  readonly id = crypto.randomUUID();
  private phase: Phase = "waiting";
  private position = 0;
  private done: string[] = [];
  private baseline: string | null = null;
  private ruid: string | null = null;
  private before: ChipContent | null = null;
  private error: string | null = null;
  private last: Change | null = null;
  /** A write without a clear answer: TeddyCloud may still do it later. It is noted already, so it can be taken back once the chip shows it. */
  private unclear: Change | null = null;
  private reload = false;
  private busy = false;
  private stopped = false;

  private constructor(private cloud: TeddyCloud, private log: MappingLog, readonly box: string, private targets: Target[], private allowLive: boolean) {}

  /** `allowLive`: whether taking a step back may put endless content on a chip again. */
  static async start(cloud: TeddyCloud, log: MappingLog, box: string, targets: Target[], shown?: string, allowLive = true): Promise<Mapping> {
    if (!targets.length) throw new Error("Nothing to put on a chip");
    const mapping = new Mapping(cloud, log, box, targets, allowLive);
    mapping.baseline = await cloud.lastChip(box);
    // The page showed one certain chip. It is offered right away, and no other in its place.
    if (shown) {
      if (mapping.baseline !== shown) throw new MappingError("changed");
      const chip = await cloud.chip(shown, box), kind = await mapping.kindOf(shown, chip);
      Object.assign(mapping, { ruid: shown, before: chip, phase: kind === "empty" ? "resting" : kind, baseline: kind === "unknown" ? null : shown });
      return mapping;
    }
    // TeddyCloud reports a chip only when it differs from the previous one, so an empty chip already lying there is offered.
    if (mapping.baseline) {
      const chip = await cloud.chip(mapping.baseline, box).catch(() => null);
      if (chip && (await mapping.kindOf(mapping.baseline, chip).catch(() => "unknown")) === "empty") { mapping.phase = "resting"; mapping.ruid = mapping.baseline; mapping.before = chip; }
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

  /** A chip that looks blank may still have a sound file lying next to its entry. Then it plays something, and that needs a yes like every used chip. */
  private async kindOf(ruid: string, chip: ChipContent): Promise<ChipKind> {
    const kind = classify(chip);
    return kind === "empty" && (await this.cloud.holdsSound(ruid, this.box)) ? "used" : kind;
  }

  /** Nothing is written any more once this has returned. */
  async stop(): Promise<void> { this.stopped = true; await this.exclusive(async () => {}); }

  /** Called about once per second while the page is open. */
  async tick(): Promise<void> {
    if (!["waiting", "resting", "used", "original", "unknown"].includes(this.phase)) return;
    await this.exclusive(async () => {
      const ruid = await this.cloud.lastChip(this.box);
      if (!ruid || ruid === this.baseline) { if (this.phase === "unknown") this.reset(); return; }
      const chip = await this.cloud.chip(ruid, this.box);
      if (this.settled(ruid, chip)) return;
      const kind = await this.kindOf(ruid, chip);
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
      const chip = await this.cloud.chip(ruid, this.box), kind = await this.kindOf(ruid, chip);
      this.baseline = kind === "unknown" ? null : ruid; this.ruid = ruid; this.before = chip;
      this.phase = kind === "empty" ? "resting" : kind;
    });
  }

  /** Confirms the chip that is shown: an empty one lying there, or a used one to overwrite. */
  async confirm(ruid: string): Promise<void> {
    await this.exclusive(async () => {
      if ((this.phase !== "resting" && this.phase !== "used") || ruid !== this.ruid || !this.before) throw new MappingError("changed");
      const now = await this.cloud.chip(ruid, this.box);
      const kind = await this.kindOf(ruid, now);
      // A chip offered as empty that plays something by now is shown as used first.
      if (this.settled(ruid, now)) return;
      if (kind === "original" || kind === "unknown" || !same(now, this.before) || (this.phase === "resting" && kind !== "empty")) { this.before = now; this.phase = kind === "empty" ? "resting" : kind; return; }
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
      // What was on it before may be endless content from a time when that was allowed.
      if (!this.allowLive && isLive(last.before)) throw new MappingError("live-off");
      const { cloud_auth: _, ...content } = last.before;
      await this.cloud.writeChip(last.ruid, this.box, this.log.current(content));
      this.log.markUndone(last.logId);
      this.done = this.done.filter((id) => id !== last.after.id);
      this.position = last.position; this.last = null; this.baseline = last.ruid; this.reset();
    });
  }

  private reset(): void { this.phase = "waiting"; this.ruid = null; this.before = null; this.error = null; }

  /** The chip of a write with a lost answer is seen again: perhaps it carries the story by now. */
  private settled(ruid: string, chip: ChipContent): boolean {
    const open = this.unclear;
    if (!open || open.ruid !== ruid) return false;
    // Not there yet, but it may still come. The note stays as long as nothing else is written.
    if (chip.source !== open.after.source || chip.tonie_model !== open.after.model) return false;
    this.unclear = null;
    // The story was skipped in the meantime. The chip carries it all the same, so the note stays and the chip counts as used.
    if (open.position !== this.position) return false;
    this.finish(open);
    return true;
  }

  private finish(change: Change): void {
    this.last = change; this.ruid = change.ruid; this.before = change.before; this.error = null;
    this.done.push(change.after.id);
    if (classify(change.before) === "used" || this.log.played(change.ruid)) this.reload = true;
    this.baseline = change.ruid;
    this.phase = this.position + 1 >= this.targets.length ? "finished" : "written";
  }

  private async write(ruid: string, before: ChipContent): Promise<void> {
    if (this.stopped || this.settled(ruid, before)) return;
    const target = this.targets[this.position]!;
    // The new note says the same about this chip.
    if (this.unclear?.ruid === ruid) { this.log.forget(this.unclear.logId); this.unclear = null; }
    // Noted first: if the answer gets lost or the service stops right here, what was on the chip is still known.
    const change: Change = { logId: this.log.record({ ruid, box: this.box, before, after: target }), ruid, before, after: target, position: this.position };
    try {
      await this.cloud.writeChip(ruid, this.box, { source: target.source, tonie_model: target.model, live: !!target.live, nocloud: true, hide: false, claimed: true });
    } catch (error) {
      // Perhaps only the answer got lost. What counts is what is on the chip now.
      const now = await this.cloud.chip(ruid, this.box).catch(() => null);
      if (now?.source !== target.source || now.tonie_model !== target.model) {
        // Refused, and the chip shows something else: nothing happened. Without an answer, or if it cannot be read, TeddyCloud may still do it later.
        if (now && refused(error)) this.log.forget(change.logId); else this.unclear = change;
        this.phase = "failed"; this.error = error instanceof TeddyCloudError ? error.code : "rejected";
        return;
      }
    }
    this.finish(change);
  }

  private async exclusive(work: () => Promise<void>): Promise<void> {
    while (this.busy) await Bun.sleep(20);
    this.busy = true;
    try { await work(); } finally { this.busy = false; }
  }
}
