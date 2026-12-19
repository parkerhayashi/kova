/**
 * Weekly AI review of the training plan (server-only). Once per week (Monday)
 * Claude reads last week's compliance, Recovery, load, injuries and nutrition
 * plus next week's workouts, and returns a short review and at most three
 * concrete changes. Changes are validated against the real plan and stored
 * as suggestions — nothing changes until Parker accepts one.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import { getActivePlan, saveSuggestions, type PlanWorkoutView } from "@/lib/data/plan";
import { getInjuries } from "@/lib/data/injuries";
import { getInsights } from "@/lib/data/insights";
import { getNutritionByDay, getNutritionGoals } from "@/lib/data/nutrition";
import { getPerformance } from "@/lib/data/performance";
import { injuryName } from "@/lib/injuries";
import { easyRunFields, KM_PER_MI, mondayOf, planCounts, planPace, resizeRun, targets } from "@/lib/plan-engine";
import { raceTitle } from "@/lib/run-fuel";
import { addDays } from "@/lib/utils";
import type { PlanOp } from "@/types";

export const PLAN_REVIEW_MODEL = "claude-opus-5-5";

const ChangeSchema = z.object({
  workout_id: z.string(),
  action: z.enum(["shorten", "make_easy", "skip", "swap_to_ride"]),
  /** For shorten, distance runs (distance_mi set): new distance in miles. */
  distance_mi: z.number().nullable(),
  /** For shorten, timed sessions (tempo, intervals, lifts, rides): new duration in minutes. */
  duration_min: z.number().nullable(),
});

const ReviewSchema = z.object({
  summary: z.string(),
  suggestions: z
    .array(z.object({ title: z.string(), reason: z.string(), changes: z.array(ChangeSchema) }))
    .max(3),
});

const SYSTEM = `You are the running coach inside Kova, a personal training app. Parker is a runner training toward the goal race in the data ("race": name, distance, date), who also lifts (Push / Pull / Legs, legs about once a week) and sometimes rides. Use the race's real name and distance; never assume one. You review one week at a time.

How the plan works: it's weekly targets, not fixed days. Each week has a set of sessions; their dates are only pencilled in and Kova re-plans them automatically every time something is logged. Parker trains whenever there's time, often a run and a lift on the same day, and rarely takes full rest days. Anything done that week checks a session off. Kova also re-works the miles by itself from what was logged: a short week holds or eases the weeks after it, a longer one moves the build up, and extra miles come off the week's remaining easy runs. So never suggest moving sessions to dates, making up missed miles, or trimming only because last week was short. Change what a session is instead, for reasons Kova can't see in the miles: Recovery, pain, load, nutrition. The race distance is what Parker entered and is correct, even if the race's name suggests another.

Write "summary" as 2–4 plain sentences: what last week showed (sessions done vs planned, Recovery, load, injuries, nutrition) and the focus for this week. Be specific with numbers from the data. No hype.

Propose at most 3 suggestions, only when the data supports a change — an empty list is a good answer when the plan fits. Each suggestion changes sessions in this_week by id:
- shorten: for runs planned in miles (distance_mi set), set distance_mi (never below 2); for timed sessions, set duration_min (never below 15)
- make_easy: turn a quality run (tempo / intervals) into an easy run
- skip: drop a session from this week
- swap_to_ride: replace a run with an easy ride (for lower-body pain)
Respect the rules: never add or sharpen running while lower-body pain is rising; ramp ratio above 1.5 means reduce; Recovery averaging under 50 means fewer hard sessions; energy availability under 30 kcal/kg fat-free mass means eat more rather than train less, unless Recovery is also low. Kova is not medical advice — for red-flag pain, say to see a professional instead of adjusting.`;

