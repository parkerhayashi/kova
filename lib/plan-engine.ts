/**
 * Training-plan rules engine — pure (client-safe, unit-testable).
 *
 * Weekly targets, not weekdays: each week gets N runs / lifts / rides and
 * scheduleWeek() gives them tentative days (re-flowed as the week goes).
 *
 * 1. Runs: base → build → peak → taper to race day, planned in miles.
 *    projectWeeks() works out each week's miles. The long run ramps toward
 *    about race distance (capped at ~150 min of easy running) with a cutback
 *    every 4th week; easy runs grow; weekly miles rise at most ~10% a week.
 *    Given the run log it replays the weeks so far, so a week that went
 *    differently than planned changes every week after it. One quality
 *    session a week (strides → tempo / intervals → sustained tempo): tempo
 *    work is in minutes, interval reps in metres. Targets come from pace / HR
 *    zones.
 * 2. Lifts (Push / Pull / Legs) and rides; legs once a week by default,
 *    never the day before a long or quality run; taper and race week lighten
 *    everything.
 */
import { addDays, daysBetween } from "@/lib/utils";
import type { PaceZone } from "@/lib/performance";
import type { PlanBaseline, PlanPhase, PlanSettings, PlanSport, PlanWorkout, RunType, WorkoutStep } from "@/types";

export type GeneratedWorkout = Omit<
  PlanWorkout,
  "id" | "plan_id" | "created_at" | "updated_at" | "planned_run_id" | "status"
>;

export type EngineInput = {
  /** First day the plan may schedule (usually tomorrow). */
  start: string;
  race: { date: string; km: number; name: string; estimate_min: number };
  settings: PlanSettings;
  paceZones: PaceZone[] | null;
  /** Garmin HR zone floors (Z1–Z5). */
  hrFloors: number[] | null;
  /**
   * Longest recent continuous run (km): the first long run is ½ mi past it,
   * so week one isn't a jump.
   */
  startLongKm?: number | null;
  /** Current easy pace (min/km) — turns miles into estimated minutes. */
  easyPace?: number | null;
  /** Sessions already logged in the plan's first week before it starts (they count toward that week). */
  doneFirstWeek?: { runs: number; lifts: number; rides: number };
};

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Monday = 0 … Sunday = 6. */
export function weekday(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
}

export const mondayOf = (iso: string) => addDays(iso, -weekday(iso));


// ---------------------------------------------------------------------------
// Distance — easy / long runs are planned in miles (tempo work stays in minutes)
// ---------------------------------------------------------------------------

export const KM_PER_MI = 1.609344;
/** Easy pace (min/km) when there's no recent run to go on — about 12:00/mi. */
export const DEFAULT_EASY_PACE = 7.5;
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Nearest half mile, in km (at least `minMi`). `down` rounds down instead. */
export function halfMiKm(km: number, minMi = 1, down = false): number {
  const half = (km / KM_PER_MI) * 2;
  return r2((Math.max(minMi * 2, down ? Math.floor(half + 1e-9) : Math.round(half)) / 2) * KM_PER_MI);
}
/** "3 mi", "3.5 mi". */
export const fmtMi = (km: number) => `${Math.round((km / KM_PER_MI) * 10) / 10} mi`;
/** "800 m" for short reps, miles otherwise. */
export const fmtStepKm = (km: number) => (km < 1.5 ? `${Math.round(km * 10) * 100} m` : fmtMi(km));
const approxMi = (km: number) => `≈${Math.round((km / KM_PER_MI) * 2) / 2} mi`;

/** Midpoint of a pace zone, in min/km. */
function zonePace(zones: PaceZone[] | null, key: string): number | null {
  const z = zones?.find((p) => p.key === key);
  return z ? (z.min_per_mile[0] + z.min_per_mile[1]) / 2 / KM_PER_MI : null;
}

/** Easy pace a plan was built with (min/km): median of its distance-based easy / long runs. */
export function planPace(workouts: Pick<PlanWorkout, "sport" | "kind" | "duration_min" | "distance_km">[]): number {
  const paces = workouts
    .filter((w) => w.sport === "run" && (w.kind === "easy" || w.kind === "long") && w.distance_km && w.duration_min)
    .map((w) => w.duration_min! / w.distance_km!)
    .sort((a, b) => a - b);
  return paces.length ? paces[Math.floor(paces.length / 2)]! : DEFAULT_EASY_PACE;
}

/** Baseline for a plan saved before baselines were stored: its first long run and the pace it was built at. */
export function baselineOf(workouts: PlanWorkout[], planStart: string, raceKm: number): PlanBaseline | null {
  const runs = workouts.filter((w) => w.sport === "run" && w.phase !== "race" && w.distance_km && w.duration_min);
  const long = runs.filter((w) => w.kind === "long").sort((a, b) => a.week_index - b.week_index)[0];
  if (!long || long.week_index !== 0) return null;
  const timed = runs.filter((w) => w.kind === "long" || w.title.startsWith("Easy run"));
  const pace = timed.reduce((s, w) => s + w.duration_min!, 0) / timed.reduce((s, w) => s + w.distance_km!, 0);
  const b = startBaseline({ planMonday: mondayOf(planStart), raceKm, startLongKm: long.distance_km! - KM_PER_MI / 2, easyPace: pace });
  return { ...b, anchor: { ...b.anchor, long_km: long.distance_km! } };
}

const STRIDES: WorkoutStep = {
  label: "Strides",
  repeat: 6,
  steps: [{ label: "Stride", minutes: 0.33, target: "relaxed fast" }, { label: "Walk back", minutes: 0.5 }],
};

