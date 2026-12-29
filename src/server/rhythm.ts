/** How often a story that follows a programme is renewed. Between two moments nothing on the chip changes, so nobody loses their place. */
export type Rhythm = "new" | "day" | "week";
/** At night no child is listening. In the time zone of the machine TeddyGator runs on. */
const HOUR = 4;
interface Renewed { auto: boolean; every?: Rhythm; /** 0 is Sunday. */ weekday?: number; checkedAt?: number; createdAt: number; changed?: boolean; trouble?: Trouble }

const isDay = (series: Renewed, date: Date) => series.every !== "week" || date.getDay() === (series.weekday ?? 1);
/** The next moment after `from`. Null: as soon as something new is there, or only by hand. */
export function nextMoment(series: Renewed, from = Date.now()): number | null {
  if (!series.auto || !series.every || series.every === "new") return null;
  const date = new Date(from);
  date.setHours(HOUR, 0, 0, 0);
  while (date.getTime() <= from || !isDay(series, date)) date.setDate(date.getDate() + 1);
  return date.getTime();
}
/** A moment that passed while TeddyGator was off or the source was down is made up for. */
export function isDue(series: Renewed, now = Date.now()): boolean {
  if (series.trouble && series.auto) return now >= series.trouble.next;
  if (series.changed) return true;
  const next = nextMoment(series, series.checkedAt ?? series.createdAt);
  return series.auto && (next === null || next <= now);
}

const DAY = 86_400_000;
/** What fits comfortably on one chip, and what a chip should at least hold when the episodes are short. */
const COMFORT = 3.25 * 3600, FILL = 45 * 60;
export const MAX_PER_CHIP = 9;
/** How a programme usually appears. */
export interface Profile { /** Usual length in seconds. */ seconds: number; /** Usual number in seven days, 0 when it is less than one. */ perWeek: number; /** On a day with news. */ perDay: number; /** Between two days with news. */ gapDays: number; /** The usual day, 0 is Sunday. */ weekday: number; last: number; /** Nothing new for a long time. */ over: boolean }

const middle = (values: number[]) => { const list = [...values].sort((a, b) => a - b), half = list.length >> 1; return list.length % 2 ? list[half]! : Math.ceil((list[half - 1]! + list[half]!) / 2); };
/** Read from the dates of the last weeks, so it changes along with the programme. Null: too little is known. */
export function profileOf(episodes: { at: number; seconds: number }[], now = Date.now()): Profile | null {
  const list = episodes.filter((entry) => entry.at > 0 && entry.at <= now && entry.seconds > 0).sort((a, b) => a.at - b.at);
  if (list.length < 2) return null;
  const first = list[0]!.at, last = list.at(-1)!.at, weeks = Math.min(4, Math.max(1, Math.floor((now - first) / (7 * DAY))));
  const usual = middle(Array.from({ length: weeks }, (_, i) => list.filter((entry) => entry.at <= now - i * 7 * DAY && entry.at > now - (i + 1) * 7 * DAY).length));
  const recent = list.slice(-30), days = new Map<number, number>(), weekdays = Array<number>(7).fill(0);
  for (const { at } of recent) { const day = new Date(at).setHours(0, 0, 0, 0); days.set(day, (days.get(day) ?? 0) + 1); weekdays[new Date(at).getDay()]!++; }
  const dates = [...days.keys()], gaps = dates.slice(1).map((day, i) => Math.round((day - dates[i]!) / DAY)), gapDays = gaps.length ? middle(gaps) : 7;
  // Every other week or less is not weekly, even if two came close together.
  const perWeek = gapDays > 10 ? 0 : usual;
  return { seconds: middle(recent.map((entry) => entry.seconds)), perWeek, perDay: middle([...days.values()]), gapDays, weekday: weekdays.indexOf(Math.max(...weekdays)), last, over: now - last > Math.max(60, gapDays * 4) * DAY };
}
/** How many episodes come out between two swaps, so as many have to fit on the chip. */
export const needed = (profile: Profile, every: Rhythm): number => (profile.over ? 1 : every === "week" ? Math.max(1, profile.perWeek) : profile.perDay);
/** How many audiobooks of this length share a chip: one that fills it stays alone, shorter ones make about an hour together. */
export const together = (seconds: number[]): number => { const usual = seconds.length ? middle(seconds) : 0; return usual <= 0 || usual >= FILL ? 1 : Math.min(MAX_PER_CHIP, Math.max(1, Math.round(3600 / usual))); };
export interface Plan { every: Rhythm; weekday: number; perChip: number }
/** The calmest rhythm at which nothing gets lost and the chip does not get too long. */
export function suggest(profile: Profile): Plan {
  const fit = (least: number, seconds: number) => Math.min(MAX_PER_CHIP, Math.max(least, Math.floor(seconds / profile.seconds), 1));
  if (!profile.over && profile.perWeek > 0) {
    if (profile.perWeek > MAX_PER_CHIP || profile.perWeek * profile.seconds > COMFORT) return { every: "day", weekday: 1, perChip: fit(profile.perDay, COMFORT) };
    // One a week: the night after it came out. Several: the start of the week.
    return { every: "week", weekday: profile.perWeek === 1 ? (profile.weekday + 1) % 7 : 1, perChip: fit(profile.perWeek, FILL) };
  }
  return { every: "day", weekday: 1, perChip: fit(profile.perDay, FILL) };
}
/** The suggestion first, then the other way to get every episode, if there is one. */
export function plans(profile: Profile): Plan[] {
  const best = suggest(profile);
  if (profile.over || profile.perWeek < 2 || profile.perWeek > MAX_PER_CHIP) return [best];
  if (best.every === "day") return [best, { every: "week", weekday: 1, perChip: profile.perWeek }];
  return [best, { every: "day", weekday: 1, perChip: Math.min(MAX_PER_CHIP, Math.max(profile.perDay, Math.floor(FILL / profile.seconds), 1)) }];
}

/** Something that keeps a story from being renewed. It is tried again by itself, less and less often. */
export interface Trouble { code: string; since: number; tries: number; next: number; /** A message about it was sent. */ told?: boolean }
export const troubleAgain = (code: string, before?: Trouble, now = Date.now()): Trouble => {
  const tries = (before?.tries ?? 0) + 1;
  return { code, since: before?.since ?? now, told: before?.told, tries, next: now + Math.min(12 * 60, 29 * 2 ** (tries - 1)) * 60_000 };
};
