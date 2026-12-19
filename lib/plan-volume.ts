/**
 * Plan volume — pure. Turns projectWeeks() (weekly miles replayed against the
 * run log) into changes to the sessions still to do.
 *
 * volumeChanges(): automatic, after every log. This week's remaining runs make
 * room for extra miles or pick up a little of what's short; later weeks follow
 * the replayed build; missed speed work is picked up where it was left.
 *
 * adjustOps(): Parker changed the weekly targets — add, drop or re-label
 * sessions from this week on, without touching what's done or where the build
 * is up to.
 *
 * Sessions changed by an accepted suggestion (`locked`) are left as they are.
 */
import { addDays, daysBetween } from "@/lib/utils";
import {
  dayRange,
  fmtMi,
  halfMiKm,
  KM_PER_MI,
  liftCount,
  liftDraft,
  liftKinds,
  mondayOf,
  planCounts,
  planShape,
  projectWeeks,
  rideCount,
  rideDraft,
  runDraft,
  runRoles,
  scheduleWeek,
  shakeoutCount,
  shakeoutDraft,
  targets as zoneTargets,
  type Booked,
  type Deviation,
  type Draft,
  type LiftKind,
  type RunLog,
  type RunRole,
  type WeekTarget,
} from "@/lib/plan-engine";
import type { PaceZone } from "@/lib/performance";
import type { AdaptWorkout, Proposal } from "@/lib/plan-adapt";
import type { PlanBaseline, PlanOp, PlanPhase, PlanSettings, PlanSport } from "@/types";

type Changes = Extract<PlanOp, { op: "update" }>["changes"];

export type VolumeInput = {
  today: string;
  workouts: AdaptWorkout[];
  settings: PlanSettings;
  baseline: PlanBaseline;
  planStart: string;
  raceDate: string;
  /** Every run from 3+ weeks before the plan on. */
  log: RunLog[];
  /** Weeks before this Monday are over and fully synced. */
  settledBefore: string;
  locked: Set<string>;
  lowerPain: number | null;
  paceZones: PaceZone[] | null;
  hrFloors: number[] | null;
};

