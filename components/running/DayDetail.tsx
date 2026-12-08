"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Flag, Trash2 } from "lucide-react";
import {
  deleteActualRunAction,
  deleteMidRunIntakeAction,
  deletePlannedRunAction,
  setPlannedRunStatusAction,
} from "@/app/(dashboard)/running/actions";
import { RaceDayGuidance, RunFuelCard } from "@/components/nutrition/RunFuelCard";
import {
  ActualRunForm,
  DesignationForm,
  FormError,
  MidRunIntakeForm,
  RaceForm,
  useRunAction,
} from "@/components/running/RunForms";
import { RideDetail } from "@/components/cycling/RideDetail";
import { RunDetail } from "@/components/running/RunDetail";
import type { TrainingLift } from "@/components/training/TrainingApp";
import { PlannedWorkout } from "@/components/training/PlanCard";
import { dimmed, entryText, markStyle, SPORT_COLOR } from "@/components/training/sessions";
import { entryDone } from "@/lib/run-calendar";
import type { PlanWorkoutView } from "@/lib/data/plan";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { DailyTotals } from "@/lib/nutrition";
import type { ComputedNutritionGoals } from "@/lib/nutrition-goals";
import {
  formatDistance,
  formatRunDuration,
  qualifiesForFueling,
  raceTitle,
  runQuickStats,
  runTypeLabel,
} from "@/lib/run-fuel";
import { hevyVolumeLbs } from "@/lib/hevy";
import { strengthGarminLine } from "@/lib/training-format";
import { cn, daysBetween, formatIsoDateLabel } from "@/lib/utils";
import type {
  CalendarEntry,
  ActualRun,
  FuelProduct,
  GarminActivity,
  MidRunIntake,
  RunLap,
  RunStreamPoints,
  PlannedRun,
  RunFuelAdjustment,
  RunType,
  TrainingPlanRun,
} from "@/types";

function runSummary(r: {
  planned_distance_km: number | null;
  planned_duration_min: number | null;
}): string {
  const parts = [];
  if (r.planned_distance_km != null) parts.push(formatDistance(r.planned_distance_km));
  if (r.planned_duration_min != null) parts.push(formatRunDuration(r.planned_duration_min));
  return parts.join(" · ") || "—";
}

function IconButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="text-text-muted hover:text-text-primary flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-[rgba(255,255,255,0.06)] disabled:opacity-40"
    >
      <Trash2 className="size-4" />
    </button>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-border flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5">
      {children}
    </div>
  );
}

