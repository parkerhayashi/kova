"use client";

import { useState, useTransition } from "react";
import { ChevronDown } from "lucide-react";
import {
  bumpReverseDietAction,
  resetAdaptiveTdee,
  returnTdeeNudgeToAuto,
  saveNutritionTargets,
  setManualTdeeNudge,
  startDietBreakAction,
  startReverseDietAction,
  stopDietBreakAction,
  stopReverseDietAction,
} from "@/app/(dashboard)/nutrition/actions";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Field, Input } from "@/components/ui/Input";
import { GoalBreakdown } from "@/components/nutrition/MacroSummary";
import type { CalorieMode, ComputedNutritionGoals } from "@/lib/nutrition-goals";
import {
  activityLevelLabel,
  bmrFormulaLabel,
  calorieModeLabel,
  DEFAULT_BULK_KCAL,
  DEFAULT_CUT_KCAL,
  MAX_MODE_KCAL,
  MIN_MODE_KCAL,
} from "@/lib/nutrition-goals";
import type { DietBreakDurationDays, DietBreakView } from "@/lib/diet-break";
import type { ReverseDietView } from "@/lib/reverse-diet";
import { cn } from "@/lib/utils";

export function GoalSettings({
  goals,
  reverse,
  dietBreak,
}: {
  goals: ComputedNutritionGoals;
  reverse: ReverseDietView;
  dietBreak: DietBreakView;
}) {
  const { meta } = goals;
  const [open, setOpen] = useState(false);
  const [weightGoal, setWeightGoal] = useState(
    meta.weight_goal_lbs != null ? String(meta.weight_goal_lbs) : "",
  );
  const [mode, setMode] = useState<CalorieMode>(meta.calorie_mode);
  // Remember a separate amount per mode so switching back and forth keeps it.
  const [cutKcal, setCutKcal] = useState(
    String(meta.calorie_mode === "cut" ? meta.calorie_mode_kcal : DEFAULT_CUT_KCAL),
  );
  const [bulkKcal, setBulkKcal] = useState(
    String(meta.calorie_mode === "bulk" ? meta.calorie_mode_kcal : DEFAULT_BULK_KCAL),
  );
  const [breakDuration, setBreakDuration] =
    useState<DietBreakDurationDays>(7);
  const [saved, setSaved] = useState(false);
  const [reset, setReset] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [resetPending, startResetTransition] = useTransition();
  const [reversePending, startReverseTransition] = useTransition();
  const [breakPending, startBreakTransition] = useTransition();
  const [nudge, setNudge] = useState(String(meta.adaptive_adjustment));
  // Resync the field when the server-side nudge changes (e.g. back to auto).
  const [nudgeSource, setNudgeSource] = useState(meta.adaptive_adjustment);
  if (nudgeSource !== meta.adaptive_adjustment) {
    setNudgeSource(meta.adaptive_adjustment);
    setNudge(String(meta.adaptive_adjustment));
  }

  const modeLocked = reverse.active || dietBreak.active;

  function handleResetTdee() {
    startResetTransition(async () => {
      if (meta.adaptive_manual) {
        await returnTdeeNudgeToAuto();
        flash("Back to auto nudge");
      } else {
        await resetAdaptiveTdee();
        setNudge("0");
        setReset(true);
        setTimeout(() => setReset(false), 2000);
      }
    });
  }

  const hasAdaptiveNudge = meta.adaptive_adjustment !== 0;
  const nudgeValue = Number(nudge);
  const nudgeValid = nudge.trim() !== "" && Number.isFinite(nudgeValue);

  function stepNudge(delta: number) {
    const base = Number.isFinite(nudgeValue) ? nudgeValue : 0;
    setNudge(String(Math.round(base + delta)));
  }

  function handleSetNudge() {
    if (!nudgeValid) return;
    startResetTransition(async () => {
      try {
        const applied = await setManualTdeeNudge(nudgeValue);
        setNudge(String(applied));
        flash(`Nudge set to ${applied > 0 ? "+" : ""}${applied} kcal`);
      } catch (err) {
        flash(err instanceof Error ? err.message : "Could not set nudge");
      }
    });
  }

  const modeKcalRaw = mode === "cut" ? cutKcal : mode === "bulk" ? bulkKcal : "";
  const modeKcal = Number(modeKcalRaw);
  const modeKcalValid =
    mode === "maintain" ||
    (modeKcalRaw.trim() !== "" &&
      Number.isFinite(modeKcal) &&
      modeKcal >= MIN_MODE_KCAL &&
      modeKcal <= MAX_MODE_KCAL);
  const previewCalories = Math.max(
    1200,
    Math.round(
      meta.maintenance_calories +
        (mode === "cut" ? -modeKcal : mode === "bulk" ? modeKcal : 0),
    ),
  );

  function setModeKcal(value: string) {
    if (mode === "cut") setCutKcal(value);
    else if (mode === "bulk") setBulkKcal(value);
  }

  function stepModeKcal(delta: number) {
    const base = Number.isFinite(modeKcal) ? modeKcal : 0;
    setModeKcal(
      String(Math.min(MAX_MODE_KCAL, Math.max(MIN_MODE_KCAL, Math.round(base + delta)))),
    );
  }

  function handleSave() {
    if (!modeKcalValid) return;
    startTransition(async () => {
      try {
        await saveNutritionTargets({
          calorie_mode: mode,
          calorie_mode_kcal: mode === "maintain" ? null : modeKcal,
          weight_goal_lbs: weightGoal.trim() ? Number(weightGoal) : null,
        });
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      } catch (err) {
        flash(err instanceof Error ? err.message : "Could not save");
      }
    });
  }

  function flash(msg: string) {
    setMessage(msg);
    setTimeout(() => setMessage(null), 2500);
  }

  function handleStartReverse() {
    startReverseTransition(async () => {
      try {
        await startReverseDietAction();
        flash("Reverse diet started");
      } catch (err) {
        flash(err instanceof Error ? err.message : "Could not start");
      }
    });
  }

  function handleStopReverse() {
    startReverseTransition(async () => {
      await stopReverseDietAction();
      flash("Reverse diet ended");
    });
  }

  function handleBumpReverse() {
    startReverseTransition(async () => {
      try {
        await bumpReverseDietAction();
        flash("Added +100 kcal");
      } catch (err) {
        flash(err instanceof Error ? err.message : "Could not bump");
      }
    });
  }

  function handleStartBreak() {
    startBreakTransition(async () => {
      try {
        await startDietBreakAction(breakDuration);
        flash("Diet break started");
      } catch (err) {
        flash(err instanceof Error ? err.message : "Could not start");
      }
    });
  }

  function handleStopBreak() {
    startBreakTransition(async () => {
      await stopDietBreakAction();
      flash("Diet break ended");
    });
  }

  const currentWeight =
    meta.current_weight_lbs != null
      ? `${Math.round(meta.current_weight_lbs * 10) / 10} lb`
      : "—";
  const currentBodyFat =
    meta.current_body_fat_pct != null
      ? `${Math.round(meta.current_body_fat_pct * 10) / 10}%`
      : "estimated from sex";

  const summaryParts = [
    `${goals.calories} kcal`,
    `${goals.protein_g}g protein`,
    dietBreak.active
      ? "diet break"
      : reverse.active
        ? "reverse diet"
        : meta.calorie_mode === "cut"
          ? `cut −${meta.calorie_mode_kcal}`
          : meta.calorie_mode === "bulk"
            ? `bulk +${meta.calorie_mode_kcal}`
            : "maintain",
  ].filter(Boolean);

  const durationOptions: { label: string; value: DietBreakDurationDays }[] = [
    { label: "7 days", value: 7 },
    { label: "14 days", value: 14 },
    { label: "Open", value: null },
  ];

  return (
    <Card className="space-y-0">
      <button
        type="button"
        className="flex w-full items-center gap-3 text-left"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <div className="min-w-0 flex-1">
          <span className="metric-label">Daily targets</span>
          <p className="text-text-muted mt-1 truncate text-sm">
            {summaryParts.join(" · ")}
          </p>
        </div>
        <ChevronDown
          className={`text-text-muted size-4 shrink-0 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open ? (
        <div className="border-border mt-4 space-y-4 border-t pt-4">
          <p className="body-copy text-sm">
            Calories start from maintenance (TDEE estimate plus the intake/weight
            nudge), then follow the mode you pick: a deficit to cut, maintenance
            to maintain, or a surplus to bulk. Diet break holds you at
            maintenance; reverse diet climbs toward it after a cut.
          </p>

          <div className="rounded-xl bg-[rgba(255,255,255,0.03)] px-3 py-3 space-y-2">
            <span className="metric-label">Diet break</span>
            <p className="text-sm font-semibold text-text-primary">
              {dietBreak.headline}
            </p>
            <p className="text-text-muted text-xs">{dietBreak.detail}</p>
            {dietBreak.active ? (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleStopBreak}
                  disabled={breakPending}
                >
                  End diet break
                </Button>
              </div>
            ) : (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap gap-2">
                  {durationOptions.map((opt) => (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => setBreakDuration(opt.value)}
                      className={cn(
                        "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                        breakDuration === opt.value
                          ? "border-border-strong text-text-primary bg-[rgba(255,255,255,0.07)]"
                          : "border-border text-text-muted hover:text-text-primary hover:bg-[rgba(255,255,255,0.04)]",
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <Button
                  type="button"
                  onClick={handleStartBreak}
                  disabled={breakPending}
                >
                  {breakPending ? "Starting…" : "Start diet break"}
                </Button>
                {reverse.active ? (
                  <p className="text-text-muted text-xs">
                    Starts maintenance eating and ends the active reverse diet.
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[rgba(255,255,255,0.03)] px-3 py-3 space-y-2">
            <span className="metric-label">Reverse diet</span>
            <p className="text-sm font-semibold text-text-primary">
              {reverse.headline}
            </p>
            <p className="text-text-muted text-xs">{reverse.detail}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {reverse.active ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleBumpReverse}
                    disabled={reversePending}
                  >
                    Bump +{reverse.state?.step_kcal ?? 100} now
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleStopReverse}
                    disabled={reversePending}
                  >
                    End reverse
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  onClick={handleStartReverse}
                  disabled={reversePending}
                >
                  {reversePending ? "Starting…" : "Start reverse diet"}
                </Button>
              )}
            </div>
            {!reverse.active && dietBreak.active ? (
              <p className="text-text-muted text-xs">
                Starts the reverse ramp and ends the active diet break.
              </p>
            ) : null}
          </div>

          <div className="rounded-xl bg-[rgba(255,255,255,0.03)] px-3 py-3 space-y-3">
            <span className="metric-label">Goal</span>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Calorie mode">
              {(["cut", "maintain", "bulk"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => setMode(m)}
                  disabled={modeLocked}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50",
                    mode === m
                      ? "border-border-strong text-text-primary bg-[rgba(255,255,255,0.07)]"
                      : "border-border text-text-muted hover:text-text-primary hover:bg-[rgba(255,255,255,0.04)]",
                  )}
                >
                  {calorieModeLabel(m)}
                </button>
              ))}
            </div>
            {mode === "maintain" ? (
              <p className="text-text-muted text-xs">
                Eat at maintenance: {meta.maintenance_calories} kcal.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => stepModeKcal(-50)}
                    disabled={modeLocked}
                    aria-label={`Decrease ${mode === "cut" ? "deficit" : "surplus"} by 50 kcal`}
                  >
                    −50
                  </Button>
                  <Input
                    type="number"
                    step="50"
                    inputMode="numeric"
                    aria-label={mode === "cut" ? "Deficit in kcal" : "Surplus in kcal"}
                    className="w-24 text-center tabular-nums"
                    value={modeKcalRaw}
                    onChange={(e) => setModeKcal(e.target.value)}
                    disabled={modeLocked}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => stepModeKcal(50)}
                    disabled={modeLocked}
                    aria-label={`Increase ${mode === "cut" ? "deficit" : "surplus"} by 50 kcal`}
                  >
                    +50
                  </Button>
                  <span className="text-text-muted text-xs">
                    kcal {mode === "cut" ? "deficit" : "surplus"}
                  </span>
                </div>
                <p className="text-text-muted text-xs">
                  {modeKcalValid
                    ? `${meta.maintenance_calories} ${mode === "cut" ? "−" : "+"} ${modeKcal} = ${previewCalories} kcal`
                    : `Enter ${MIN_MODE_KCAL}–${MAX_MODE_KCAL} kcal`}
                </p>
              </div>
            )}
            {modeLocked ? (
              <p className="text-text-muted text-xs">
                Locked while a {dietBreak.active ? "diet break" : "reverse diet"} is running.
              </p>
            ) : null}
          </div>

          <Field label="Goal weight (lb) · optional">
            <Input
              type="number"
              step="0.5"
              inputMode="decimal"
              placeholder="e.g. 152"
              value={weightGoal}
              onChange={(e) => setWeightGoal(e.target.value)}
            />
          </Field>
          <p className="text-text-muted -mt-2 text-xs">
            Shown on the weight chart. It doesn&apos;t change your calories.
          </p>

          <div className="text-text-muted space-y-1 text-xs">
            <p>
              Current: {currentWeight}
              {meta.current_body_fat_pct != null
                ? ` · ${currentBodyFat} body fat`
                : ` · ${currentBodyFat}`}
            </p>
            <p>
              BMR {meta.bmr} kcal ({bmrFormulaLabel(meta.bmr_formula)}) · TDEE{" "}
              {meta.tdee_calories} kcal ({activityLevelLabel(meta.activity_level)}{" "}
              ×{meta.activity_multiplier})
              {meta.adaptive_adjustment !== 0
                ? ` · ${meta.adaptive_adjustment > 0 ? "+" : ""}${meta.adaptive_adjustment} from intake/weight`
                : ""}
              {meta.calorie_adjustment !== 0
                ? ` · ${meta.calorie_adjustment > 0 ? "+" : ""}${meta.calorie_adjustment} ${
                    meta.diet_break_active
                      ? "diet break"
                      : meta.reverse_diet_active
                        ? "reverse diet"
                        : meta.calorie_mode
                  }`
                : ""}
            </p>
            {meta.adaptive_reason ? (
              <p style={{ color: "var(--color-nutrition)" }}>{meta.adaptive_reason}</p>
            ) : null}
            {meta.adjustment_reason ? (
              <p style={{ color: "var(--color-nutrition)" }}>{meta.adjustment_reason}</p>
            ) : null}
          </div>

          <div className="rounded-xl bg-[rgba(255,255,255,0.03)] px-3 py-3 space-y-2">
            <span className="metric-label">TDEE nudge</span>
            <p className="text-sm font-semibold text-text-primary">
              {meta.adaptive_adjustment > 0 ? "+" : ""}
              {meta.adaptive_adjustment} kcal ·{" "}
              {meta.adaptive_manual ? "manual" : "auto"}
            </p>
            <p className="text-text-muted text-xs">
              {meta.adaptive_manual
                ? "Set by you. Auto-adjust from intake vs. weight is paused until you return to auto."
                : "Auto-adjusts from logged intake vs. weight trend (±100 kcal per 2 weeks). Set a value to override it."}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                onClick={() => stepNudge(-25)}
                disabled={resetPending}
                aria-label="Decrease nudge by 25 kcal"
              >
                −25
              </Button>
              <Input
                type="number"
                step="25"
                inputMode="numeric"
                aria-label="TDEE nudge in kcal"
                className="w-24 text-center tabular-nums"
                value={nudge}
                onChange={(e) => setNudge(e.target.value)}
                disabled={resetPending}
              />
              <Button
                type="button"
                variant="ghost"
                onClick={() => stepNudge(25)}
                disabled={resetPending}
                aria-label="Increase nudge by 25 kcal"
              >
                +25
              </Button>
              {/* iOS numeric keypads have no minus key — flip sign here. */}
              <Button
                type="button"
                variant="ghost"
                onClick={() => setNudge(String(-(Number(nudge) || 0)))}
                disabled={resetPending}
                aria-label="Flip nudge sign"
              >
                ±
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={handleSetNudge}
                disabled={resetPending || !nudgeValid}
              >
                {resetPending ? "Saving…" : "Set nudge"}
              </Button>
              {meta.adaptive_manual || hasAdaptiveNudge ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleResetTdee}
                  disabled={resetPending}
                >
                  {meta.adaptive_manual ? "Return to auto" : "Reset to 0"}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              onClick={handleSave}
              disabled={pending || !modeKcalValid}
            >
              {pending ? "Saving…" : "Save goals"}
            </Button>
            {saved ? <span className="timestamp">Saved</span> : null}
            {reset ? <span className="timestamp">TDEE nudge reset</span> : null}
            {message ? <span className="timestamp">{message}</span> : null}
          </div>

          <GoalBreakdown meta={meta} />
        </div>
      ) : null}
    </Card>
  );
}