/** An easy run of `km`, optionally with strides after it. */
export function easyKmSteps(km: number, easy: string | null, strides = false): WorkoutStep[] {
  return [{ label: "Easy run", km, target: easy }, ...(strides ? [STRIDES] : [])];
}

/**
 * Fields for a distance-based easy run (also what "make it easy" turns a
 * quality session into). Time is an estimate at `pace`, for scheduling and fuel.
 */
export function easyRunFields(km: number, pace: number, easy: string | null, opts: { strides?: boolean; label?: string } = {}) {
  const d = halfMiKm(km);
  return {
    kind: "easy",
    title: `${opts.label ?? (opts.strides ? "Easy + strides" : "Easy run")} · ${fmtMi(d)}`,
    duration_min: Math.round(d * pace + (opts.strides ? 4 : 0)),
    distance_km: d,
    steps: easyKmSteps(d, easy, opts.strides),
  };
}

/**
 * Resize a run to `km` (distance-based) or `minutes` (time-based): updates the
 * title, the estimated time and the steps. Distance runs change their first
 * distance step, so a steady finish keeps its length.
 */
export function resizeRun(
  w: Pick<PlanWorkout, "title" | "duration_min" | "distance_km" | "steps">,
  size: { km?: number | null; minutes?: number | null },
): Partial<Pick<PlanWorkout, "title" | "duration_min" | "distance_km" | "steps">> {
  if (w.distance_km && size.km) {
    const km = halfMiKm(size.km);
    const diff = km - w.distance_km;
    let applied = false;
    const steps = (w.steps ?? []).map((s) => {
      if (applied || s.km == null || s.repeat) return s;
      applied = true;
      return { ...s, km: r2(Math.max(0.8, s.km + diff)) };
    });
    return {
      distance_km: km,
      duration_min: w.duration_min ? Math.round((w.duration_min * km) / w.distance_km) : null,
      title: w.title.replace(/· [\d.]+ mi/, `· ${fmtMi(km)}`),
      steps,
    };
  }
  if (size.minutes) {
    const minutes = Math.round(size.minutes);
    return { duration_min: minutes, title: w.title.replace(/· \d+ min/, `· ${minutes} min`) };
  }
  return {};
}

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