export function DayDetail({
  date,
  today,
  planned,
  actual,
  intakes,
  nextPlanRun,
  adjustment,
  goals,
  totals,
  paceMinPerKm,
  fuelProducts,
  runExtras,
  lifts = [],
  rides = [],
  rideStreams = {},
  planWorkouts = [],
  dayEntries = [],
  nextUp = null,
}: {
  date: string;
  today: string;
  planned: PlannedRun[];
  actual: ActualRun[];
  intakes: MidRunIntake[];
  nextPlanRun: TrainingPlanRun | null;
  adjustment: RunFuelAdjustment | null;
  goals: ComputedNutritionGoals;
  totals: DailyTotals;
  paceMinPerKm: number;
  fuelProducts: FuelProduct[];
  /** Laps and trace for this day's Garmin runs. */
  runExtras: Record<string, { laps: RunLap[]; stream: RunStreamPoints | null }>;
  lifts?: TrainingLift[];
  rides?: GarminActivity[];
  rideStreams?: Record<string, RunStreamPoints>;
  planWorkouts?: PlanWorkoutView[];
  /** Everything on the calendar for this day (done + to do), for the at-a-glance list. */
  dayEntries?: CalendarEntry[];
  /** The plan's next session after this day — shown when nothing's left today. */
  nextUp?: PlanWorkoutView | null;
}) {
  const { pending, error, run } = useRunAction();
  const [designating, setDesignating] = useState<
    | { run_type: Exclude<RunType, "race">; planned_distance_km: number | null; planned_duration_min: number | null }
    | null
  >(null);
  const [editingPlan, setEditingPlan] = useState<string | null>(null);
  const [addingRace, setAddingRace] = useState(false);
  const [editingRace, setEditingRace] = useState(false);
  const [editingActual, setEditingActual] = useState<string | null>(null);

  const isPast = date < today;
  const isFuture = date > today;
  const race = planned.find((p) => p.is_race) ?? null;
  const designations = planned.filter((p) => !p.is_race);
  const linkedActual = new Set(actual.map((a) => a.planned_run_id));
  const openPlans = planned.filter((p) => !linkedActual.has(p.id));

  const targets = {
    calories: goals.calories,
    protein_g: goals.protein_g,
    carbs_g: goals.carbs_g,
    fat_g: goals.fat_g,
  };
  const runDay = goals.meta.run_day;

  // Mid-run fuel attaches to the actual run once it exists, else the plan, else a ride.
  const fuelRunRef = actual[0]
    ? { actual_run_id: actual[0].id, planned_run_id: actual[0].planned_run_id }
    : planned.find((p) => p.status !== "skipped")
      ? { planned_run_id: planned.find((p) => p.status !== "skipped")!.id }
      : rides[0]
        ? { activity_id: rides[0].id }
        : null;

  const startDesignation = (from?: {
    run_type: RunType | null;
    planned_distance_km: number | null;
    planned_duration_min: number | null;
  }) =>
    setDesignating({
      run_type:
        from?.run_type && from.run_type !== "race" ? from.run_type : "easy",
      planned_distance_km: from?.planned_distance_km ?? null,
      planned_duration_min: from?.planned_duration_min ?? null,
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {date === today ? "Today" : formatIsoDateLabel(date, { weekday: "long", month: "short", day: "numeric" })}
        </h2>
        <span className="metric-label">
          {adjustment?.kind === "carb_load"
            ? "Carb-load day"
            : adjustment
              ? `Run fuel · ${adjustment.basis === "actual" ? "actual" : "estimated"}`
              : "Base targets"}
        </span>
      </div>

      {/* The day at a glance: done (filled) and still to do (outlined), by sport color */}
      <Card className="space-y-2">
        <span className="metric-label">Sessions</span>
        {dayEntries.length > 0 ? (
          <ul className="divide-border divide-y">
            {dayEntries.map((e) => (
              <li key={e.id} className="flex items-center gap-2.5 py-2 text-sm">
                {e.kind === "race" ? (
                  <Flag className="size-3.5 shrink-0" style={{ color: SPORT_COLOR.run }} />
                ) : (
                  <span className="size-2.5 shrink-0 rounded-full" style={markStyle(e)} />
                )}
                <span className={cn("min-w-0 flex-1 truncate", dimmed(e) && "text-text-muted line-through")}>
                  {entryText(e)}
                  {e.est_km && !entryDone(e) ? <span className="text-text-muted"> ≈ {formatDistance(e.est_km)}</span> : null}
                </span>
                <span className="text-text-muted shrink-0 text-xs">
                  {entryDone(e)
                    ? "Done"
                    : e.state === "missed"
                      ? "Missed"
                      : e.state === "skipped"
                        ? "Skipped"
                        : e.kind === "race"
                          ? "Race day"
                          : "To do"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-text-secondary text-sm">
            {date < today ? "Nothing logged." : date === today ? "Nothing pencilled in today — a rest day, or get ahead." : "Nothing pencilled in."}
          </p>
        )}
        {nextUp && !dayEntries.some((e) => !entryDone(e) && !dimmed(e)) && date >= today ? (
          <p className="text-text-muted text-xs">
            Next up: <span className="text-text-secondary">{nextUp.title}</span> · pencilled in{" "}
            {formatIsoDateLabel(nextUp.date, { weekday: "short", month: "short", day: "numeric" })}
          </p>
        ) : null}
      </Card>

      {/* The plan's workouts for this day, with steps */}
      {planWorkouts.length > 0 ? (
        <Card className="space-y-4">
          <span className="metric-label">Plan</span>
          {planWorkouts.map((w) => (
            <PlannedWorkout key={w.id} w={w} today={today} />
          ))}
        </Card>
      ) : null}

      {/* Nutrition for the day */}
      {runDay?.fuel || runDay?.adjustment_removed ? (
        <RunFuelCard
          date={date}
          runDay={runDay}
          targets={targets}
          totals={totals}
          intakes={intakes}
        />
      ) : (
        <Card className="space-y-1">
          <span className="metric-label">Nutrition</span>
          <p className="text-text-muted text-sm tabular-nums">
            Base targets: {goals.calories.toLocaleString("en-US")} kcal · P {goals.protein_g} g ·
            C {goals.carbs_g} g · F {goals.fat_g} g. Runs only change nutrition once you designate
            them below.
          </p>
        </Card>
      )}

      {/* Planned run — putting it on the calendar is the nutrition designation */}
      {!race ? (
        <Card className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="metric-label">Planned run</span>
            {!designating && !isPast ? (
              <div className="flex flex-wrap gap-1">
                {nextPlanRun && designations.length === 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      startDesignation({
                        run_type: nextPlanRun.run_type,
                        planned_distance_km: nextPlanRun.distance_km,
                        planned_duration_min: nextPlanRun.duration_min,
                      })
                    }
                  >
                    Add next run ({runTypeLabel(nextPlanRun.run_type)}
                    {nextPlanRun.distance_km != null
                      ? ` ${formatDistance(nextPlanRun.distance_km)}`
                      : ""}
                    )
                  </Button>
                ) : null}
                <Button type="button" variant="ghost" onClick={() => startDesignation()}>
                  Add run
                </Button>
              </div>
            ) : null}
          </div>
          {designations.length === 0 && !designating ? (
            <p className="text-text-muted text-sm">
              {isPast
                ? "No run was planned for this day."
                : "Put the run you intend to do on the calendar. Runs over 75 min (or tempo/intervals over 60) add carbs; shorter runs don't change targets."}
            </p>
          ) : null}
          {designations.map((plan) =>
            editingPlan === plan.id ? (
              <DesignationForm
                key={plan.id}
                date={date}
                paceMinPerKm={paceMinPerKm}
                initial={plan as PlannedRun & { run_type: Exclude<RunType, "race"> }}
                submitLabel="Update planned run"
                onDone={() => setEditingPlan(null)}
              />
            ) : (
              <Row key={plan.id}>
                <div>
                  <p className="text-sm font-semibold">
                    {runTypeLabel(plan.run_type)} · {runSummary(plan)}
                    {plan.duration_estimated ? " (est.)" : ""}
                  </p>
                  <p className="text-text-muted text-xs capitalize">
                    {plan.status}
                    {" · "}
                    {qualifiesForFueling(plan.run_type, plan.planned_duration_min)
                      ? "fueling run"
                      : "below threshold, no change"}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {plan.status !== "completed" ? (
                    <>
                      <Button type="button" variant="ghost" onClick={() => setEditingPlan(plan.id)}>
                        Edit
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={pending}
                        onClick={() =>
                          run(() =>
                            setPlannedRunStatusAction(
                              plan.id,
                              plan.status === "skipped" ? "planned" : "skipped",
                            ),
                          )
                        }
                      >
                        {plan.status === "skipped" ? "Unskip" : "Skip"}
                      </Button>
                    </>
                  ) : null}
                  <IconButton
                    label="Remove planned run"
                    disabled={pending}
                    onClick={() => run(() => deletePlannedRunAction(plan.id))}
                  />
                </div>
              </Row>
            ),
          )}
          {designating ? (
            <DesignationForm
              date={date}
              paceMinPerKm={paceMinPerKm}
              initial={{
                run_type: designating.run_type,
                planned_distance_km: designating.planned_distance_km,
                planned_duration_min: designating.planned_duration_min,
              }}
              onDone={() => setDesignating(null)}
            />
          ) : null}
        </Card>
      ) : null}

      {/* Mode 3 — race */}
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="metric-label flex items-center gap-1.5">
            <Flag className="size-3.5" /> Race
          </span>
          {!race && !addingRace && !isPast ? (
            <Button type="button" variant="ghost" onClick={() => setAddingRace(true)}>
              Add race
            </Button>
          ) : null}
        </div>
        {race && !editingRace ? (
          <>
            <Row>
              <div>
                <p className="text-sm font-semibold">
                  {raceTitle(race)} ·{" "}
                  {runSummary(race)}
                  {race.duration_estimated ? " (est.)" : ""}
                </p>
                <p className="text-text-muted text-xs capitalize">
                  {race.status}
                  {race.designated_at
                    ? ` · designated ${Math.max(0, daysBetween(race.date, race.designated_at.slice(0, 10)))} days out`
                    : ""}
                </p>
              </div>
              <div className="flex items-center gap-1">
                {race.status !== "completed" ? (
                  <Button type="button" variant="ghost" onClick={() => setEditingRace(true)}>
                    Edit
                  </Button>
                ) : null}
                <IconButton
                  label="Delete race"
                  disabled={pending}
                  onClick={() => run(() => deletePlannedRunAction(race.id))}
                />
              </div>
            </Row>
            {!isPast ? <RaceDayGuidance /> : null}
          </>
        ) : null}
        {race && editingRace && race.event_type ? (
          <RaceForm
            date={date}
            initial={{
              id: race.id,
              event_type: race.event_type,
              race_name: race.race_name,
              event_date: race.event_date ?? race.date,
              planned_distance_km: race.planned_distance_km,
              planned_duration_min: race.planned_duration_min,
              duration_estimated: race.duration_estimated,
            }}
            onDone={() => setEditingRace(false)}
          />
        ) : null}
        {!race && addingRace ? <RaceForm date={date} onDone={() => setAddingRace(false)} /> : null}
        {!race && !addingRace ? (
          <p className="text-text-muted text-sm">
            Races are entered here. Entering one sets up its carb load and race-day fueling.
          </p>
        ) : null}
      </Card>

      {/* Actual run */}
      {!isFuture ? (
        <Card className="space-y-3">
          <span className="metric-label flex items-center gap-1.5">
            <Check className="size-3.5" /> Actual run
          </span>
          {actual.map((a) =>
            editingActual === a.id ? (
              <ActualRunForm
                key={a.id}
                date={date}
                initial={a}
                plannedOptions={planned
                  .filter((p) => p.id === a.planned_run_id || !linkedActual.has(p.id))
                  .map((p) => ({
                    id: p.id,
                    label: `${p.is_race ? raceTitle(p) : runTypeLabel(p.run_type)} · ${runSummary(p)}`,
                  }))}
                onDone={() => setEditingActual(null)}
              />
            ) : (
              <div key={a.id} className="space-y-2">
                <Row>
                  <div>
                    <p className="text-sm font-semibold">
                      {formatRunDuration(a.actual_duration_min)}
                      {a.actual_distance_km != null ? ` · ${formatDistance(a.actual_distance_km)}` : ""}
                      {a.run_type ? ` · ${runTypeLabel(a.run_type)}` : ""}
                    </p>
                    {runQuickStats(a) ? (
                      <p className="text-text-secondary text-xs tabular-nums">{runQuickStats(a)}</p>
                    ) : null}
                    <p className="text-text-muted text-xs">
                      {a.source === "garmin" ? "Garmin" : a.source === "oura" ? "Apple Health" : "Manual"} ·{" "}
                      {a.planned_run_id ? "reconciled to plan" : "unplanned"}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {a.source === "manual" ? (
                      <Button type="button" variant="ghost" onClick={() => setEditingActual(a.id)}>
                        Edit
                      </Button>
                    ) : null}
                    <IconButton
                      label="Delete run"
                      disabled={pending}
                      onClick={() => run(() => deleteActualRunAction(a.id))}
                    />
                  </div>
                </Row>
                <RunDetail
                  run={a}
                  laps={runExtras[a.id]?.laps ?? []}
                  stream={runExtras[a.id]?.stream ?? null}
                />
              </div>
            ),
          )}
          {actual.length === 0 || editingActual == null ? (
            <ActualRunForm
              key={`new-${actual.length}`}
              date={date}
              plannedOptions={openPlans.map((p) => ({
                id: p.id,
                label: `${p.is_race ? raceTitle(p) : runTypeLabel(p.run_type)} · ${runSummary(p)}`,
              }))}
            />
          ) : null}
          <p className="text-text-muted text-xs">
            Garmin runs come in automatically with heart rate and splits, and replace any Apple
            Health or manual copy of the same run. Log here if one is missing. Deleting an imported
            run keeps it from coming back.
          </p>
        </Card>
      ) : null}

      {/* Lifting — sets from Hevy, heart rate and load from Garmin */}
      {lifts.length > 0 ? (
        <Card className="space-y-3">
          <span className="metric-label">Lifting</span>
          {lifts.map(({ workout, garmin }) => (
            <Row key={workout.id}>
              <div>
                <p className="text-sm font-semibold">{workout.title ?? "Workout"}</p>
                <p className="text-text-secondary text-xs tabular-nums">
                  {[
                    workout.volume_kg != null ? `${hevyVolumeLbs(workout.volume_kg)?.toLocaleString()} lb` : null,
                    workout.duration != null ? formatRunDuration(workout.duration / 60) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {garmin && strengthGarminLine(garmin) ? (
                  <p className="text-text-muted text-xs tabular-nums">{strengthGarminLine(garmin)} · Garmin</p>
                ) : null}
              </div>
              <Link href="/workouts" className="text-text-secondary hover:text-text-primary text-xs">
                Sets →
              </Link>
            </Row>
          ))}
        </Card>
      ) : null}

      {/* Cycling — Garmin rides */}
      {rides.length > 0 ? (
        <Card className="space-y-3">
          <span className="metric-label">Cycling</span>
          {rides.map((ride) => (
            <RideDetail key={ride.id} ride={ride} stream={rideStreams[ride.id] ?? null} />
          ))}
          <p className="text-text-muted text-xs">
            Rides over 75 minutes (60 if hard) add carbs to the day&apos;s target, same as runs.
          </p>
        </Card>
      ) : null}

      {/* Mid-run fuel */}
      {fuelRunRef && !isFuture ? (
        <Card className="space-y-3">
          <span className="metric-label">On-run fuel</span>
          {intakes.map((i) => (
            <Row key={i.id}>
              <p className="text-sm tabular-nums">
                {i.label} · {Math.round(i.carbs_g)} g carbs · {Math.round(i.kcal)} kcal
                {i.caffeine_mg ? ` · ${Math.round(i.caffeine_mg)} mg caffeine` : ""}
                {i.taken_at_min != null ? ` · min ${Math.round(i.taken_at_min)}` : ""}
              </p>
              <IconButton
                label="Delete fuel item"
                disabled={pending}
                onClick={() => run(() => deleteMidRunIntakeAction(i.id))}
              />
            </Row>
          ))}
          <MidRunIntakeForm date={date} runRef={fuelRunRef} products={fuelProducts} />
          <p className="text-text-muted text-xs">
            Counts toward the day&apos;s carbs and calories. It doesn&apos;t change targets.
          </p>
        </Card>
      ) : null}

      <FormError error={error} />
    </div>
  );
}
