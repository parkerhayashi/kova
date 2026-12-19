import { cache } from "react";
import { createServiceClient } from "@/lib/supabase/server";
import { getGarminActivitiesBetween, getGarminStatus } from "@/lib/data/garmin";
import { listHevyWorkoutsBetween } from "@/lib/data/hevy";
import { getInjuries } from "@/lib/data/injuries";
import { getTimezone } from "@/lib/data/oura";
import { getPerformance } from "@/lib/data/performance";
import { ranHard, RUN_WALK_NAME } from "@/lib/performance";
import { deletePlannedRun, getRecentEasyPace, getUpcomingRace, savePlannedRun, type UpcomingRace } from "@/lib/data/running";
import { injuryName, isLowerBody } from "@/lib/injuries";
import { matchSessions, proposeChanges, reconcile, reflowWeek, type AdaptWorkout, type LoggedSession, type Proposal, type WorkoutState } from "@/lib/plan-adapt";
import {
  baselineOf,
  classifyLift,
  fuelRunType,
  generatePlan,
  mondayOf,
  planCounts,
  planPace,
  reanchor,
  retarget,
  targets,
  type Booked,
  type EngineInput,
  type RunLog,
} from "@/lib/plan-engine";
import { adjustOps, project, type VolumeInput } from "@/lib/plan-volume";
import { qualifiesForFueling, raceTitle } from "@/lib/run-fuel";
import { addDays, daysBetween, formatIsoDateLabel, normalizeIsoDate, todayInTimezone } from "@/lib/utils";
import type { ActualRun, PlanBaseline, PlanOp, PlanSettings, PlanSuggestion, PlanWorkout, TrainingPlan } from "@/types";

const day = (v: string) => normalizeIsoDate(v) ?? v;
/** Average race pace guess (min/mi) when there are no predictions yet. */
const FALLBACK_RACE_MIN_PER_MILE = 13;

export type PlanWorkoutView = AdaptWorkout & {
  /** Time-based easy / long runs: roughly how far that is at your current easy pace. */
  est_km: number | null;
  /** Distance-based easy / long runs: roughly how long that takes at your current easy pace. */
  est_min: number | null;
  /** What was actually done, when matched. */
  actual: { title: string; minutes: number; source: "run" | "ride" | "lift" } | null;
};

export type ActivePlan = {
  plan: TrainingPlan;
  workouts: PlanWorkoutView[];
  /** Logged runs / lifts / rides (from a week before the plan) — spacing context. */
  logged: Booked[];
  /** Every run from 4 weeks before the plan on: what the weekly miles adapt to. */
  runLog: RunLog[];
  suggestions: PlanSuggestion[];
  /** Changes Kova made on its own in the last week, newest first. */
  adjustments: PlanSuggestion[];
  review: { week_start: string; summary: string } | null;
  race: UpcomingRace | null;
  current: { phase: string; week: number; weeks: number };
};

// ---------------------------------------------------------------------------
// Reading + matching
// ---------------------------------------------------------------------------

async function loadPlan(): Promise<{ plan: TrainingPlan; workouts: PlanWorkout[] } | null> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("training_plans")
    .select("*")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  // Plans are additive — Training still renders without the tables.
  if (error || !data) return null;
  const plan = { ...(data as TrainingPlan), start_date: day((data as TrainingPlan).start_date), end_date: day((data as TrainingPlan).end_date) };
  const { data: rows } = await db.from("plan_workouts").select("*").eq("plan_id", plan.id).order("date");
  return { plan, workouts: ((rows as PlanWorkout[]) ?? []).map((w) => ({ ...w, date: day(w.date) })) };
}

type Matched = {
  workouts: PlanWorkoutView[];
  /** Everything logged from 4 weeks before the plan on — re-planning spaces around it. */
  logged: Booked[];
  runLog: RunLog[];
};

/**
 * Plans are weekly targets, so matching is by week (lib/plan-adapt.ts
 * matchSessions). Unfinished sessions only count as missed once their week is
 * over.
 */
