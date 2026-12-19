/**
 * Plan adaptation — pure.
 *
 * matchSessions(): which planned session each logged workout was. Plans are
 * weekly targets, so it's by week, and by what the workout actually was: how
 * far, how hard, which lift.
 *
 * reconcile(): follows what Parker actually did and is applied automatically:
 * done sessions move to the day they were done, the miles still to come follow
 * the miles run (lib/plan-volume.ts), and what's left of the week re-flows
 * over the days left (easy-only or rest today when Recovery is low).
 *
 * proposeChanges(): judgment calls (injury, pain, ramp rate, a different
 * number of sessions a week) — stored as suggestions; nothing changes until
 * one is accepted.
 */
import { addDays } from "@/lib/utils";
import {
  dayRange,
  easyRunFields,
  liftNotes,
  liftTitle,
  mondayOf,
  planPace,
  resizeRun,
  weekday,
  WEEKDAYS,
  type Booked,
  type LiftKind,
} from "@/lib/plan-engine";
import { runRole, targetSuggestions, volumeChanges, type VolumeInput } from "@/lib/plan-volume";
import type { PlanOp, PlanSettings, PlanWorkout } from "@/types";

export type WorkoutState = "done" | "missed" | "skipped" | "today" | "upcoming";

export type AdaptWorkout = PlanWorkout & {
  state: WorkoutState;
  /** Matched activity duration (min) when done. */
  actual_min: number | null;
  /** Day the matched activity was done. */
  actual_date?: string | null;
  /** Lift kind of the matched Hevy workout (from its title). */
  actual_kind?: LiftKind | null;
  /** Distance of the matched run (km), and whether it was run hard (null: no HR data). */
  actual_km?: number | null;
  actual_hard?: boolean | null;
};

export type Proposal = { key: string; title: string; reason: string; ops: PlanOp[]; silent?: boolean; /** Replaces the line shown for the same key. */ overwrite?: boolean };

export type AdaptInput = {
  today: string;
  workouts: AdaptWorkout[];
  recovery: number | null;
  ratio: number | null;
  /** Active lower-body injuries (current severity). */
  injuries: { id: string; name: string; severity: number; lower: boolean; rising: boolean }[];
  easyTarget: string | null;
  /** Sessions per week: what was planned and what's been logged. */
  weekly?: Omit<Parameters<typeof targetSuggestions>[0], "lowerPain">;
};