export async function reviewContext() {
  const [active, perf, injuries] = await Promise.all([getActivePlan(), getPerformance(90), getInjuries(false)]);
  if (!active) return null;
  const today = perf.today;
  const week = mondayOf(today);
  const lastWeekStart = addDays(week, -7);
  const [nutrition, goals, insights] = await Promise.all([getNutritionByDay(14), getNutritionGoals(today), getInsights()]);
  const view = (w: PlanWorkoutView) => ({
    id: w.id,
    date: w.date,
    sport: w.sport,
    kind: w.kind,
    title: w.title,
    // Easy / long runs are planned in miles; duration is then an estimate.
    distance_mi: w.distance_km ? Math.round((w.distance_km / KM_PER_MI) * 10) / 10 : null,
    duration_min: w.duration_min,
    state: w.state,
    actual: w.actual,
  });
  const lastDates = Array.from({ length: 7 }, (_, i) => addDays(lastWeekStart, i));
  const kcal = lastDates.map((d) => nutrition.caloriesByDay.get(d)).filter((v): v is number => v != null);
  const protein = lastDates.map((d) => nutrition.proteinByDay.get(d)).filter((v): v is number => v != null);
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  return {
    active,
    week,
    context: {
      today,
      race: active.race
        ? {
            name: raceTitle({ race_name: active.race.name, event_type: active.race.event_type }, active.race.distance_km),
            distance_mi: active.race.distance_km != null ? Math.round((active.race.distance_km / 1.609344) * 10) / 10 : null,
            date: active.race.date,
            days_until: active.race.days_until,
          }
        : null,
      phase: active.current,
      last_week: active.workouts.filter((w) => w.date >= lastWeekStart && w.date < week).map(view),
      // This week's sessions still to do (dates are pencilled in and re-plan automatically).
      this_week: active.workouts
        .filter((w) => w.date >= week && w.date < addDays(week, 7) && w.kind !== "race" && (w.state === "today" || w.state === "upcoming"))
        .map(view),
      weekly_targets: planCounts(active.plan.settings),
      // What Kova already changed on its own from the logs.
      already_adjusted: active.adjustments.map((a) => ({ title: a.title, reason: a.reason })),
      recovery_last_7: perf.recoveryHistory.slice(-7),
      fitness: perf.current,
      injuries: injuries.map((v) => ({
        name: injuryName(v.injury),
        type: v.injury.injury_type,
        severity: v.severity,
        trend: v.checkins.slice(-4).map((c) => c.severity),
        red_flags: v.injury.symptoms,
      })),
      nutrition_last_week: {
        days_logged: kcal.length,
        avg_calories: avg(kcal),
        avg_protein_g: avg(protein),
        calorie_target: goals.calories,
        protein_target_g: goals.protein_g,
      },
      // Energy availability, fueling, deficit vs HRV / resting HR (90 days).
      nutrition_insights: insights.insights
        .filter((i) => i.status !== "needs_data")
        .map((i) => ({ title: i.title, status: i.status, finding: i.finding })),
    },
    easyTarget: targets({ paceZones: perf.paceZones, hrFloors: perf.hrZones?.floors ?? null }).easy,
  };
}

/** AI change → plan op, or null when it doesn't fit the real plan. */
export function toOp(
  change: z.infer<typeof ChangeSchema>,
  byId: Map<string, PlanWorkoutView>,
  easyTarget: string | null,
): PlanOp | null {
  const w = byId.get(change.workout_id);
  if (!w || !(w.state === "upcoming" || w.state === "today") || w.kind === "race") return null;
  const minutes = Math.round(w.duration_min ?? 30);
  switch (change.action) {
    case "shorten": {
      if (w.distance_km) {
        const km = change.distance_mi != null ? change.distance_mi * KM_PER_MI : null;
        return km != null && km >= 2 * KM_PER_MI && km < w.distance_km ? { op: "update", id: w.id, changes: resizeRun(w, { km }) } : null;
      }
      const d = change.duration_min != null ? Math.round(change.duration_min) : null;
      return d != null && d >= 15 && d < minutes ? { op: "update", id: w.id, changes: resizeRun(w, { minutes: d }) } : null;
    }
    case "make_easy": {
      // Same time on feet, as an easy run in miles.
      const pace = planPace([...byId.values()]);
      return w.sport === "run" && ["tempo", "intervals"].includes(w.kind)
        ? { op: "update", id: w.id, changes: { ...easyRunFields(minutes / pace, pace, easyTarget), notes: `Was: ${w.title}` } }
        : null;
    }
    case "skip":
      return { op: "skip", id: w.id };
    case "swap_to_ride":
      return w.sport === "run"
        ? {
            op: "update",
            id: w.id,
            changes: {
              sport: "ride",
              kind: "endurance",
              distance_km: null,
              title: `Easy ride (instead of run) · ${minutes} min`,
              steps: [{ label: "Easy ride", minutes, target: easyTarget }],
              notes: `Was: ${w.title}`,
            },
          }
        : null;
  }
}

/**
 * Run this week's review if it hasn't run yet. One Claude call per week; a
 * missing API key or a refusal just skips the week.
 */
export async function runWeeklyReviewIfDue(): Promise<"ran" | "skipped" | "not_due"> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return "skipped";
  const ctx = await reviewContext();
  if (!ctx) return "skipped";
  const db = createServiceClient();
  const { data: existing } = await db
    .from("plan_reviews")
    .select("id")
    .eq("plan_id", ctx.active.plan.id)
    .eq("week_start", ctx.week)
    .maybeSingle();
  if (existing) return "not_due";

  const client = new Anthropic();
  const response = await client.beta.messages.parse({
    model: PLAN_REVIEW_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(ReviewSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: `Week data (JSON):\n${JSON.stringify(ctx.context)}` }],
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) return "skipped";
  const review = response.parsed_output;

  const byId = new Map(ctx.active.workouts.map((w) => [w.id, w]));
  const proposals = review.suggestions.flatMap((s, i) => {
    const ops = s.changes.map((c) => toOp(c, byId, ctx.easyTarget)).filter((o): o is PlanOp => o != null);
    return ops.length ? [{ key: `ai:${ctx.week}:${i}`, title: s.title, reason: s.reason, ops }] : [];
  });

  await db.from("plan_reviews").upsert(
    { plan_id: ctx.active.plan.id, week_start: ctx.week, summary: review.summary.trim() },
    { onConflict: "plan_id,week_start" },
  );
  await saveSuggestions(ctx.active.plan.id, "ai", proposals);
  return "ran";
}