async function matchWorkouts(workouts: PlanWorkout[], today: string, planStart: string): Promise<Matched> {
  if (workouts.length === 0) return { workouts: [], logged: [], runLog: [] };
  // Only what was logged once the plan started checks sessions off, but the
  // weeks before still shape spacing and how far the next runs should go.
  const start = addDays(planStart, -28);
  const end = today;
  const db = createServiceClient();
  const [runRes, garmin, lifts] = await Promise.all([
    db.from("actual_runs").select("id, date, actual_duration_min, actual_distance_km, run_type, metrics").gte("date", start).lte("date", end),
    getGarminActivitiesBetween(start, end),
    listHevyWorkoutsBetween(start, end),
  ]);
  const pace = planPace(workouts);
  const pool: LoggedSession[] = [
    ...((runRes.data as Pick<ActualRun, "id" | "date" | "actual_duration_min" | "actual_distance_km" | "run_type" | "metrics">[]) ?? []).map((r) => ({
      id: r.id,
      date: day(r.date),
      minutes: r.actual_duration_min,
      title: r.actual_distance_km ? `Run · ${(r.actual_distance_km / 1.609344).toFixed(1)} mi` : `Run · ${Math.round(r.actual_duration_min)} min`,
      sport: "run" as const,
      kind: null,
      km: r.actual_distance_km ?? r.actual_duration_min / pace,
      hard: ranHard(r.run_type, r.metrics),
    })),
    ...garmin
      .filter((a) => a.sport === "cycling")
      .map((a) => ({ id: a.id, date: a.date, minutes: a.duration_min, title: `Ride · ${Math.round(a.duration_min)} min`, sport: "ride" as const, kind: null, km: null, hard: null })),
    ...lifts
      .filter((w) => w.date)
      .map((w) => ({ id: w.id, date: w.date!, minutes: (w.duration ?? 0) / 60, title: w.title ?? "Lift", sport: "lift" as const, kind: classifyLift(w.title), km: null, hard: null })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  const matched = matchSessions(workouts, pool.filter((d) => d.date >= planStart), today);
  const thisWeek = mondayOf(today);
  const views = workouts.map((w): PlanWorkoutView => {
    const hit = matched.get(w.id) ?? null;
    const past = w.kind === "race" ? w.date < today : mondayOf(w.date) < thisWeek;
    const state: WorkoutState =
      w.status === "skipped" ? "skipped" : hit ? "done" : past ? "missed" : w.date === today ? "today" : "upcoming";
    return {
      ...w,
      state,
      actual_min: hit?.minutes ?? null,
      actual_date: hit?.date ?? null,
      actual_kind: hit?.kind ?? null,
      actual_km: hit?.km ?? null,
      actual_hard: hit?.hard ?? null,
      actual: hit ? { title: hit.title, minutes: Math.round(hit.minutes), source: hit.sport } : null,
      est_km: null,
      est_min: null,
    };
  });
  const logged: Booked[] = pool.map((d) => ({
    date: d.date,
    sport: d.sport,
    kind: d.sport === "run" ? (d.minutes >= 60 ? "long" : "easy") : d.sport === "lift" ? (d.kind ?? "full") : "endurance",
  }));
  const runLog = pool.flatMap((d) => (d.sport === "run" && d.km ? [{ date: d.date, km: d.km, hard: d.hard }] : []));
  return { workouts: views, logged, runLog };
}

/** Runs whose minutes get a distance estimate (quality runs are paced differently). */
const ESTIMATED_KINDS = new Set(["easy", "long"]);

/**
 * Easy pace (min/km) for distance estimates: the median of the last 4 weeks'
 * continuous watch runs, else the 90-day easy pace (which includes run/walks).
 */
const getEstimatePace = cache(async function getEstimatePace(): Promise<number> {
  const today = todayInTimezone(await getTimezone());
  const db = createServiceClient();
  const { data } = await db
    .from("actual_runs")
    .select("actual_duration_min, actual_distance_km, metrics")
    .gte("date", addDays(today, -28))
    .not("actual_distance_km", "is", null);
  const paces = ((data as Pick<ActualRun, "actual_duration_min" | "actual_distance_km" | "metrics">[]) ?? [])
    // Named watch runs only: manual entries have no name, so a run/walk can't be told apart.
    .filter((r) => (r.actual_distance_km ?? 0) > 0.8 && !!r.metrics?.activity_name && !RUN_WALK_NAME.test(r.metrics.activity_name))
    .map((r) => r.actual_duration_min / r.actual_distance_km!)
    .sort((a, b) => a - b);
  if (paces.length) return paces[Math.floor(paces.length / 2)]!;
  return (await getRecentEasyPace()).pace_min_per_km;
});

async function buildActivePlan(): Promise<ActivePlan | null> {
  const loaded = await loadPlan();
  if (!loaded) return null;
  const today = todayInTimezone(await getTimezone());
  const db = createServiceClient();
  const [matched, sugg, review, race] = await Promise.all([
    matchWorkouts(loaded.workouts, today, loaded.plan.start_date),
    db.from("plan_suggestions").select("*").eq("plan_id", loaded.plan.id).in("status", ["pending", "accepted"]).order("created_at"),
    db.from("plan_reviews").select("week_start, summary").eq("plan_id", loaded.plan.id).order("week_start", { ascending: false }).limit(1).maybeSingle(),
    getUpcomingRace(today),
  ]);
  const [pace, perf] = await Promise.all([getEstimatePace(), getPerformance(90)]);
  // Upcoming sessions show targets from today's zones (stored ones go stale as fitness changes).
  const t = targets({ paceZones: perf.paceZones, hrFloors: perf.hrZones?.floors ?? null });
  const workouts = matched.workouts.map((w) => ({
    ...w,
    steps: w.state === "upcoming" || w.state === "today" ? retarget(w.steps, t) : w.steps,
    est_km:
      w.sport === "run" && ESTIMATED_KINDS.has(w.kind) && w.duration_min && !w.distance_km && pace > 0
        ? Math.round((w.duration_min / pace) * 10) / 10
        : null,
    est_min: w.sport === "run" && ESTIMATED_KINDS.has(w.kind) && w.distance_km && pace > 0 ? Math.round(w.distance_km * pace) : null,
  }));
  const { logged, runLog } = matched;
  const rows = (sugg.data as PlanSuggestion[]) ?? [];
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const current = workouts.find((w) => w.date >= today) ?? workouts.at(-1);
  return {
    plan: loaded.plan,
    workouts,
    logged,
    runLog,
    suggestions: rows.filter((r) => r.status === "pending" && r.source !== "auto"),
    adjustments: rows.filter((r) => r.source === "auto" && r.created_at >= weekAgo).reverse(),
    review: (review.data as { week_start: string; summary: string } | null) ?? null,
    race,
    current: {
      phase: current?.phase ?? "base",
      week: (current?.week_index ?? 0) + 1,
      weeks: (workouts.at(-1)?.week_index ?? 0) + 1,
    },
  };
}

/** The active plan with matched states, pending suggestions and the latest AI review. */
export const getActivePlan = cache(buildActivePlan);

/**
 * Weeks before this Monday are over *and* synced, so they can be judged. On a
 * Monday morning the weekend's run may not have arrived from Garmin yet; give
 * it until the next sync (or Tuesday night) before calling a week short.
 */
async function settledBefore(today: string): Promise<string> {
  const week = mondayOf(today);
  if (today >= addDays(week, 2)) return week;
  const [{ last_synced_at }, timeZone] = await Promise.all([getGarminStatus(), getTimezone()]);
  const synced = last_synced_at ? new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(last_synced_at)) : null;
  return synced && synced >= week ? week : addDays(week, -7);
}

/** Everything the weekly miles are worked out from. */
async function volumeInput(active: ActivePlan, today: string): Promise<VolumeInput | null> {
  const baseline = active.plan.settings.baseline ?? baselineOf(active.workouts, active.plan.start_date, active.race?.distance_km ?? 0);
  if (!baseline || !active.race) return null;
  const db = createServiceClient();
  const [perf, injuries, settled, accepted] = await Promise.all([
    getPerformance(90),
    getInjuries(false),
    settledBefore(today),
    db.from("plan_suggestions").select("ops").eq("plan_id", active.plan.id).eq("status", "accepted").in("source", ["rules", "ai"]),
  ]);
  // Sessions an accepted suggestion changed (cross-training, an easier run) stay that way.
  const locked = new Set(
    ((accepted.data as { ops: PlanOp[] }[]) ?? []).flatMap((s) => s.ops.flatMap((o) => (o.op === "update" || o.op === "skip" ? [o.id] : []))),
  );
  return {
    today,
    workouts: active.workouts,
    settings: active.plan.settings,
    baseline,
    planStart: active.plan.start_date,
    raceDate: active.race.date,
    log: active.runLog,
    settledBefore: settled,
    locked,
    lowerPain: Math.max(0, ...injuries.filter((v) => isLowerBody(v.injury.body_part)).map((v) => v.severity)) || null,
    paceZones: perf.paceZones,
    hrFloors: perf.hrZones?.floors ?? null,
  };
}

async function saveSettings(planId: string, settings: PlanSettings): Promise<void> {
  const { error } = await createServiceClient()
    .from("training_plans")
    .update({ settings, updated_at: new Date().toISOString() })
    .eq("id", planId);
  if (error) throw new Error(error.message);
}

/** Put a change Kova made itself on the plan card. */
async function logAdjustment(planId: string, p: Pick<Proposal, "key" | "title" | "reason" | "ops">, overwrite: boolean): Promise<void> {
  const now = new Date().toISOString();
  await createServiceClient()
    .from("plan_suggestions")
    .upsert(
      { plan_id: planId, source: "auto", status: "accepted", resolved_at: now, created_at: now, key: p.key, title: p.title, reason: p.reason, ops: p.ops },
      { onConflict: "plan_id,key", ignoreDuplicates: !overwrite },
    );
}

/**
 * Adapt the plan to what was actually done and apply it — no confirmation.
 * Each change that matters is logged as an "auto" adjustment the plan card
 * shows. Call before getActivePlan() in a request so the page renders the
 * adjusted plan.
 */
export async function reconcilePlan(opts: { dryRun?: boolean; quiet?: boolean } = {}): Promise<number | Proposal[]> {
  const db = createServiceClient();
  const perf = await getPerformance(90);
  const today = todayInTimezone(await getTimezone());
  let applied = 0;
  for (let pass = 0; pass < 6; pass++) {
    const built = await buildActivePlan();
    if (!built || !built.race) return applied;
    const volume = await volumeInput(built, today);
    // Plans from before baselines were stored: keep the one just worked out, before any miles change.
    if (volume && !built.plan.settings.baseline && !opts.dryRun) {
      await saveSettings(built.plan.id, { ...built.plan.settings, baseline: volume.baseline });
    }
    const { data: keys } = await db.from("plan_suggestions").select("key").eq("plan_id", built.plan.id).eq("source", "auto");
    const proposals = reconcile({
      today,
      workouts: built.workouts,
      settings: built.plan.settings,
      raceDate: built.race.date,
      planStart: built.plan.start_date,
      volume,
      recovery: perf.recovery.score,
      lowerPain: volume?.lowerPain ?? null,
      logged: built.logged,
      appliedKeys: new Set(((keys as { key: string }[]) ?? []).map((k) => k.key)),
    });
    if (opts.dryRun) return proposals;
    if (proposals.length === 0) return applied;
    for (const p of proposals) {
      await applyOps(built.plan.id, p.ops, { syncFuel: false });
      if (!p.silent && !opts.quiet) await logAdjustment(built.plan.id, p, !!p.overwrite);
      applied++;
    }
    await syncDesignations(built.plan.id);
  }
  return applied;
}

// ---------------------------------------------------------------------------
// Creating a plan
// ---------------------------------------------------------------------------

export type CreatePlanInput = { settings: PlanSettings };

/** Weekly targets in range, without the legacy weekday fields. */
function cleanSettings(s: PlanSettings): PlanSettings {
  const c = planCounts(s);
  return {
    runs_per_week: c.runs,
    lifts_per_week: c.lifts,
    rides_per_week: c.rides,
    legs_per_week: c.legs,
    long_run_weekend_min: c.weekendLongMin,
    goal_time_min: s.goal_time_min,
  };
}

/**
 * Everything a new plan is built from — read-only, so it can be previewed.
 * Long runs start from the longest recent continuous run. Sessions already logged this week count toward week 1.
 */
async function planInputs(input: CreatePlanInput) {
  const settings = cleanSettings(input.settings);
  const today = todayInTimezone(await getTimezone());
  const race = await getUpcomingRace(today);
  if (!race || race.distance_km == null) throw new Error("Add your goal race on the Training calendar first");
  const start = addDays(today, 1);
  const weekStartDay = mondayOf(start);

  const db = createServiceClient();
  const [perf, recentRes, lifts, rides, easyPace] = await Promise.all([
    getPerformance(90),
    db.from("actual_runs").select("date, actual_duration_min, actual_distance_km, metrics").gte("date", addDays(today, -21)).lte("date", today),
    weekStartDay <= today ? listHevyWorkoutsBetween(weekStartDay, today) : Promise.resolve([]),
    weekStartDay <= today ? getGarminActivitiesBetween(weekStartDay, today, "cycling") : Promise.resolve([]),
    getEstimatePace(),
  ]);
  const recent = ((recentRes.data as Pick<ActualRun, "date" | "actual_duration_min" | "actual_distance_km" | "metrics">[]) ?? []).map((r) => ({
    ...r,
    date: day(r.date),
  }));
  const continuous = recent.filter((r) => !RUN_WALK_NAME.test(r.metrics?.activity_name ?? ""));
  const predicted = perf.predictions.predictions.find((p) => p.key === "race")?.minutes;
  const estimate = settings.goal_time_min ?? predicted ?? (race.distance_km / 1.609344) * FALLBACK_RACE_MIN_PER_MILE;

  const engine: EngineInput = {
    start,
    race: {
      date: race.date,
      km: race.distance_km,
      name: raceTitle({ race_name: race.name, event_type: race.event_type }, race.distance_km),
      estimate_min: estimate,
    },
    settings,
    paceZones: perf.paceZones,
    hrFloors: perf.hrZones?.floors ?? null,
    startLongKm: Math.max(0, ...continuous.map((r) => r.actual_distance_km ?? 0)) || null,
    easyPace,
    doneFirstWeek: {
      runs: recent.filter((r) => r.date >= weekStartDay).length,
      lifts: lifts.filter((w) => w.date && w.date >= weekStartDay).length,
      rides: rides.length,
    },
  };
  return { settings, race, today, engine };
}

/** What a new plan would look like — nothing is saved. */
export async function previewPlan(input: CreatePlanInput) {
  const { engine } = await planInputs(input);
  return { input: engine, preview: generatePlan(engine) };
}

/** Generate and save a new plan toward the next race (archiving any active plan). */
export async function createPlan(input: CreatePlanInput): Promise<TrainingPlan> {
  const { settings: s, race, today, engine } = await planInputs(input);
  const preview = generatePlan(engine);
  const db = createServiceClient();

  // Retire the old plan (its future fuel designations go with it).
  const old = await loadPlan();
  if (old) {
    for (const w of old.workouts) if (w.planned_run_id && w.date >= today) await deletePlannedRun(w.planned_run_id);
    await db.from("training_plans").update({ status: "archived", updated_at: new Date().toISOString() }).eq("id", old.plan.id);
  }

  const { data: plan, error } = await db
    .from("training_plans")
    .insert({ goal_race_id: race.id, start_date: addDays(today, 1), end_date: race.date, settings: { ...s, baseline: preview.baseline } })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  const rows = preview.workouts.map((w) => ({ ...w, plan_id: (plan as TrainingPlan).id }));
  for (let i = 0; i < rows.length; i += 200) {
    const { error: insertError } = await db.from("plan_workouts").insert(rows.slice(i, i + 200));
    if (insertError) throw new Error(insertError.message);
  }
  await syncDesignations((plan as TrainingPlan).id);
  return plan as TrainingPlan;
}

/**
 * Change the weekly targets without starting over: what's done stays done, the
 * build carries on from where it is, and only the sessions from this week on
 * are added, dropped or moved to fit.
 */
export async function adjustPlan(input: PlanSettings): Promise<void> {
  const active = await buildActivePlan();
  if (!active?.race) throw new Error("No active plan");
  const today = todayInTimezone(await getTimezone());
  const volume = await volumeInput(active, today);
  if (!volume) throw new Error("This plan is too old to adjust. Start a new one instead");
  const plan = active.plan;
  const week = mondayOf(today < plan.start_date ? plan.start_date : today);
  // The build as it stands at the start of this week, under the targets that applied until now.
  const projected = project(volume);
  const state = projected.startOf.get(week) ?? volume.baseline;
  // A different number of runs shares the same miles out again: the build carries on from last week's long run.
  const runsChanged = planCounts(plan.settings).runs !== planCounts(input).runs;
  const baseline: PlanBaseline = runsChanged ? reanchor(state, mondayOf(plan.start_date), projected.targets) : state;
  const next: PlanSettings = { ...cleanSettings(input), baseline };
  const ops = adjustOps({ ...volume, baseline, next, logged: active.logged });

  const before = planCounts(plan.settings);
  const after = planCounts(next);
  // Goal time only shows on race day.
  const raceRow = active.workouts.find((w) => w.kind === "race");
  if (raceRow && next.goal_time_min && next.goal_time_min !== plan.settings.goal_time_min) {
    ops.push({ op: "update", id: raceRow.id, changes: { duration_min: Math.round(next.goal_time_min) } });
  }
  // Sessions first: if this fails part-way, saving again picks up the rest.
  await applyOps(plan.id, ops);
  await saveSettings(plan.id, next);

  const changes = (
    [
      ["runs", before.runs, after.runs],
      ["lifts", before.lifts, after.lifts],
      ["rides", before.rides, after.rides],
      ["leg days", before.legs, after.legs],
    ] as const
  ).filter(([, a, b]) => a !== b);
  const db = createServiceClient();
  if (changes.length) {
    await logAdjustment(
      plan.id,
      {
        key: `adjust:${Date.now()}`,
        title: "Adjusted to your new targets",
        reason: `${changes.map(([label, a, b]) => `${label} a week ${a} → ${b}`).join(", ")}. The build carries on from where it was.`,
        ops: [],
      },
      true,
    );
    // Suggestions about the old targets no longer apply.
    await db.from("plan_suggestions").delete().eq("plan_id", plan.id).eq("status", "pending").like("key", "target:%");
  }
  // Fit the miles and days to the new targets (already explained by the line above).
  await reconcilePlan({ quiet: true });
}

// ---------------------------------------------------------------------------
// Run-fuel designations for long / quality runs
// ---------------------------------------------------------------------------

/**
 * Upcoming planned runs that qualify for fueling get a planned_runs
 * designation (so the day's carb target rises); everything else loses one.
 */
export async function syncDesignations(planId: string): Promise<void> {
  const db = createServiceClient();
  const today = todayInTimezone(await getTimezone());
  const { data } = await db.from("plan_workouts").select("*").eq("plan_id", planId).gte("date", today);
  const rows = ((data as PlanWorkout[]) ?? []).map((r) => ({ ...r, date: day(r.date) }));
  // Skip designations that already match (reconcile calls this often).
  const ids = rows.map((w) => w.planned_run_id).filter((id): id is string => !!id);
  const { data: existing } = ids.length
    ? await db.from("planned_runs").select("id, date, run_type, planned_duration_min").in("id", ids)
    : { data: [] };
  const current = new Map(
    ((existing as { id: string; date: string; run_type: string; planned_duration_min: number | null }[]) ?? []).map((p) => [p.id, p]),
  );
  for (const w of rows) {
    const type = fuelRunType(w.kind);
    if (w.sport === "run" && w.status === "planned" && type !== "race" && qualifiesForFueling(type, w.duration_min)) {
      const have = w.planned_run_id ? current.get(w.planned_run_id) : undefined;
      if (have && day(have.date) === w.date && have.run_type === type && have.planned_duration_min === w.duration_min) continue;
      const { planned } = await savePlannedRun({
        id: w.planned_run_id ?? undefined,
        date: w.date,
        run_type: type,
        planned_duration_min: w.duration_min,
        planned_distance_km: w.distance_km,
      });
      if (planned.id !== w.planned_run_id) {
        await db.from("plan_workouts").update({ planned_run_id: planned.id }).eq("id", w.id);
      }
    } else if (w.planned_run_id) {
      await deletePlannedRun(w.planned_run_id);
      await db.from("plan_workouts").update({ planned_run_id: null }).eq("id", w.id);
    }
  }
}

// ---------------------------------------------------------------------------
// Edits + suggestions
// ---------------------------------------------------------------------------

async function planIdOf(workoutId: string): Promise<string> {
  const db = createServiceClient();
  const { data } = await db.from("plan_workouts").select("plan_id").eq("id", workoutId).maybeSingle();
  if (!data) throw new Error("Workout not found");
  return (data as { plan_id: string }).plan_id;
}

async function applyOps(planId: string, ops: PlanOp[], opts: { syncFuel?: boolean } = {}): Promise<void> {
  const db = createServiceClient();
  const now = new Date().toISOString();
  // Each update is its own session, so they can go together.
  const updates = ops.filter((o) => o.op === "update");
  for (let i = 0; i < updates.length; i += 10) {
    await Promise.all(
      updates.slice(i, i + 10).map(async (op) => {
        const changes = { ...op.changes, ...(op.changes.date ? { date: normalizeIsoDate(op.changes.date) } : {}) };
        const { error } = await db.from("plan_workouts").update({ ...changes, updated_at: now }).eq("id", op.id).eq("plan_id", planId);
        if (error) throw new Error(error.message);
      }),
    );
  }
  for (const op of ops) {
    if (op.op === "skip") {
      await db.from("plan_workouts").update({ status: "skipped", updated_at: now }).eq("id", op.id).eq("plan_id", planId);
    } else if (op.op === "remove") {
      const { data, error } = await db.from("plan_workouts").delete().eq("id", op.id).eq("plan_id", planId).select("planned_run_id").maybeSingle();
      if (error) throw new Error(error.message);
      const fuel = (data as { planned_run_id: string | null } | null)?.planned_run_id;
      if (fuel) await deletePlannedRun(fuel);
    } else if (op.op === "insert") {
      const { error } = await db.from("plan_workouts").insert({ ...op.workout, plan_id: planId });
      if (error) throw new Error(error.message);
    } else if (op.op === "shift") {
      const { data } = await db.from("plan_workouts").select("id, date, sport").eq("plan_id", planId).gte("date", op.from_date);
      for (const w of (data as { id: string; date: string; sport: string }[]) ?? []) {
        if (op.sport && w.sport !== op.sport) continue;
        await db.from("plan_workouts").update({ date: addDays(day(w.date), op.days), updated_at: now }).eq("id", w.id);
      }
    }
  }
  if (opts.syncFuel !== false) await syncDesignations(planId);
}

/**
 * Move a session to a day of Parker's choosing and pin it there; the rest of
 * its old and new weeks re-plan around it (spacing rules still apply).
 */
export async function moveWorkout(id: string, date: string): Promise<void> {
  const target = normalizeIsoDate(date);
  if (!target) throw new Error("Pick a date");
  const active = await buildActivePlan();
  if (!active) throw new Error("No active plan");
  const w = active.workouts.find((x) => x.id === id);
  if (!w) throw new Error("Workout not found");
  if (w.state === "done") throw new Error("That one's already done");
  if (w.kind === "race") throw new Error("Race day is fixed");
  const today = todayInTimezone(await getTimezone());
  if (target < today) throw new Error("Pick today or a later day");
  // Logs before the plan's first day don't count toward it, so a session there could never be checked off.
  if (target < active.plan.start_date) {
    throw new Error(`The plan starts ${formatIsoDateLabel(active.plan.start_date, { weekday: "short", month: "short", day: "numeric" })} — pick that day or later`);
  }
  if (active.race && target >= active.race.date) throw new Error("Pick a day before the race");

  const planMonday = mondayOf(active.plan.start_date);
  const week_index = Math.max(0, Math.round(daysBetween(mondayOf(target), planMonday) / 7));
  await applyOps(active.plan.id, [{ op: "update", id, changes: { date: target, pinned: true, week_index } }], { syncFuel: false });
  await reflowWeeks(active.plan, [mondayOf(w.date), mondayOf(target)], today);
}

/** Let Kova place a pinned session again (it re-plans that week). */
export async function unpinWorkout(id: string): Promise<void> {
  const planId = await planIdOf(id);
  const db = createServiceClient();
  const { data } = await db.from("plan_workouts").select("date").eq("id", id).maybeSingle();
  await applyOps(planId, [{ op: "update", id, changes: { pinned: false } }], { syncFuel: false });
  const active = await buildActivePlan();
  if (active && data) await reflowWeeks(active.plan, [mondayOf(day((data as { date: string }).date))], todayInTimezone(await getTimezone()));
}

async function reflowWeeks(plan: TrainingPlan, weeks: string[], today: string): Promise<void> {
  const active = await buildActivePlan();
  if (!active?.race) return;
  const perf = await getPerformance(90);
  const ops = [...new Set(weeks)]
    .filter((wk) => wk >= mondayOf(today))
    .flatMap((wk) =>
      reflowWeek(active.workouts, wk, {
        today,
        raceDate: active.race!.date,
        settings: plan.settings,
        recovery: perf.recovery.score,
        logged: active.logged,
      }),
    );
  await applyOps(plan.id, ops);
}

export async function setWorkoutSkipped(id: string, skipped: boolean): Promise<void> {
  const planId = await planIdOf(id);
  const db = createServiceClient();
  await db.from("plan_workouts").update({ status: skipped ? "skipped" : "planned", updated_at: new Date().toISOString() }).eq("id", id);
  await syncDesignations(planId);
}

export async function resolveSuggestion(id: string, accept: boolean): Promise<void> {
  const db = createServiceClient();
  const { data } = await db.from("plan_suggestions").select("*").eq("id", id).maybeSingle();
  const s = data as PlanSuggestion | null;
  if (!s || s.status !== "pending") throw new Error("Suggestion not found");
  if (accept) {
    await applyOps(s.plan_id, s.ops);
    const active = await buildActivePlan();
    for (const o of s.ops) {
      if (o.op !== "targets" || !active) continue;
      const { op: _op, ...counts } = o;
      void _op;
      await adjustPlan({ ...active.plan.settings, ...counts });
    }
  }
  await db
    .from("plan_suggestions")
    .update({ status: accept ? "accepted" : "dismissed", resolved_at: new Date().toISOString() })
    .eq("id", id);
}

/** Store suggestions that don't exist yet (a dismissed one never comes back). */
export async function saveSuggestions(
  planId: string,
  source: "rules" | "ai",
  proposals: { key: string; title: string; reason: string; ops: PlanOp[] }[],
): Promise<number> {
  if (proposals.length === 0) return 0;
  const db = createServiceClient();
  const { data, error } = await db
    .from("plan_suggestions")
    .upsert(
      proposals.map((p) => ({ plan_id: planId, source, ...p })),
      { onConflict: "plan_id,key", ignoreDuplicates: true },
    )
    .select("id");
  if (error) throw new Error(error.message);
  return (data as unknown[] | null)?.length ?? 0;
}

/** Run the adaptation rules against today's data and store new suggestions. */
export async function refreshRuleSuggestions(): Promise<number> {
  const active = await getActivePlan();
  if (!active) return 0;
  const [perf, injuries] = await Promise.all([getPerformance(90), getInjuries(false)]);
  const proposals = proposeChanges({
    today: perf.today,
    workouts: active.workouts,
    recovery: perf.recovery.score,
    ratio: perf.current?.ratio ?? null,
    injuries: injuries.map((v) => {
      const last2 = v.checkins.slice(-2).map((c) => c.severity);
      return {
        id: v.injury.id,
        name: injuryName(v.injury),
        severity: v.severity,
        lower: isLowerBody(v.injury.body_part),
        rising: last2.length === 2 && last2[1]! > last2[0]!,
      };
    }),
    easyTarget: targets({ paceZones: perf.paceZones, hrFloors: perf.hrZones?.floors ?? null }).easy,
    weekly: active.race
      ? {
          settings: active.plan.settings,
          since: active.plan.settings.baseline?.week ?? mondayOf(active.plan.start_date),
          settledBefore: await settledBefore(perf.today),
          raceDate: active.race.date,
          planStart: active.plan.start_date,
          logged: active.logged,
        }
      : undefined,
  });
  return saveSuggestions(active.plan.id, "rules", proposals);
}

/** Pending suggestions, read fresh (after rules may have just added some). */
export async function getPendingSuggestions(planId: string): Promise<PlanSuggestion[]> {
  const db = createServiceClient();
  const { data } = await db
    .from("plan_suggestions")
    .select("*")
    .eq("plan_id", planId)
    .eq("status", "pending")
    .order("created_at");
  return (data as PlanSuggestion[]) ?? [];
}

/** Next planned run on or after today (Running page, Home). */
export function nextPlannedRun(plan: ActivePlan | null): PlanWorkoutView | null {
  return plan?.workouts.find((w) => w.sport === "run" && (w.state === "today" || w.state === "upcoming")) ?? null;
}