const QUALITY = new Set(["tempo", "intervals", "test"]);
const isRun = (w: PlanWorkout) => w.sport === "run" && w.kind !== "race";
const weekKey = (d: string) => d.slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-26" → "Thu Nov 26". */
export const dayLabel = (iso: string) => `${WEEKDAYS[weekday(iso)]} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

export function proposeChanges(input: AdaptInput): Proposal[] {
  const { today, workouts } = input;
  const out: Proposal[] = [];
  const upcoming = workouts.filter((w) => w.state === "upcoming" || w.state === "today");
  const within = (w: PlanWorkout, days: number) => w.date >= today && w.date <= addDays(today, days);
  const worstLower = input.injuries.filter((i) => i.lower).sort((a, b) => b.severity - a.severity)[0];
  const pace = planPace(workouts);

  // 1. Injury 4+: swap the next week's runs for easy rides.
  if (worstLower && worstLower.severity >= 4) {
    const runs = upcoming.filter((w) => isRun(w) && within(w, 7));
    if (runs.length) {
      out.push({
        key: `injury-xt:${worstLower.id}:${weekKey(today)}`,
        title: `Cross-train instead of running this week`,
        reason: `${worstLower.name} is ${worstLower.severity}/10. Swapping ${runs.length} run${runs.length === 1 ? "" : "s"} for easy rides keeps your fitness without loading it.`,
        ops: runs.map((w) => ({
          op: "update",
          id: w.id,
          changes: {
            sport: "ride",
            kind: "endurance",
            distance_km: null,
            title: `Easy ride (instead of run) · ${Math.round(w.duration_min ?? 40)} min`,
            steps: [{ label: "Easy ride", minutes: Math.round(w.duration_min ?? 40), target: input.easyTarget }],
            notes: `Was: ${w.title}`,
          },
        })),
      });
    }
  } else if (worstLower && worstLower.severity >= 1) {
    // 2. Injury 1–3: no quality work.
    const quality = upcoming.filter((w) => QUALITY.has(w.kind) && within(w, 7));
    if (quality.length) {
      out.push({
        key: `injury-easy:${worstLower.id}:${weekKey(today)}`,
        title: "Easy running only this week",
        reason: `${worstLower.name} is ${worstLower.severity}/10 — keep runs easy until it settles.`,
        ops: quality.map((w) => ({
          op: "update",
          id: w.id,
          // Same time on feet, as an easy run in miles.
          changes: { ...easyRunFields((w.duration_min ?? 30) / pace, pace, input.easyTarget), notes: `Was: ${w.title}` },
        })),
      });
    }
  }

  // 3. Ramping too fast: trim the next 3 days of running by 20%.
  if (input.ratio != null && input.ratio > 1.5) {
    const runs = upcoming.filter((w) => isRun(w) && within(w, 3) && (w.duration_min ?? 0) >= 20);
    if (runs.length) {
      out.push({
        key: `ramp:${today}`,
        title: "Trim the next few runs by 20%",
        reason: `Load ratio is ${input.ratio} (above 1.5) — fatigue is outpacing fitness, a common injury-risk pattern.`,
        ops: runs.map((w) => ({
          op: "update",
          id: w.id,
          changes: resizeRun(w, { km: w.distance_km ? w.distance_km * 0.8 : null, minutes: (w.duration_min ?? 30) * 0.8 }),
        })),
      });
    }
  }

  // 4. Two weeks of more (or fewer) sessions than planned: offer that as the target.
  if (input.weekly) out.push(...targetSuggestions({ ...input.weekly, lowerPain: worstLower?.severity ?? null }));
  return out;
}

// ---------------------------------------------------------------------------
// Matching — what each logged workout was
// ---------------------------------------------------------------------------

export type LoggedSession = {
  id: string;
  date: string;
  minutes: number;
  title: string;
  sport: "run" | "ride" | "lift";
  kind: LiftKind | null;
  km: number | null;
  hard: boolean | null;
};

/**
 * Logged workout per planned session id. A run counts as the long run only if
 * it was about that long, and as the speed session first when it was run hard;
 * otherwise it's one of the easy runs. A short run never ticks off the long
 * run while there's still time that week to do it. Lifts go by Push / Pull /
 * Legs, rides in order.
 */
export function matchSessions(workouts: PlanWorkout[], pool: LoggedSession[], today: string): Map<string, LoggedSession> {
  const matched = new Map<string, LoggedSession>();
  const live = workouts.filter((w) => w.status !== "skipped").sort((a, b) => a.date.localeCompare(b.date));
  const pace = planPace(workouts);
  const thisWeek = mondayOf(today);
  const spare: LoggedSession[] = [];
  const openFor = (d: LoggedSession) => live.filter((w) => !matched.has(w.id) && w.sport === d.sport && mondayOf(w.date) === mondayOf(d.date));
  for (const d of [...pool].sort((a, b) => a.date.localeCompare(b.date))) {
    const open = openFor(d);
    let hit: PlanWorkout | undefined;
    if (d.sport === "run") {
      const runs = open.filter((w) => w.kind !== "race");
      const km = d.km ?? d.minutes / pace;
      const kmOf = (w: PlanWorkout) => w.distance_km ?? (w.duration_min ?? 0) / pace;
      const long = runs.find((w) => runRole(w) === "long");
      const speed = runs.find((w) => QUALITY.has(w.kind));
      const easy = runs.find((w) => w !== long && w !== speed);
      // Judged by the long run's own distance only: easy runs get resized from
      // what this decides, so using theirs could go back and forth.
      const wasLong = long && km >= kmOf(long) * (easy ? 0.85 : 0.75);
      hit =
        open.find((w) => w.kind === "race" && w.date === d.date) ??
        (d.hard && speed && !(wasLong && km > kmOf(speed) * 1.5) ? speed : wasLong ? long : (easy ?? speed));
      if (!hit && runs.length) spare.push(d);
    } else if (d.sport === "lift") {
      hit = open.find((w) => w.kind === d.kind) ?? open.find((w) => w.kind === "full") ?? open[0];
    } else {
      hit = open[0];
    }
    if (hit) matched.set(hit.id, d);
  }
  // Once the week is over, a cut-short long run was still the long run.
  for (const d of spare.filter((d) => mondayOf(d.date) < thisWeek)) {
    const hit = openFor(d).find((w) => w.kind !== "race");
    if (hit) matched.set(hit.id, d);
  }
  return matched;
}

// ---------------------------------------------------------------------------
// reconcile — automatic, follows what was actually done
// ---------------------------------------------------------------------------

export type ReconcileInput = {
  today: string;
  workouts: AdaptWorkout[];
  settings: PlanSettings;
  raceDate: string;
  /** What the weekly miles are worked out from; without it only dates adapt. */
  volume?: Pick<VolumeInput, "baseline" | "log" | "settledBefore" | "locked" | "paceZones" | "hrFloors"> | null;
  /** First day of the plan (its Monday is week 0). */
  planStart: string;
  recovery: number | null;
  /** Worst active lower-body pain (0–10), if any. */
  lowerPain: number | null;
  /** Logged runs / lifts / rides (spacing context, incl. before the plan). */
  logged?: Booked[];
  /** Keys of adjustments already applied. */
  appliedKeys: Set<string>;
};

const pending = (w: AdaptWorkout) => w.state === "upcoming" || w.state === "today";

/**
 * One pass of automatic adjustments; the caller applies the first proposal,
 * re-matches, and calls again until nothing changes. Silent proposals are
 * bookkeeping (dates following reality) and aren't listed on the plan card.
 */
export function reconcile(input: ReconcileInput): Proposal[] {
  const { workouts } = input;
  // Before the plan starts, "today" for scheduling is its first day.
  const today = input.today < input.planStart ? input.planStart : input.today;
  const live = workouts.filter((w) => w.state !== "skipped");
  const week = mondayOf(today);

  // 1. Done sessions sit on the day (and, for lifts, the kind) actually done.
  const sync: PlanOp[] = [];
  const swapped = new Set<string>();
  const liftChanges = (k: string) => ({ kind: k, title: liftTitle(k), notes: liftNotes(k) });
  for (const w of live.filter((w) => w.state === "done" && w.actual_date)) {
    const changes: Extract<PlanOp, { op: "update" }>["changes"] = {};
    if (w.actual_date !== w.date) changes.date = w.actual_date!;
    if (w.sport === "lift" && w.actual_kind && w.actual_kind !== w.kind) {
      Object.assign(changes, liftChanges(w.actual_kind));
      // Did Legs in a Push slot → the week's pending Legs becomes the Push.
      const other = live.find(
        (o) => o.sport === "lift" && pending(o) && !swapped.has(o.id) && o.kind === w.actual_kind && mondayOf(o.date) === mondayOf(w.date),
      );
      if (other) {
        swapped.add(other.id);
        sync.push({ op: "update", id: other.id, changes: liftChanges(w.kind) });
      }
    }
    if (Object.keys(changes).length) sync.push({ op: "update", id: w.id, changes });
  }
  // A pinned day that passed without the session: let Kova place it again.
  for (const w of live.filter((w) => w.pinned && pending(w) && w.date < today)) {
    sync.push({ op: "update", id: w.id, changes: { pinned: false } });
  }
  if (sync.length) return [{ key: `sync:${today}`, title: "", reason: "", ops: sync, silent: true }];

  // 2. The miles still to come follow the miles actually run.
  if (input.volume) {
    const changes = volumeChanges(
      { ...input.volume, today: input.today, workouts, settings: input.settings, planStart: input.planStart, raceDate: input.raceDate, lowerPain: input.lowerPain },
      input.appliedKeys,
    );
    if (changes.length) return changes;
  }

  // 3. Re-flow what's left of this week over the days left (silent), around pinned sessions.
  const ops = reflowWeek(live, week, {
    today,
    raceDate: input.raceDate,
    settings: input.settings,
    recovery: input.recovery,
    lowerPain: input.lowerPain,
    logged: input.logged,
  });
  if (ops.length) return [{ key: `reflow:${today}`, title: "", reason: "", ops, silent: true }];
  return [];
}

/** A pinned session Parker moved, still ahead — re-planning works around it. */
const pinnedAhead = (w: AdaptWorkout, today: string) => !!w.pinned && pending(w) && w.date >= today;

/**
 * Re-plan one week with as little change as possible. Each unpinned, not-yet-
 * done session keeps its day unless that day now conflicts; then it moves to
 * the next workable day — later first, so moving one session pushes the next
 * one back rather than pulling it forward. Done, pinned and logged sessions
 * (including ones before the plan or off-plan) stay put and shape the spacing.
 *
 * Hard conflicts: two runs or two lifts on one day, two hard runs on
 * neighbouring days, Legs the day before a long / hard run, a hard run on a
 * low-Recovery today, anything on a forced rest day. Soft: a run next to
 * another run, Legs right after a long run or within 2 days of Legs.
 */
export function reflowWeek(
  live: AdaptWorkout[],
  week: string,
  opts: {
    today: string;
    raceDate: string;
    settings: PlanSettings;
    recovery?: number | null;
    lowerPain?: number | null;
    logged?: Booked[];
  },
): PlanOp[] {
  const { today } = opts;
  const end = [addDays(week, 6), addDays(opts.raceDate, -1)].sort()[0]!;
  const from = week > today ? week : today;
  if (from > end) return [];
  const items = live
    .filter((w) => pending(w) && !pinnedAhead(w, today) && w.kind !== "race" && w.date >= week && w.date <= addDays(week, 6))
    .sort((a, b) => priority(a) - priority(b) || a.date.localeCompare(b.date));
  if (!items.length) return [];
  const isThisWeek = week === mondayOf(today);
  const lowRecovery = isThisWeek && opts.recovery != null && opts.recovery < 45;
  const restToday = isThisWeek && ((opts.recovery != null && opts.recovery < 35) || (opts.lowerPain ?? 0) >= 6);
  const days = dayRange(from, end);

  // Fixed context: done + pinned plan sessions, and everything logged nearby.
  const near = (d: string) => d >= addDays(week, -3) && d <= addDays(week, 7);
  const fixed: Booked[] = [
    ...live.filter((w) => (w.state === "done" || pinnedAhead(w, today)) && near(w.date)).map(asBooked),
    ...(opts.logged ?? []).filter((l) => near(l.date)),
  ];
  // Where every unpinned session sits right now (updated as they move).
  const at = new Map(items.map((w) => [w.id, w.date]));

  const others = (self: AdaptWorkout): Booked[] => [
    ...fixed,
    ...items.filter((w) => w !== self).map((w) => ({ ...asBooked(w), date: at.get(w.id)! })),
  ];
  const score = (w: AdaptWorkout, d: string): number => {
    const ctx = others(w);
    const on = (day: string, pred: (b: Booked) => boolean) => ctx.some((b) => b.date === day && pred(b));
    const isRunB = (b: Booked) => b.sport === "run";
    const isHardB = (b: Booked) => b.sport === "run" && isHardKind(b.kind);
    let hard = 0;
    let soft = 0;
    if (restToday && d === today) hard++;
    if (w.sport === "run") {
      if (on(d, isRunB)) hard++;
      const hardRun = isHardKind(w.kind);
      if (hardRun && lowRecovery && d === today) hard++;
      if (hardRun && (on(addDays(d, -1), isHardB) || on(addDays(d, 1), isHardB))) hard++;
      if (hardRun && on(addDays(d, -1), (b) => b.sport === "lift" && b.kind === "legs")) hard++;
      if (on(addDays(d, -1), isRunB)) soft++;
      if (on(addDays(d, 1), isRunB)) soft++;
    } else if (w.sport === "lift") {
      if (on(d, (b) => b.sport === "lift")) hard++;
      if (w.kind === "legs") {
        if (on(addDays(d, 1), isHardB)) hard++;
        if (on(addDays(d, -1), (b) => b.sport === "run" && b.kind.startsWith("long"))) soft++;
        if ([-2, -1, 1, 2].some((n) => on(addDays(d, n), (b) => b.sport === "lift" && b.kind === "legs"))) soft++;
      }
    } else if (on(d, (b) => b.sport === "ride")) hard++;
    return hard * 100 + soft * 10;
  };

  for (const w of items) {
    const cur = at.get(w.id)!;
    // Keep the day if it works; otherwise later days first, then earlier ones.
    const candidates = [
      ...(cur >= from && cur <= end ? [cur] : []),
      ...days.filter((d) => d > cur),
      ...days.filter((d) => d < cur).reverse(),
    ];
    let best = candidates[0] ?? end;
    let bestScore = Infinity;
    candidates.forEach((d, i) => {
      // Moving costs a little; moving earlier a little more — ties keep the day or push later.
      const sc = score(w, d) + (d === cur ? 0 : 1) + (d < cur ? 2 : 0) + i * 0.001;
      if (sc < bestScore) {
        bestScore = sc;
        best = d;
      }
    });
    at.set(w.id, best);
  }
  return items
    .filter((w) => at.get(w.id) !== w.date)
    .map((w): PlanOp => ({ op: "update", id: w.id, changes: { date: at.get(w.id)! } }));
}

const QUALITY_KINDS_ADAPT = new Set(["tempo", "intervals", "test"]);
const isHardKind = (kind: string) => kind.startsWith("long") || QUALITY_KINDS_ADAPT.has(kind);
/** Hard runs place first, then runs, legs, other lifts, rides. */
const priority = (w: PlanWorkout) =>
  w.sport === "run" ? (isHardKind(w.kind) ? 0 : 1) : w.sport === "lift" ? (w.kind === "legs" ? 2 : 3) : 4;
const asBooked = (w: PlanWorkout): Booked => ({ date: w.date, sport: w.sport, kind: w.kind });