const MI = KM_PER_MI;
const pending = (w: AdaptWorkout) => w.state === "upcoming" || w.state === "today";
const SPEED = new Set(["tempo", "intervals", "test"]);
const mi = (km: number) => `${Math.round((km / MI) * 10) / 10}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

/** What a planned run is for in its week; null for the race and other sports. */
export function runRole(w: Pick<AdaptWorkout, "sport" | "kind" | "title">): RunRole | null {
  if (w.sport !== "run" || w.kind === "race") return null;
  if (w.kind.startsWith("long")) return "long";
  return SPEED.has(w.kind) || w.title.startsWith("Easy + strides") ? "quality" : "easy";
}

/** Speed sessions that didn't happen (or were run easy), so the progression waits for them. */
function qualityMissed(workouts: AdaptWorkout[], settledBefore: string): number {
  return workouts.filter(
    (w) =>
      (w.kind === "tempo" || w.kind === "intervals") &&
      w.phase === "build" &&
      w.date < settledBefore &&
      (w.state === "missed" || w.state === "skipped" || (w.state === "done" && w.actual_hard === false)),
  ).length;
}

export function project(i: Omit<VolumeInput, "locked" | "lowerPain" | "paceZones" | "hrFloors">) {
  return projectWeeks({
    planMonday: mondayOf(i.planStart),
    raceDate: i.raceDate,
    runs: planCounts(i.settings).runs,
    baseline: i.baseline,
    log: i.log,
    today: i.today,
    settledBefore: i.settledBefore,
    qualityMissed: qualityMissed(i.workouts, i.settledBefore),
  });
}

/**
 * This week's remaining runs, given what's been run so far: extra miles come
 * off the easy runs first (then the long run, only when the week would end up
 * 25%+ over), missing ones add at most half a mile to each easy run, never to the
 * long run, and not while something hurts.
 */
function thisWeek(i: VolumeInput, wt: WeekTarget) {
  const rows = i.workouts.filter((w) => mondayOf(w.date) === wt.week && runRole(w));
  const logged = i.log.filter((r) => r.date >= wt.week && r.date <= addDays(wt.week, 6));
  const ran = logged.reduce((s, r) => s + r.km, 0);
  const planKm = (w: AdaptWorkout) => (runRole(w) === "long" ? wt.longKm : wt.easyKm);
  const done = rows.filter((w) => w.state === "done");
  // Runs from before the plan's first day took a slot in its first week.
  const before = Math.min(logged.filter((r) => r.date < i.planStart).length, Math.max(0, planCounts(i.settings).runs - rows.length));
  const expected =
    before * wt.easyKm +
    // Speed sessions are timed: whatever they came to is what was planned.
    done.reduce((s, w) => s + (SPEED.has(w.kind) ? Math.min(wt.easyKm, w.actual_km ?? wt.easyKm) : planKm(w)), 0);
  const left = rows.filter((w) => pending(w) && !i.locked.has(w.id));
  const easies = left.filter((w) => runRole(w) !== "long" && !SPEED.has(w.kind));
  const extra = ran - expected;
  let easyKm = wt.easyKm;
  let longKm = wt.longKm;
  if (easies.length && extra >= 0.75 * MI) {
    easyKm = Math.min(wt.easyKm, halfMiKm(wt.easyKm - extra / easies.length, 2));
  } else if (easies.length && extra <= -0.75 * MI && (i.lowerPain ?? 0) < 1) {
    easyKm = halfMiKm(wt.easyKm + Math.min(MI / 2, -extra / easies.length), 2);
  }
  const total = ran + left.reduce((s, w) => s + (runRole(w) === "long" ? longKm : easyKm), 0);
  if (extra >= 0.75 * MI && total > wt.totalKm * 1.25) {
    longKm = halfMiKm(Math.max(wt.longKm * 0.8, wt.longKm - (total - wt.totalKm * 1.25)), 2);
  }
  return { easyKm, longKm, extra };
}

const bare = (title: string) => title.replace(/ · ≈.*$/, "");

/** Fields that differ from the draft, or null. Targets and rough distances don't count. */
function diff(w: AdaptWorkout, d: Draft): Changes | null {
  const same = w.kind === d.kind && bare(w.title) === bare(d.title) && Math.abs((w.distance_km ?? 0) - (d.distance_km ?? 0)) < 0.05;
  return same ? null : { kind: d.kind, title: d.title, duration_min: d.duration_min, distance_km: d.distance_km, steps: d.steps, notes: d.notes };
}

export function volumeChanges(i: VolumeInput, appliedKeys: Set<string>): Proposal[] {
  const t = zoneTargets(i);
  const ctx = { pace: i.baseline.pace, t, zones: i.paceZones };
  const { targets, deviations } = project(i);
  const week = mondayOf(i.today < i.planStart ? i.planStart : i.today);
  const now: { w: AdaptWorkout; changes: Changes }[] = [];
  const later: typeof now = [];
  let extra = 0;

  for (const wt of targets) {
    if (wt.week < week) continue;
    const rows = i.workouts.filter((w) => mondayOf(w.date) === wt.week && pending(w) && !i.locked.has(w.id));
    const current = wt.week === week ? thisWeek(i, wt) : null;
    if (current) extra = current.extra;
    const longs = rows.filter((w) => runRole(w) === "long").length;
    for (const w of rows) {
      const role = runRole(w);
      // A long run moved in from another week keeps its own distance.
      if (!role || w.phase === "race" || (role === "long" && longs > 1 && w.pinned)) continue;
      const km = role === "long" ? (current?.longKm ?? wt.longKm) : (current?.easyKm ?? wt.easyKm);
      const changes = diff(w, runDraft(role, wt, ctx, km));
      if (changes) (current && Math.abs(extra) >= 0.75 * MI ? now : later).push({ w, changes });
    }
  }

  const out: Proposal[] = [];
  const ops = (xs: typeof now): PlanOp[] => xs.map(({ w, changes }) => ({ op: "update", id: w.id, changes }));
  if (now.length) {
    const over = extra > 0;
    out.push({
      key: `week-miles:${week}`,
      title: over ? "Made room for the extra miles this week" : "Added a little to this week's easy runs",
      reason: `You're ${mi(Math.abs(extra))} mi ${over ? "over" : "under"} so far. ${now
        .map(({ w, changes }) => `${bare(w.title).split(" · ")[0]}: ${resized(w, changes)}`)
        .join(", ")}.${over ? "" : " The rest isn't made up."}`,
      ops: ops(now),
      overwrite: true,
    });
  }
  if (later.length) {
    const text = describe(i, later, deviations);
    // Last week's change, when it no longer holds (a run synced late).
    const undone = [...appliedKeys].filter((k) => k.startsWith("volume:") && k.slice(7) >= addDays(week, -7)).sort().at(-1);
    const key = text ? `volume:${deviations.at(-1)?.week ?? week}` : (undone ?? `volume:${week}`);
    out.push({
      ...(text ?? { title: "Back on the original build", reason: "What you've logged matches the plan again, so the miles went back to where they were." }),
      key,
      ops: ops(later),
      overwrite: true,
      // Nothing went differently: rounding or a first run — not worth a line on the card.
      silent: !text && !undone,
    });
  }
  return out;
}

const resized = (w: AdaptWorkout, c: Changes) =>
  w.distance_km && c.distance_km ? `${mi(w.distance_km)} → ${fmtMi(c.distance_km)}` : bare(c.title ?? w.title);

/** Why the coming weeks changed, in numbers. Null when no week went differently. */
function describe(i: VolumeInput, changed: { w: AdaptWorkout; changes: Changes }[], deviations: Deviation[]) {
  const speed = changed.filter(({ w }) => SPEED.has(w.kind));
  const longs = changed.filter(({ w }) => runRole(w) === "long").sort((a, b) => a.w.date.localeCompare(b.w.date));
  const dev = deviations.at(-1);
  const next = speed.sort((a, b) => a.w.date.localeCompare(b.w.date))[0];
  const speedLine = next ? `Speed work picks up where you left off: next is ${bare(next.changes.title ?? next.w.title)}.` : "";
  if (!dev) return speedLine ? { title: "Held the speed work", reason: speedLine } : null;

  const label = dev.week === mondayOf(i.today) ? "this week" : `in the week of ${shortDay(dev.week)}`;
  const what =
    dev.kind === "behind"
      ? dev.actualKm < dev.plannedKm * 0.7
        ? `You ran ${mi(dev.actualKm)} of about ${mi(dev.plannedKm)} mi ${label}.`
        : `Your longest run ${label} was ${mi(dev.longestKm)} mi (planned ${mi(dev.plannedLongKm)}).`
      : dev.longestKm > dev.plannedLongKm + 0.9 * MI
        ? `You ran ${mi(dev.longestKm)} mi in one go ${label} (the long run was ${mi(dev.plannedLongKm)}).`
        : `You ran ${mi(dev.actualKm)} mi ${label}, ${mi(dev.actualKm - dev.plannedKm)} more than planned.`;
  const parts = [what];
  if (longs[0]) parts.push(`Next long run: ${resized(longs[0].w, longs[0].changes)}.`);
  // The longest run before the race, before and after.
  const all = i.workouts.filter((w) => runRole(w) === "long" && pending(w) && w.distance_km);
  const peak = (km: (w: AdaptWorkout) => number) => Math.max(0, ...all.map(km));
  const byId = new Map(changed.map((c) => [c.w.id, c.changes]));
  const was = peak((w) => w.distance_km!);
  const now = peak((w) => byId.get(w.id)?.distance_km ?? w.distance_km!);
  if (Math.abs(was - now) > 0.1) parts.push(`Longest run before the race: ${mi(was)} → ${fmtMi(now)}.`);
  if (speedLine) parts.push(speedLine);
  return { title: dev.kind === "behind" ? "Eased the coming weeks" : "Moved the build up", reason: parts.join(" ") };
}

// ---------------------------------------------------------------------------
// Weekly targets: what you're actually doing, and changing them
// ---------------------------------------------------------------------------

const SPORT_KEY = { run: "runs_per_week", lift: "lifts_per_week", ride: "rides_per_week" } as const;
const COUNT_KEY = { run: "runs", lift: "lifts", ride: "rides" } as const;
const plural = (n: number, sport: PlanSport) => `${n} ${sport}${n === 1 ? "" : "s"}`;

/** Two full weeks in a row on the same side of a target → suggest the number you're really doing. */
export function targetSuggestions(i: {
  settings: PlanSettings;
  /** First week these targets applied. */
  since: string;
  settledBefore: string;
  raceDate: string;
  planStart: string;
  logged: Booked[];
  lowerPain: number | null;
}): Proposal[] {
  const weeks = [addDays(i.settledBefore, -14), addDays(i.settledBefore, -7)];
  if (weeks[0]! < i.since) return [];
  const shape = planShape(mondayOf(i.planStart), i.raceDate);
  const at = shape.weeks.indexOf(i.settledBefore);
  // The taper is light on purpose.
  if (at < 0 || shape.phaseOf(at) === "taper") return [];
  const c = planCounts(i.settings);
  return (["run", "lift", "ride"] as const).flatMap((sport) => {
    const target = c[COUNT_KEY[sport]];
    const did = weeks.map((w) => i.logged.filter((l) => l.sport === sport && l.date >= w && l.date <= addDays(w, 6)).length);
    const lo = Math.min(...did);
    const hi = Math.max(...did);
    const n = Math.min(7, lo > target ? lo : hi < target ? hi : target);
    // A week off, or running less because something hurts, isn't a new normal.
    if (n === target || (n < target && (lo === 0 || (sport === "run" && (i.lowerPain ?? 0) >= 1)))) return [];
    return [
      {
        key: `target:${sport}:${n}:${i.settledBefore.slice(0, 7)}`,
        title: `Plan ${plural(n, sport)} a week instead of ${target}`,
        reason: `You did ${did[0]} and ${did[1]} in the last two weeks. The plan adjusts from where you are; nothing starts over.`,
        ops: [{ op: "targets" as const, [SPORT_KEY[sport]]: n }],
      },
    ];
  });
}

/** Take one `want` out of `xs` (or, failing that, whatever comes off first in `fallback` order). */
function takeOut<T>(xs: T[], want: T, fallback: T[]) {
  for (const x of [want, ...fallback]) {
    const at = xs.lastIndexOf(x);
    if (at >= 0) return void xs.splice(at, 1);
  }
}

/**
 * Fit the sessions from this week on to new weekly targets. Done, skipped and
 * locked sessions count and stay; only the difference is added or dropped, and
 * only the weeks that changed get their days pencilled in again (around
 * sessions Parker pinned).
 */
export function adjustOps(i: VolumeInput & { next: PlanSettings; logged: Booked[] }): PlanOp[] {
  const was = planCounts(i.settings);
  const c = planCounts(i.next);
  const changed = {
    run: was.runs !== c.runs,
    lift: was.lifts !== c.lifts || was.legs !== c.legs,
    ride: was.rides !== c.rides,
  };
  const redate = was.weekendLongMin !== c.weekendLongMin;
  if (!changed.run && !changed.lift && !changed.ride && !redate) return [];

  const t = zoneTargets(i);
  const ctx = { pace: i.baseline.pace, t, zones: i.paceZones };
  const planMonday = mondayOf(i.planStart);
  const shape = planShape(planMonday, i.raceDate);
  const first = i.today < i.planStart ? i.planStart : i.today;
  const thisMonday = mondayOf(first);
  const byWeek = new Map(project({ ...i, settings: i.next }).targets.map((wt) => [wt.week, wt]));
  const ops: PlanOp[] = [];
  const booked: Booked[] = [...i.logged];
  let nextUpper: "push" | "pull" = "push";

  for (const week of [...shape.weeks, shape.raceWeek]) {
    if (week < thisMonday) continue;
    const index = Math.round(daysBetween(week, planMonday) / 7);
    const race = week === shape.raceWeek;
    const phase: PlanPhase = race ? "race" : shape.phaseOf(index);
    const wt = byWeek.get(week);
    const from = week < first ? first : week;
    const to = [addDays(week, 6), addDays(i.raceDate, race ? -2 : -1)].sort()[0]!;
    const days = dayRange(from, to);
    const rows = i.workouts.filter((w) => mondayOf(w.date) === week && w.kind !== "race");
    const patch = new Map<string, Changes>();
    const removed = new Set<string>();
    const added: Draft[] = [];

    /** Match what's pending to the wanted slots: same slot first, then re-label, add or drop. */
    const fit = <K extends string>(sport: PlanSport, want: K[], slotOf: (w: AdaptWorkout) => K, draft: (k: K) => Draft) => {
      const open = rows
        .filter((w) => w.sport === sport && pending(w) && !i.locked.has(w.id))
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.date.localeCompare(b.date));
      const left = [...want];
      const spare = open.filter((w) => {
        const at = left.indexOf(slotOf(w));
        if (at < 0) return true;
        left.splice(at, 1);
        return false;
      });
      for (const slot of left) {
        const w = spare.shift();
        const d = draft(slot);
        if (w) patch.set(w.id, { kind: d.kind, title: d.title, duration_min: d.duration_min, distance_km: d.distance_km, steps: d.steps, notes: d.notes });
        else added.push(d);
      }
      for (const w of spare) removed.add(w.id);
    };
    /** Slots already used up this week: done, skipped or locked sessions, plus anything else logged. */
    const used = (sport: PlanSport) => {
      const mine = rows.filter((w) => (w.sport === sport || (sport === "run" && w.title.includes("(instead of run)"))) && (!pending(w) || i.locked.has(w.id)));
      const logs = i.logged.filter((l) => l.sport === sport && l.date >= week && l.date <= addDays(week, 6)).length;
      return { mine, loose: Math.max(0, logs - mine.filter((w) => w.state === "done").length) };
    };

    if (changed.run) {
      const { mine, loose } = used("run");
      if (race) {
        const n = Math.max(0, shakeoutCount(c.runs) - mine.length - loose);
        fit("run", Array.from({ length: n }, () => "easy"), () => "easy", () => shakeoutDraft(ctx));
      } else if (wt) {
        const want = runRoles(c.runs, wt.cutback);
        for (const w of mine) takeOut(want, runRole(w) ?? "easy", ["easy", "quality", "long"]);
        for (let k = 0; k < loose; k++) takeOut(want, "easy", ["quality", "long"]);
        fit("run", want.slice(0, days.length), (w) => runRole(w) ?? "easy", (role) => runDraft(role, wt, ctx));
      }
    }
    if (changed.lift) {
      const { mine, loose } = used("lift");
      const lifts = liftKinds(phase, liftCount(phase, c.lifts), c.legs, nextUpper);
      nextUpper = lifts.next;
      const want = lifts.kinds;
      for (const w of mine) takeOut(want, w.kind as LiftKind, ["push", "pull", "full", "legs"]);
      for (let k = 0; k < loose; k++) takeOut(want, "push", ["pull", "full", "legs"]);
      fit("lift", want.slice(0, days.length), (w) => w.kind as LiftKind, (k) => liftDraft(k, phase));
    }
    if (changed.ride) {
      const { mine, loose } = used("ride");
      const n = Math.max(0, Math.min(days.length, rideCount(phase, c.rides) - mine.filter((w) => !w.title.includes("(instead of run)")).length - loose));
      fit("ride", Array.from({ length: n }, () => "ride"), () => "ride", () => rideDraft(phase, t.easy));
    }

    // Days: only weeks where something was added, dropped or re-labelled.
    const live = rows.filter((w) => pending(w) && !removed.has(w.id));
    const pinned = live.filter((w) => w.pinned);
    booked.push(...[...rows.filter((w) => w.state === "done"), ...pinned].map((w) => ({ date: w.date, sport: w.sport, kind: patch.get(w.id)?.kind ?? w.kind })));
    const free = live.filter((w) => !w.pinned);
    const dates =
      days.length && (redate || patch.size || removed.size || added.length)
        ? scheduleWeek({
            items: [
              ...free.map((w, k) => ({ id: w.id, sport: w.sport, kind: patch.get(w.id)?.kind ?? w.kind, duration_min: patch.get(w.id)?.duration_min ?? w.duration_min, seq: k })),
              ...added.map((d, k) => ({ id: `new-${k}`, sport: d.sport, kind: d.kind, duration_min: d.duration_min, seq: 100 + k })),
            ],
            days,
            booked: booked.filter((b) => b.date >= addDays(week, -3) && b.date <= addDays(week, 6)),
            weekendLongMin: c.weekendLongMin,
          })
        : new Map<string, string>();
    for (const w of free) {
      const date = dates.get(w.id);
      if (date && date !== w.date) patch.set(w.id, { ...patch.get(w.id), date });
      booked.push({ date: date ?? w.date, sport: w.sport, kind: patch.get(w.id)?.kind ?? w.kind });
    }
    for (const [id, changes] of patch) ops.push({ op: "update", id, changes });
    for (const id of removed) ops.push({ op: "remove", id });
    added.forEach((d, k) => {
      const date = dates.get(`new-${k}`) ?? days[0];
      if (!date) return;
      ops.push({ op: "insert", workout: { ...d, date, week_index: index } });
      booked.push({ date, sport: d.sport, kind: d.kind });
    });
  }
  return ops;
}