function paceRange(zones: PaceZone[] | null, key: string): string | null {
  const z = zones?.find((p) => p.key === key);
  if (!z) return null;
  const fmt = (m: number) => {
    const s = Math.round(m * 60);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  return `${fmt(z.min_per_mile[0])}–${fmt(z.min_per_mile[1])}/mi`;
}

export function targets(input: Pick<EngineInput, "paceZones" | "hrFloors">) {
  const f = input.hrFloors;
  const hr = (lo: number, hi: number | null) => (f ? `${f[lo]}${hi != null ? `–${f[hi]! - 1}` : "+"} bpm` : null);
  const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;
  return {
    easy: join("Easy, conversational", hr(1, 2) ? `Z2 ${hr(1, 2)}` : null),
    steady: join(paceRange(input.paceZones, "steady"), hr(2, 3) ? `Z3 ${hr(2, 3)}` : null),
    threshold: join(paceRange(input.paceZones, "threshold"), hr(3, 4) ? `Z4 ${hr(3, 4)}` : null),
    interval: join(paceRange(input.paceZones, "interval"), "hard but controlled"),
    strides: "Relaxed fast ~20 s, full walk-back recovery",
  };
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const TARGET_BY_LABEL: Record<string, keyof ReturnType<typeof targets>> = {
  "Easy run": "easy",
  "Long easy run": "easy",
  Easy: "easy",
  Run: "easy",
  "Continuous run": "easy",
  "Easy ride": "easy",
  "Steady finish": "steady",
  Threshold: "threshold",
  "Continuous tempo": "threshold",
  Hard: "interval",
};

/**
 * Steps with today's targets: pace and HR targets are stored when a plan is
 * made, so re-read them from the current zones as your numbers change.
 */
export function retarget(steps: WorkoutStep[] | null, t: ReturnType<typeof targets>): WorkoutStep[] | null {
  return (
    steps?.map((s) => {
      const key = TARGET_BY_LABEL[s.label];
      return { ...s, ...(key ? { target: t[key] } : {}), ...(s.steps ? { steps: retarget(s.steps, t) } : {}) };
    }) ?? null
  );
}

// ---------------------------------------------------------------------------
// Lifts — Push / Pull / Legs
// ---------------------------------------------------------------------------

export type LiftKind = "push" | "pull" | "legs" | "full";
const QUALITY_KINDS = new Set(["tempo", "intervals", "test"]);

/** Hevy / Garmin workout title → lift kind ("Hybrid Leg Day" → legs). */
export function classifyLift(title: string | null | undefined): LiftKind | null {
  const t = (title ?? "").toLowerCase();
  if (/\bleg|lower|squat/.test(t)) return "legs";
  if (/\bpush|chest|shoulder/.test(t)) return "push";
  if (/\bpull|back|\bbi(cep)?s?\b/.test(t)) return "pull";
  if (/full|upper/.test(t)) return "full";
  return null;
}

export const liftTitle = (k: string) =>
  k === "push" ? "Push" : k === "pull" ? "Pull" : k === "legs" ? "Legs" : k === "full" ? "Full body (light)" : "Lift";

export const liftNotes = (k: string) =>
  k === "legs"
    ? "Log sets in Hevy. Placed away from your long and hard runs, so legs can go heavy."
    : k === "full"
      ? "Log sets in Hevy. Taper / race week — keep it light, no soreness."
      : "Log sets in Hevy.";

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

/** Map a plan run kind onto run-fuel's run types (for fueling thresholds). */
export function fuelRunType(kind: string): Exclude<RunType, "race"> | "race" {
  if (kind === "race") return "race";
  if (kind.startsWith("long")) return "long";
  if (kind === "tempo" || kind === "test") return "tempo";
  if (kind === "intervals") return "intervals";
  return "easy";
}

export type PlanPreview = {
  workouts: GeneratedWorkout[];
  phases: { phase: PlanPhase; start: string; end: string }[];
  peakLongRunMin: number;
  peakLongRunKm: number;
  /** Where the weekly miles start from — stored with the plan so they can be replayed. */
  baseline: PlanBaseline;
};

/** Weekly targets from settings (legacy weekday plans fall back to their day counts). */
export function planCounts(s: PlanSettings) {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
  return {
    runs: clamp(s.runs_per_week ?? s.run_days?.length ?? 3, 1, 7),
    lifts: clamp(s.lifts_per_week ?? s.lift_days?.length ?? 0, 0, 7),
    rides: clamp(s.rides_per_week ?? s.ride_days?.length ?? 0, 0, 7),
    legs: clamp(s.legs_per_week ?? 1, 0, 2),
    /** Long runs ≥ this prefer Sat/Sun; null = any day. */
    weekendLongMin: s.long_run_weekend_min === undefined ? 60 : s.long_run_weekend_min,
  };
}

/** Every date in [from, to]. */
export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// ---------------------------------------------------------------------------
// Scheduling — tentative days for a week's sessions
// ---------------------------------------------------------------------------

export type SchedItem = { id: string; sport: PlanSport; kind: string; duration_min: number | null; seq: number };
export type Booked = { date: string; sport: PlanSport; kind: string };

const isHardKind = (kind: string) => kind.startsWith("long") || QUALITY_KINDS.has(kind);

/** `n` slots out of `days`, front-loaded and evenly spread (doubles when n > days). */
function spread<T>(days: T[], n: number): T[] {
  if (n <= 0 || days.length === 0) return [];
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(days[Math.floor((i * days.length) / n) % days.length]!);
  return out;
}

/**
 * Tentative dates for one week's pending sessions. Nothing is tied to a
 * weekday: runs spread over the days left (front-loaded so falling behind is
 * hard), a run and a lift can share a day, two runs only when there are more
 * runs than days. The long run goes on a weekend when it's long enough and
 * one is left, otherwise last; quality sits away from it. Legs avoid the day
 * before / of / after a hard run and stay 3+ days from the last leg day.
 */
export function scheduleWeek(input: {
  items: SchedItem[];
  days: string[];
  booked?: Booked[];
  weekendLongMin: number | null;
  /** Days that shouldn't get a hard run (low Recovery today). */
  avoidHard?: Set<string>;
  /** Days kept empty unless that would leave sessions unplaced (rest). */
  rest?: Set<string>;
}): Map<string, string> {
  const out = new Map<string, string>();
  const booked = input.booked ?? [];
  if (input.days.length === 0) return out;
  const restFree = input.days.filter((d) => !input.rest?.has(d));
  const runs = input.items.filter((i) => i.sport === "run").sort((a, b) => a.seq - b.seq);
  const lifts = input.items.filter((i) => i.sport === "lift").sort((a, b) => a.seq - b.seq);
  const rides = input.items.filter((i) => i.sport === "ride").sort((a, b) => a.seq - b.seq);
  const pool = (n: number) => (restFree.length >= n ? restFree : input.days);

  // --- Runs ------------------------------------------------------------------
  const runFree = pool(runs.length).filter((d) => !booked.some((b) => b.sport === "run" && b.date === d));
  const runDays = spread(runFree.length >= runs.length ? runFree : pool(runs.length), runs.length).sort();
  const assignRuns = new Map<string, string>();
  const slots = [...runDays];
  const take = (pick: (d: string) => boolean, prefer: "first" | "last") => {
    const idxs = slots.map((d, i) => (pick(d) ? i : -1)).filter((i) => i >= 0);
    if (!idxs.length) return null;
    const i = prefer === "first" ? idxs[0]! : idxs.at(-1)!;
    return slots.splice(i, 1)[0]!;
  };
  const long = runs.find((r) => r.kind.startsWith("long"));
  if (long) {
    const wantsWeekend = input.weekendLongMin != null && (long.duration_min ?? 0) >= input.weekendLongMin;
    const weekend = (d: string) => weekday(d) >= 5;
    let day =
      (wantsWeekend ? take(weekend, "first") : null) ?? take((d) => !input.avoidHard?.has(d), "last") ?? take(() => true, "last");
    if (wantsWeekend && day && !weekend(day)) {
      // Every slot is a weekday — move the long run onto a free weekend day.
      const sat = input.days.find((d) => weekend(d) && !runDays.includes(d) && !input.rest?.has(d));
      if (sat) day = sat;
    }
    if (day) assignRuns.set(long.id, day);
  }
  const longDay = long ? assignRuns.get(long.id) : undefined;
  for (const q of runs.filter((r) => r !== long && QUALITY_KINDS.has(r.kind))) {
    const ok = (d: string) =>
      !input.avoidHard?.has(d) &&
      (!longDay || Math.abs(daysBetween(d, longDay)) >= 2) &&
      !booked.some((b) => b.sport === "run" && isHardKind(b.kind) && Math.abs(daysBetween(d, b.date)) < 2);
    const day = take(ok, "first") ?? take((d) => !input.avoidHard?.has(d), "first") ?? take(() => true, "first");
    if (day) assignRuns.set(q.id, day);
  }
  for (const r of runs.filter((r) => !assignRuns.has(r.id))) {
    const day = take(() => true, "first") ?? input.days.at(-1)!;
    assignRuns.set(r.id, day);
  }
  for (const [id, d] of assignRuns) out.set(id, d);

  // --- Lifts -----------------------------------------------------------------
  const hardOn = new Set([
    ...runs.filter((r) => isHardKind(r.kind)).map((r) => assignRuns.get(r.id)!),
    ...booked.filter((b) => b.sport === "run" && isHardKind(b.kind)).map((b) => b.date),
  ]);
  // Days without a run first; doubles (run + lift) only for what's left,
  // easy-run days before hard ones.
  const liftFree = pool(lifts.length).filter((d) => !booked.some((b) => b.sport === "lift" && b.date === d));
  const runOn = new Set([...assignRuns.values(), ...booked.filter((b) => b.sport === "run").map((b) => b.date)]);
  const solo = liftFree.filter((d) => !runOn.has(d));
  const doubles = liftFree.filter((d) => runOn.has(d)).sort((a, b) => Number(hardOn.has(a)) - Number(hardOn.has(b)) || a.localeCompare(b));
  const liftDays = (
    lifts.length <= solo.length
      ? spread(solo, lifts.length)
      : [...solo, ...spread(doubles.length ? doubles : liftFree, lifts.length - solo.length)]
  ).sort();
  const lastLegs = booked.filter((b) => b.sport === "lift" && b.kind === "legs").map((b) => b.date).sort().at(-1) ?? null;
  const legsScore = (d: string) => {
    let s = 0;
    if (hardOn.has(addDays(d, 1))) s -= 10; // never the day before a long / hard run
    if (hardOn.has(d)) s -= 3;
    if (hardOn.has(addDays(d, -1))) s -= 2;
    if (lastLegs && daysBetween(d, lastLegs) < 3) s -= 6;
    for (let n = 2; n <= 3; n++) if (!hardOn.has(addDays(d, n))) s += 0.5;
    return s;
  };
  const freeLiftDays = [...liftDays];
  for (const l of lifts.filter((l) => l.kind === "legs")) {
    const best = freeLiftDays
      .map((d, i) => ({ d, i, s: legsScore(d) }))
      .sort((a, b) => b.s - a.s || a.i - b.i)[0];
    if (!best) break;
    freeLiftDays.splice(best.i, 1);
    out.set(l.id, best.d);
  }
  // Push / pull alternate, starting opposite the last upper session.
  const lastUpper = booked
    .filter((b) => b.sport === "lift" && (b.kind === "push" || b.kind === "pull"))
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1)?.kind;
  const uppers = lifts.filter((l) => l.kind !== "legs");
  const ordered: SchedItem[] = [];
  let want = lastUpper === "push" ? "pull" : "push";
  while (uppers.length) {
    const i = uppers.findIndex((u) => u.kind === want);
    ordered.push(uppers.splice(i >= 0 ? i : 0, 1)[0]!);
    want = want === "push" ? "pull" : "push";
  }
  ordered.forEach((l, i) => out.set(l.id, freeLiftDays[i] ?? liftDays.at(-1) ?? input.days[0]!));

  // --- Rides: the least busy days, never the day before a hard run ----------
  const busy = (d: string) => [...out.values()].filter((x) => x === d).length + booked.filter((b) => b.date === d).length;
  for (const r of rides) {
    const day = [...pool(rides.length)]
      .sort((a, b) => Number(hardOn.has(addDays(a, 1))) - Number(hardOn.has(addDays(b, 1))) || busy(a) - busy(b) || a.localeCompare(b))[0];
    if (day) out.set(r.id, day);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Weekly miles — planned ahead, and replayed against what was actually run
// ---------------------------------------------------------------------------

/** A logged run, as the projection sees it. `hard`: null when there's no HR data to tell. */
export type RunLog = { date: string; km: number; hard: boolean | null };

export type WeekTarget = {
  /** Monday of the week. */
  week: string;
  index: number;
  phase: PlanPhase;
  cutback: boolean;
  longKm: number;
  easyKm: number;
  /** Where the build-phase speed work is up to (0 = first session). */
  qualityStep: number;
  /** The week's long run before any cutback or taper, unrounded. */
  fullLongKm: number;
  /** Full week as planned: the long run plus the other runs, counted as easy miles. */
  totalKm: number;
};

/** A week that went differently enough to change the ones after it. */
export type Deviation = { week: string; kind: "behind" | "ahead"; actualKm: number; plannedKm: number; longestKm: number; plannedLongKm: number };

/** Phases by week, counted back from race day — these never move. */
export function planShape(planMonday: string, raceDate: string) {
  const raceWeek = mondayOf(raceDate);
  const weeks: string[] = [];
  for (let m = planMonday; m < raceWeek; m = addDays(m, 7)) weeks.push(m);
  const n = weeks.length;
  const taper = n >= 8 ? 2 : n >= 3 ? 1 : 0;
  const peak = Math.max(0, Math.round((n - taper) * 0.2));
  const build = Math.max(0, Math.round((n - taper) * 0.35));
  const base = Math.max(0, n - taper - peak - build);
  const phaseOf = (w: number): PlanPhase => (w < base ? "base" : w < base + build ? "build" : w < base + build + peak ? "peak" : "taper");
  return { weeks, raceWeek, base, rampWeeks: Math.max(1, base + build), phaseOf };
}

/** Where a new plan starts from: the longest recent run, the race and the easy pace. */
export function startBaseline(i: { planMonday: string; raceKm: number; startLongKm?: number | null; easyPace?: number | null }): PlanBaseline {
  const pace = i.easyPace && i.easyPace > 0 ? i.easyPace : DEFAULT_EASY_PACE;
  // Longest recent continuous run + ½ mi, else 45 min of easy running.
  const startLong = i.startLongKm ? halfMiKm(i.startLongKm + KM_PER_MI / 2, 2) : halfMiKm(45 / pace, 2);
  // Peak long run ≈ the race distance up to a half marathon (6 mi for 10K and
  // shorter); past that, at least a half marathon or ¾ of the race (a 14.2 mi
  // double → 13 mi, a marathon → ~20 mi). Never more than ~150 min of easy running.
  const raceLong =
    i.raceKm <= 10.5 ? Math.max(i.raceKm * 1.5, 6 * KM_PER_MI) : i.raceKm <= 21.2 ? i.raceKm : Math.max(21.1, i.raceKm * 0.75);
  return {
    week: i.planMonday,
    pace,
    peak_long_km: halfMiKm(Math.min(150 / pace, Math.max(startLong + 2 * KM_PER_MI, raceLong)), 2),
    anchor: { week: 0, long_km: startLong, easy_km: 30 / pace },
    prev_week_km: null,
    prev_long_km: null,
    best_week_km: 0,
    best_long_km: 0,
    short_weeks: 0,
    rest_week: null,
    long_ceiling: null,
  };
}

const longRuns = (targets: WeekTarget[]): Record<string, number> => Object.fromEntries(targets.map((t) => [t.week, t.fullLongKm]));

/**
 * The same build with a different number of runs: it ramps on from last
 * week's long run, and the long runs get no longer than they were going to be.
 */
export function reanchor(b: PlanBaseline, planMonday: string, upcoming: WeekTarget[]): PlanBaseline {
  const ahead = upcoming.filter((t) => t.week >= b.week);
  const now = ahead[0];
  if (!now) return b;
  // In the plan's first week there's no last week yet: grow from this one as planned.
  const prevLong = b.prev_long_km ?? now.fullLongKm;
  const prevWeek = b.prev_week_km ?? now.totalKm;
  return {
    ...b,
    prev_long_km: prevLong,
    prev_week_km: prevWeek,
    best_long_km: Math.max(b.best_long_km, prevLong),
    best_week_km: Math.max(b.best_week_km, prevWeek),
    long_ceiling: longRuns(ahead),
    anchor: { week: Math.round(daysBetween(b.week, planMonday) / 7) - 1, long_km: prevLong, easy_km: 2 * KM_PER_MI, moved: true },
  };
}

/**
 * Every week's miles from `baseline.week` to the taper. With a run log, the
 * weeks so far are replayed. A week that went to plan changes nothing. One
 * that fell well short holds the build where it was (it slides back a week,
 * never a catch-up); more in a row step it down, and getting back to miles
 * you've already handled goes quicker than new ones. A week that went further
 * moves the build up from there. New miles always stay inside the same limits
 * (~10% more a week, long run at most a mile longer).
 *
 * It's a function of the logs, not of the stored plan, so re-running it can't
 * compound and a late-synced run corrects itself.
 */
export function projectWeeks(i: {
  planMonday: string;
  raceDate: string;
  runs: number;
  baseline: PlanBaseline;
  log?: RunLog[];
  today?: string;
  /** Weeks before this Monday are over and fully synced; later ones only count when they run ahead. */
  settledBefore?: string;
  /** Build-phase speed sessions missed so far — later ones pick up where they left off. */
  qualityMissed?: number;
}): { targets: WeekTarget[]; deviations: Deviation[]; startOf: Map<string, PlanBaseline> } {
  const shape = planShape(i.planMonday, i.raceDate);
  const { pace, peak_long_km: peakKm } = i.baseline;
  let { anchor, prev_week_km: prevWeek, prev_long_km: prevLong, best_week_km: bestWeek, best_long_km: bestLong, short_weeks: short, rest_week: restWeek, long_ceiling: ceiling } = i.baseline;
  const targets: WeekTarget[] = [];
  const deviations: Deviation[] = [];
  const startOf = new Map<string, PlanBaseline>();
  // Judged on a full week: the long run plus the other runs as easy.
  const fullWeek = (l: number, e: number) => l + e * Math.max(0, i.runs - 1);

  shape.weeks.forEach((week, w) => {
    if (week < i.baseline.week) return;
    startOf.set(week, {
      ...i.baseline,
      week,
      anchor,
      prev_week_km: prevWeek,
      prev_long_km: prevLong,
      best_week_km: bestWeek,
      best_long_km: bestLong,
      short_weeks: short,
      rest_week: restWeek,
      long_ceiling: ceiling,
    });
    const phase = shape.phaseOf(w);
    const taper = phase === "taper";
    // Every 4th week backs off — unless one of the last two already was a rest.
    const cutback = !taper && w > 0 && (w + 1) % 4 === 0;
    const progress = Math.min(1, Math.max(0, w - anchor.week) / Math.max(1, shape.rampWeeks - 1 - anchor.week));
    let longKm = phase === "peak" || taper ? peakKm : Math.min(peakKm, anchor.long_km + (peakKm - anchor.long_km) * progress);
    let easyKm = anchor.easy_km + (Math.max(45 / pace, anchor.easy_km) - anchor.easy_km) * progress;
    // The long run grows at most a mile a week and weekly miles ~10%, on
    // unrounded numbers so rounding can't compound. Cutbacks and the taper
    // come off the capped week.
    if (prevLong) longKm = Math.min(longKm, prevLong + KM_PER_MI);
    if (ceiling?.[week]) longKm = Math.min(longKm, ceiling[week]);
    if (prevWeek) {
      let cap = Math.max(prevWeek * 1.1, prevWeek + KM_PER_MI / 2);
      if (prevWeek < bestWeek) cap = Math.max(cap, Math.min(bestWeek, Math.max(prevWeek * 1.25, prevWeek + 1.5 * KM_PER_MI)));
      // Once the build has moved, the long run comes first: easy runs wait at their level.
      if (anchor.moved && i.runs > 1 && fullWeek(longKm, easyKm) > cap) {
        easyKm = Math.max(Math.min(easyKm, anchor.easy_km), (cap - longKm) / (i.runs - 1));
      }
      const total = fullWeek(longKm, easyKm);
      if (total > cap) {
        // Keep the long run you've already reached; the easy runs give first.
        const long = Math.max((longKm * cap) / total, Math.min(longKm, prevLong ?? 0, cap));
        easyKm = i.runs > 1 ? (cap - long) / (i.runs - 1) : easyKm;
        longKm = long;
      }
    }
    const full = { week: fullWeek(longKm, easyKm), long: longKm, easy: easyKm };
    const factor = taper ? (w === shape.weeks.length - 1 ? 0.6 : 0.75) : 1;
    const backOff = cutback && (restWeek == null || w - restWeek > 2);
    const long = halfMiKm(longKm * factor * (backOff ? 0.75 : 1), 2);
    const easy = halfMiKm(easyKm * factor * (backOff ? 0.85 : 1), 2);
    const planned = fullWeek(long, easy);
    targets.push({
      week,
      index: w,
      phase,
      cutback,
      longKm: long,
      easyKm: easy,
      qualityStep: Math.max(0, w - shape.base - (i.qualityMissed ?? 0)),
      fullLongKm: full.long,
      totalKm: planned,
    });
    if (taper) return;

    // If the week goes to plan, the next one builds on it.
    let nextWeek = backOff ? prevWeek : full.week;
    let nextLong = backOff ? prevLong : full.long;
    let fellShort = false;

    const over = !!i.settledBefore && week < i.settledBefore;
    const started = !!i.today && week <= i.today;
    if (i.log && (over || started)) {
      const runs = i.log.filter((r) => r.date >= week && r.date <= addDays(week, 6));
      const actual = runs.reduce((s, r) => s + r.km, 0);
      const longest = Math.max(0, ...runs.map((r) => r.km));
      // A back-off week only counts as "ahead" when it beats a normal week.
      const beatWeek = Math.max(planned, backOff ? (prevWeek ?? 0) : 0);
      const beatLong = Math.max(long, backOff ? (prevLong ?? 0) : 0);
      const weekUp = actual > beatWeek * 1.2;
      const longUp = longest > beatLong + 0.9 * KM_PER_MI;
      const weekDown = over && actual < planned * (backOff ? 0.5 : 0.7);
      const longDown = over && !backOff && longest < long * 0.75;
      if (weekUp || longUp || weekDown || longDown) {
        const recentLongest = Math.max(0, ...i.log.filter((r) => r.date <= addDays(week, 6) && r.date > addDays(week, -15)).map((r) => r.km));
        // Extra miles count, up to a point: one big week isn't a new normal.
        // The first short week holds the level you'd reached; each one after it
        // takes some off, down to 60% of your best.
        fellShort = !weekUp && !longUp;
        const keep = short > 0 ? 0.85 : 1;
        if (weekUp) nextWeek = Math.min(actual, beatWeek * 1.25);
        else if (weekDown) nextWeek = Math.max(Math.min(actual, full.week), (prevWeek ?? full.week * 0.85) * keep, bestWeek * 0.6);
        if (longUp) nextLong = Math.min(longest, beatLong + 2 * KM_PER_MI);
        // Short of the long run: whatever you've covered in the last 3 weeks still counts.
        else if (longDown) nextLong = Math.min(full.long, Math.max(recentLongest, (prevLong ?? full.long * 0.85) * keep, bestLong * 0.6));
        // Falling short never makes a later long run longer than it was going
        // to be; going further lifts that limit.
        ceiling = fellShort
          ? longRuns(
              projectWeeks({
                ...i,
                log: undefined,
                baseline: {
                  ...i.baseline,
                  week: addDays(week, 7),
                  anchor,
                  prev_week_km: backOff ? prevWeek : full.week,
                  prev_long_km: backOff ? prevLong : full.long,
                  best_week_km: Math.max(bestWeek, full.week),
                  best_long_km: Math.max(bestLong, full.long),
                  short_weeks: 0,
                  rest_week: restWeek,
                  long_ceiling: ceiling,
                },
              }).targets,
            )
          : null;
        const others = runs.length > 1 ? (actual - longest) / (runs.length - 1) : 0;
        anchor = {
          week: w,
          long_km: nextLong ?? full.long,
          easy_km: weekUp ? Math.max(full.easy, Math.min(others, full.easy * 1.5)) : Math.min(full.easy, anchor.easy_km),
          moved: true,
        };
        if (over && actual < planned * 0.6) restWeek = w;
        deviations.push({
          week,
          kind: weekUp || (longUp && !weekDown) ? "ahead" : "behind",
          actualKm: actual,
          plannedKm: planned,
          longestKm: longest,
          plannedLongKm: long,
        });
      }
    }
    short = fellShort ? short + 1 : 0;
    prevWeek = nextWeek;
    prevLong = nextLong;
    bestWeek = Math.max(bestWeek, nextWeek ?? 0);
    bestLong = Math.max(bestLong, nextLong ?? 0);
  });
  return { targets, deviations, startOf };
}

// ---------------------------------------------------------------------------
// Sessions for a week
// ---------------------------------------------------------------------------

export type Draft = Omit<GeneratedWorkout, "date" | "week_index">;
export type RunRole = "long" | "quality" | "easy";
type RunContext = { pace: number; t: ReturnType<typeof targets>; zones: PaceZone[] | null };

/** A week's runs: the long run, one quality session (not in a cutback), the rest easy. */
export const runRoles = (n: number, cutback: boolean): RunRole[] =>
  Array.from({ length: n }, (_, k) => (k === 0 ? "long" : k === 1 && !cutback ? "quality" : "easy"));

export function runDraft(role: RunRole, wt: WeekTarget, ctx: RunContext, km?: number): Draft {
  const { pace, t } = ctx;
  if (role === "quality") return qualitySession(wt.phase, wt.qualityStep, km ?? wt.easyKm, pace, t, ctx.zones);
  if (role === "easy") return { sport: "run", phase: wt.phase, notes: null, ...easyRunFields(km ?? wt.easyKm, pace, t.easy) };
  const longKm = km ?? wt.longKm;
  const longMin = Math.round(longKm * pace);
  const steady = halfMiKm(Math.min(2 * KM_PER_MI, longKm / 4));
  return {
    sport: "run",
    kind: "long",
    title: `Long run · ${fmtMi(longKm)}`,
    phase: wt.phase,
    duration_min: longMin,
    distance_km: longKm,
    steps:
      wt.phase === "peak" && longMin >= 60
        ? [
            { label: "Easy", km: r2(longKm - steady), target: t.easy },
            { label: "Steady finish", km: steady, target: t.steady },
          ]
        : [{ label: "Long easy run", km: longKm, target: t.easy }],
    notes: longMin >= 75 ? "Fuel: take gels from ~45 min (Kova adds the carbs to that day's target)." : null,
  };
}

/** Race week: up to two short shakeouts. */
export const shakeoutCount = (runs: number) => Math.min(2, Math.max(1, runs - 1));
export const shakeoutDraft = (ctx: RunContext): Draft => ({
  sport: "run",
  phase: "race",
  notes: "Keep it short and easy.",
  ...easyRunFields(2 * KM_PER_MI, ctx.pace, ctx.t.easy, { strides: true, label: "Shakeout" }),
});

/** Sessions a full week gets in each phase — the taper and race week lighten everything. */
export const liftCount = (phase: PlanPhase, lifts: number) => (phase === "race" ? Math.min(lifts, 2) : phase === "taper" ? Math.min(lifts, 3) : lifts);
export const rideCount = (phase: PlanPhase, rides: number) => (phase === "race" ? 0 : rides);

/** `n` lifts: legs first, then push / pull alternating from `next`; light full-body in the taper. */
export function liftKinds(phase: PlanPhase, n: number, legsPerWeek: number, next: "push" | "pull"): { kinds: LiftKind[]; next: "push" | "pull" } {
  const light = phase === "taper" || phase === "race";
  const legs = light || n < 2 ? 0 : Math.min(legsPerWeek, n - 1);
  const kinds = Array.from({ length: n }, (_, k): LiftKind => {
    if (light || n === 1) return "full";
    if (k < legs) return "legs";
    const kind = next;
    next = kind === "push" ? "pull" : "push";
    return kind;
  });
  return { kinds, next };
}

export const liftDraft = (kind: LiftKind, phase: PlanPhase): Draft => ({
  sport: "lift",
  kind,
  title: liftTitle(kind),
  phase,
  duration_min: kind === "full" ? 35 : 50,
  distance_km: null,
  steps: null,
  notes: liftNotes(kind),
});

export function rideDraft(phase: PlanPhase, easy: string | null): Draft {
  const minutes = phase === "taper" ? 30 : phase === "build" || phase === "peak" ? 60 : 45;
  return {
    sport: "ride",
    kind: "endurance",
    title: `Easy ride · ${minutes} min`,
    phase,
    duration_min: minutes,
    distance_km: null,
    steps: [{ label: "Endurance ride", minutes, target: easy }],
    notes: "Aerobic cross-training — keep it conversational.",
  };
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

export function generatePlan(input: EngineInput): PlanPreview {
  const { settings, race } = input;
  const t = targets(input);
  const c = planCounts(settings);
  const planMonday = mondayOf(input.start);
  const shape = planShape(planMonday, race.date);
  const { raceWeek } = shape;
  const weeks = [...shape.weeks, raceWeek];
  const baseline = startBaseline({ planMonday, raceKm: race.km, startLongKm: input.startLongKm, easyPace: input.easyPace });
  const ctx: RunContext = { pace: baseline.pace, t, zones: input.paceZones };

  const drafts: (Draft & { week: string })[] = [];
  const daysIn = (m: string, endOffset = 0) =>
    dayRange(m < input.start ? input.start : m, [addDays(m, 6), addDays(race.date, -1 - endOffset)].sort()[0]!);
  /**
   * The first week: what's left of the target after what was already logged
   * that week (or, without that, the target scaled to the days left).
   */
  const scaled = (n: number, m: string, sport: "runs" | "lifts" | "rides") => {
    const days = daysIn(m).length;
    if (m === planMonday && input.doneFirstWeek) return Math.max(0, Math.min(days, n - input.doneFirstWeek[sport]));
    return Math.min(n, Math.ceil((n * days) / 7));
  };

  // --- 1. Runs ------------------------------------------------------------------
  const phases: PlanPreview["phases"] = [];
  for (const wt of projectWeeks({ planMonday, raceDate: race.date, runs: c.runs, baseline }).targets) {
    const last = phases.at(-1);
    if (last?.phase === wt.phase) last.end = addDays(wt.week, 6);
    else phases.push({ phase: wt.phase, start: wt.week < input.start ? input.start : wt.week, end: addDays(wt.week, 6) });
    for (const role of runRoles(scaled(c.runs, wt.week, "runs"), wt.cutback)) drafts.push({ ...runDraft(role, wt, ctx), week: wt.week });
  }
  phases.push({ phase: "race", start: raceWeek < input.start ? input.start : raceWeek, end: race.date });
  for (let k = 0; k < shakeoutCount(c.runs); k++) drafts.push({ ...shakeoutDraft(ctx), week: raceWeek });

  // --- 2. Lifts (Push / Pull / Legs) & rides --------------------------------------
  let next: "push" | "pull" = "push";
  weeks.forEach((m, w) => {
    const phase = m === raceWeek ? "race" : shape.phaseOf(w);
    const light = phase === "taper" || phase === "race";
    const lifts = liftKinds(phase, light ? liftCount(phase, c.lifts) : scaled(c.lifts, m, "lifts"), c.legs, next);
    next = lifts.next;
    for (const kind of lifts.kinds) drafts.push({ ...liftDraft(kind, phase), week: m });
    const rides = phase === "race" ? 0 : scaled(c.rides, m, "rides");
    for (let k = 0; k < rides; k++) drafts.push({ ...rideDraft(phase, t.easy), week: m });
  });

  // --- 3. Tentative days ------------------------------------------------------------
  const out: GeneratedWorkout[] = [];
  const booked: Booked[] = [];
  weeks.forEach((m, wi) => {
    const items = drafts.map((d, i) => ({ d, i })).filter(({ d }) => d.week === m);
    const isRaceWeek = m === raceWeek;
    const days = daysIn(m, isRaceWeek ? 1 : 0);
    const dates = scheduleWeek({
      items: items.map(({ d, i }) => ({ id: String(i), sport: d.sport, kind: d.kind, duration_min: d.duration_min, seq: i })),
      days: days.length ? days : [m < input.start ? input.start : m],
      booked: booked.filter((b) => b.date >= addDays(m, -3)),
      weekendLongMin: c.weekendLongMin,
    });
    for (const { d, i } of items) {
      const { week: _w, ...w } = d;
      void _w;
      const date = dates.get(String(i)) ?? days[0] ?? m;
      out.push({ ...w, date, week_index: wi });
      booked.push({ date, sport: w.sport, kind: w.kind });
    }
  });
  out.push({
    date: race.date,
    week_index: weeks.length - 1,
    sport: "run",
    kind: "race",
    title: race.name,
    phase: "race",
    duration_min: Math.round(race.estimate_min),
    distance_km: race.km,
    steps: [{ label: "Race", minutes: null, target: "Start conservatively" }],
    notes: null,
  });

  out.sort((a, b) => a.date.localeCompare(b.date) || sportOrder(a.sport) - sportOrder(b.sport));
  return { workouts: out, phases, peakLongRunMin: Math.round(baseline.peak_long_km * baseline.pace), peakLongRunKm: baseline.peak_long_km, baseline };
}

const sportOrder = (s: PlanSport) => (s === "run" ? 0 : s === "ride" ? 1 : 2);

function qualitySession(
  phase: PlanPhase,
  buildWeek: number,
  easyKm: number,
  pace: number,
  t: ReturnType<typeof targets>,
  zones: PaceZone[] | null,
): Draft {
  if (phase === "base") {
    return { sport: "run", phase, notes: null, ...easyRunFields(easyKm, pace, t.easy, { strides: true }) };
  }
  // Tempo work is timed — effort for a set time, whatever the day's pace.
  // The title carries a rough distance at threshold pace (jogs at easy pace).
  // Zones from easy-only efforts can sit slower than easy pace; never estimate slower than 90% of it.
  const threshold = Math.min(zonePace(zones, "threshold") ?? Infinity, pace * 0.9);
  const tempo = (title: string, reps: number, mins: number): Draft => {
    const jog = reps > 1 ? 2 : 0;
    const km = reps * (mins / threshold + jog / pace);
    return {
      sport: "run",
      kind: "tempo",
      title: `${title} · ${approxMi(km)}`,
      phase,
      duration_min: reps * (mins + jog),
      distance_km: null,
      steps:
        reps > 1
          ? [{ label: "Tempo", repeat: reps, steps: [{ label: "Threshold", minutes: mins, target: t.threshold }, { label: "Easy jog", minutes: jog }] }]
          : [{ label: "Continuous tempo", minutes: mins, target: t.threshold }],
      notes: null,
    };
  };
  if (phase === "taper") return tempo("Tempo 2 × 8 min", 2, 8);
  if (phase === "peak") return tempo("Tempo 20 min", 1, 20);
  // Build: alternate tempo and intervals, growing.
  if (buildWeek % 2 === 0) {
    const [reps, mins] = buildWeek < 2 ? [2, 8] : buildWeek < 4 ? [3, 8] : [3, 10];
    return tempo(`Tempo ${reps} × ${mins} min`, reps, mins);
  }
  // Interval reps are a distance (800 m), recoveries a time.
  const reps = buildWeek < 3 ? 5 : 6;
  const rep = 0.8;
  const interval = Math.min(zonePace(zones, "interval") ?? Infinity, pace * 0.8);
  const km = reps * rep + (reps * 2) / pace;
  return {
    sport: "run",
    kind: "intervals",
    title: `Intervals ${reps} × 800 m · ${approxMi(km)}`,
    phase,
    duration_min: Math.round(reps * (rep * interval + 2)),
    distance_km: null,
    steps: [{ label: "Intervals", repeat: reps, steps: [{ label: "Hard", km: rep, target: t.interval }, { label: "Easy jog", minutes: 2 }] }],
    notes: null,
  };
}
