/**
 * Kova domain types — mirror the Supabase schema (blueprint §6).
 * These are the row shapes the frontend reads from the database.
 */

/** Oura intraday sample series (heart rate, HRV during sleep, etc.). */
export interface OuraSample {
  interval: number; // seconds between items
  timestamp: string; // ISO start time
  items: (number | null)[];
}

/** daily_sleep contributors — each in range [1, 100]. */
export interface SleepContributors {
  deep_sleep: number | null;
  efficiency: number | null;
  latency: number | null;
  rem_sleep: number | null;
  restfulness: number | null;
  timing: number | null;
  total_sleep: number | null;
}

/** daily_readiness contributors — each in range [1, 100]. */
export interface ReadinessContributors {
  activity_balance: number | null;
  body_temperature: number | null;
  hrv_balance: number | null;
  previous_day_activity: number | null;
  previous_night: number | null;
  recovery_index: number | null;
  resting_heart_rate: number | null;
  sleep_balance: number | null;
}

/** daily_activity contributors — each in range [1, 100]. */
export interface ActivityContributors {
  meet_daily_targets: number | null;
  move_every_hour: number | null;
  recovery_time: number | null;
  stay_active: number | null;
  training_frequency: number | null;
  training_volume: number | null;
}

/** daily_resilience contributors — each in range [0, 100]. */
export interface ResilienceContributors {
  sleep_recovery: number | null;
  daytime_recovery: number | null;
  stress: number | null;
}

export interface Sleep {
  id: string;
  date: string;
  score: number | null;
  total_sleep_duration: number | null; // seconds
  rem_sleep_duration: number | null;
  deep_sleep_duration: number | null;
  light_sleep_duration: number | null;
  awake_duration: number | null;
  efficiency: number | null;
  latency: number | null;
  restfulness: number | null;
  sleep_debt_seconds: number | null;
  average_heart_rate: number | null;
  average_breath: number | null;
  lowest_heart_rate: number | null;
  restless_periods: number | null;
  time_in_bed: number | null;
  bedtime_start: string | null;
  bedtime_end: string | null;
  sleep_phase_5min: string | null;
  movement_30sec: string | null;
  contributors: SleepContributors | null;
  optimal_bedtime_start: number | null; // offset seconds from midnight
  optimal_bedtime_end: number | null;
  bedtime_recommendation: string | null;
  bedtime_status: string | null;
  /** Which device the night came from (Garmin replaced Oura in Nov 2026). */
  source: WellnessSource;
  created_at: string;
}

export type WellnessSource = "oura" | "garmin";

export type InjurySide = "left" | "right" | "both" | "none";
export type InjuryStatus = "active" | "improving" | "resolved";

export type PlanSport = "run" | "lift" | "ride";
export type PlanPhase = "base" | "build" | "peak" | "taper" | "race";

/** One step of a structured workout ("6 min run / 1 min walk ×5"). */
export interface WorkoutStep {
  label: string;
  minutes?: number | null;
  /** Distance target (km) — easy / long runs and interval reps; shown in miles or metres. */
  km?: number | null;
  /** Repeat the `steps` block this many times. */
  repeat?: number | null;
  steps?: WorkoutStep[] | null;
  /** "12:28–12:57/mi", "Z2 (125–145 bpm)". */
  target?: string | null;
}

/**
 * Where a plan's weekly miles are projected from (lib/plan-engine.ts
 * projectWeeks). Set when the plan is built and again when it's adjusted.
 */
export interface PlanBaseline {
  /** Monday of the first week projected from here. */
  week: string;
  /** Easy pace the miles were planned at (min/km). */
  pace: number;
  peak_long_km: number;
  /** The long / easy run the build ramps up from, and its week (0 = the plan's first). */
  anchor: { week: number; long_km: number; easy_km: number; /** Re-set by a logged week or a change in runs. */ moved?: boolean };
  /** Last full week and its long run — what the next week may grow from. */
  prev_week_km: number | null;
  prev_long_km: number | null;
  /** The most you've handled so far; getting back to it can go quicker than new miles. */
  best_week_km: number;
  best_long_km: number;
  /** Short weeks in a row, and the last week that was mostly rest (its index). */
  short_weeks: number;
  rest_week: number | null;
  /** Longest each week's long run may get (by Monday), after a short week or a change in runs. */
  long_ceiling: Record<string, number> | null;
}

export interface PlanSettings {
  /** Weekly targets — sessions go on whatever days are free, not fixed weekdays. */
  runs_per_week?: number;
  lifts_per_week?: number;
  rides_per_week?: number;
  /** Push / Pull / Legs: leg days per week (default 1 — running covers a lot of leg work). */
  legs_per_week?: number;
  /** Long runs at least this long prefer Sat/Sun (null = any day). */
  long_run_weekend_min?: number | null;
  goal_time_min: number | null;
  baseline?: PlanBaseline;
  /** Legacy weekday plans (0 = Monday … 6 = Sunday); counts fall back to these. */
  run_days?: number[];
  long_run_day?: number;
  lift_days?: number[];
  ride_days?: number[];
}

export interface TrainingPlan {
  id: string;
  goal_race_id: string | null;
  start_date: string;
  end_date: string;
  settings: PlanSettings;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

export interface PlanWorkout {
  id: string;
  plan_id: string;
  date: string;
  sport: PlanSport;
  kind: string;
  title: string;
  phase: PlanPhase;
  week_index: number;
  duration_min: number | null;
  distance_km: number | null;
  steps: WorkoutStep[] | null;
  notes: string | null;
  status: "planned" | "skipped";
  planned_run_id: string | null;
  /** Moved by Parker to this date — re-planning works around it. */
  pinned?: boolean;
  created_at: string;
  updated_at: string;
}

/** A change Kova proposes (rules or the weekly AI review); accepting applies `ops`. */
export type PlanOp =
  | { op: "update"; id: string; changes: Partial<Pick<PlanWorkout, "date" | "week_index" | "phase" | "kind" | "title" | "duration_min" | "distance_km" | "steps" | "notes" | "sport" | "pinned">> }
  | { op: "skip"; id: string }
  | { op: "remove"; id: string }
  /** New weekly targets — the plan adjusts around them. */
  | { op: "targets"; runs_per_week?: number; lifts_per_week?: number; rides_per_week?: number }
  | { op: "insert"; workout: Omit<PlanWorkout, "id" | "plan_id" | "created_at" | "updated_at" | "planned_run_id" | "status"> }
  | { op: "shift"; from_date: string; days: number; sport?: PlanSport };

export interface PlanSuggestion {
  id: string;
  plan_id: string;
  key: string;
  /** "auto" = already applied by Kova (shown as an adjustment, not a suggestion). */
  source: "rules" | "ai" | "auto";
  title: string;
  reason: string;
  ops: PlanOp[];
  status: "pending" | "accepted" | "dismissed";
  created_at: string;
  resolved_at: string | null;
}

/** An injury or pain episode. Severity 0–10; the latest check-in is the current level. */
export interface Injury {
  id: string;
  body_part: string;
  side: InjurySide;
  injury_type: string;
  severity: number;
  onset_date: string;
  aggravators: string[];
  symptoms: string[];
  notes: string | null;
  status: InjuryStatus;
  resolved_on: string | null;
  created_at: string;
  updated_at: string;
}

export interface InjuryCheckin {
  id: string;
  injury_id: string;
  date: string;
  severity: number;
  note: string | null;
  created_at: string;
}

/** Garmin's own daily stats (garmin_daily) — no Oura equivalent. */
export interface GarminDaily {
  date: string;
  sleep_scores: GarminSleepScores | null;
  sleep_feedback: string | null;
  sleep_stress_avg: number | null;
  hrv_last_night_ms: number | null;
  hrv_5min_high_ms: number | null;
  hrv_weekly_avg_ms: number | null;
  hrv_baseline_low_ms: number | null;
  hrv_baseline_high_ms: number | null;
  hrv_status: string | null;
  hrv_feedback: string | null;
  resting_hr: number | null;
  min_hr: number | null;
  max_hr: number | null;
  step_goal: number | null;
  floors_ascended: number | null;
  intensity_moderate_min: number | null;
  intensity_vigorous_min: number | null;
  intensity_goal_weekly: number | null;
  stress_avg: number | null;
  stress_max: number | null;
  stress_high_min: number | null;
  stress_qualifier: string | null;
  body_battery_min: number | null;
  body_battery_max: number | null;
  body_battery_latest: number | null;
  body_battery_charged: number | null;
  body_battery_drained: number | null;
  /** [epoch ms, level] pairs, down-sampled. */
  body_battery_curve: [number, number][] | null;
  respiration_avg: number | null;
  spo2_avg: number | null;
  updated_at: string;
}

/** Garmin's sleep score breakdown: each part has a value and/or a qualifier (EXCELLENT, GOOD, FAIR, POOR). */
export type GarminSleepScores = Record<string, { value?: number | null; qualifierKey?: string | null }>;

export interface Readiness {
  id: string;
  date: string;
  score: number | null;
  hrv_balance: number | null;
  body_temperature: number | null;
  recovery_index: number | null;
  resting_heart_rate: number | null;
  cardiovascular_age: number | null;
  resilience_score: number | null;
  temperature_trend_deviation: number | null;
  contributors: ReadinessContributors | null;
  resilience_contributors: ResilienceContributors | null;
  created_at: string;
}

export interface Activity {
  id: string;
  date: string;
  steps: number | null;
  active_calories: number | null;
  total_calories: number | null;
  activity_score: number | null;
  stress_score: number | null;
  spo2_avg: number | null;
  vo2_max: number | null;
  equivalent_walking_distance: number | null;
  high_activity_time: number | null;
  medium_activity_time: number | null;
  low_activity_time: number | null;
  sedentary_time: number | null;
  resting_time: number | null;
  non_wear_time: number | null;
  high_activity_met_minutes: number | null;
  medium_activity_met_minutes: number | null;
  low_activity_met_minutes: number | null;
  sedentary_met_minutes: number | null;
  average_met_minutes: number | null;
  target_calories: number | null;
  target_meters: number | null;
  meters_to_target: number | null;
  inactivity_alerts: number | null;
  class_5min: string | null;
  breathing_disturbance_index: number | null;
  recovery_high: number | null;
  stress_summary: string | null;
  contributors: ActivityContributors | null;
  source: WellnessSource;
  created_at: string;
}

export interface SleepPeriod {
  id: string;
  oura_id: string;
  date: string | null;
  type: string | null;
  bedtime_start: string | null;
  bedtime_end: string | null;
  total_sleep_duration: number | null;
  rem_sleep_duration: number | null;
  deep_sleep_duration: number | null;
  light_sleep_duration: number | null;
  awake_time: number | null;
  time_in_bed: number | null;
  efficiency: number | null;
  latency: number | null;
  average_heart_rate: number | null;
  lowest_heart_rate: number | null;
  average_hrv: number | null;
  average_breath: number | null;
  restless_periods: number | null;
  sleep_phase_5min: string | null;
  movement_30sec: string | null;
  heart_rate: OuraSample | null;
  hrv: OuraSample | null;
  created_at: string;
}

export interface HeartRateSample {
  t: string; // ISO timestamp
  bpm: number;
  source: string;
}

export interface HeartRateDaily {
  id: string;
  date: string;
  samples: HeartRateSample[] | null;
  created_at: string;
}

export interface OuraWorkout {
  id: string;
  oura_id: string;
  day: string | null;
  activity: string | null;
  calories: number | null;
  distance: number | null;
  intensity: string | null;
  label: string | null;
  source: string | null;
  start_datetime: string | null;
  end_datetime: string | null;
  created_at: string;
}

export interface OuraSession {
  id: string;
  oura_id: string;
  day: string | null;
  type: string | null;
  start_datetime: string | null;
  end_datetime: string | null;
  mood: string | null;
  heart_rate: OuraSample | null;
  heart_rate_variability: OuraSample | null;
  motion_count: OuraSample | null;
  created_at: string;
}

export interface OuraTag {
  id: string;
  oura_id: string;
  start_day: string | null;
  end_day: string | null;
  start_time: string | null;
  end_time: string | null;
  tag_type_code: string | null;
  custom_name: string | null;
  comment: string | null;
  created_at: string;
}

export interface OuraProfile {
  id: string;
  age: number | null;
  height: number | null; // meters
  weight: number | null; // kilograms
  biological_sex: string | null;
  email: string | null;
  ring_color: string | null;
  ring_design: string | null;
  ring_firmware_version: string | null;
  ring_hardware_type: string | null;
  ring_size: number | null;
  ring_set_up_at: string | null;
  updated_at: string;
}

export interface WorkoutExercise {
  name: string;
  sets: {
    reps: number | null;
    weight_kg: number | null;
    is_warmup?: boolean;
  }[];
}

export interface Workout {
  id: string;
  hevy_id: string;
  date: string | null;
  title: string | null;
  duration: number | null; // seconds
  volume_kg: number | null;
  exercises: WorkoutExercise[] | null;
  start_time: string | null;
  end_time: string | null;
  created_at: string;
}

export interface LiftingDashboard {
  period_days: number;
  total_sessions: number;
  total_sets: number;
  total_volume_lbs: number;
  current_streak_days: number;
  volume_by_day: { date: string; label: string; volume_lbs: number }[];
  muscle_split: { category: string; sets: number; volume_lbs: number }[];
}

export type WorkoutTodayStatus = "none" | "completed_today";

export interface WorkoutTodaySummary {
  status: WorkoutTodayStatus;
  title: string | null;
  volume_lbs: number | null;
  duration_seconds: number | null;
  /** Smart caption for home / today tiles. */
  insight: string | null;
  last_session: {
    date: string;
    title: string | null;
    days_ago: number;
  } | null;
  volume_vs_avg_pct: number | null;
  training_streak_days: number | null;
}

export type MealSource =
  | "usda"
  | "open_food_facts"
  | "duke_dining"
  | "restaurant"
  | "saved_meal"
  | "manual"
  | "photo_estimate";

/** How a photo-capture line item was nutrition-sourced. */
export type CaptureMatchSource = "estimated" | "usda" | "restaurant";

/** One editable food line from AI meal capture before logging. */
export interface CaptureItem {
  id: string;
  name: string;
  portion_g: number;
  confidence: number;
  matchSource: CaptureMatchSource;
  food_id?: string;
  nutrients: NutrientProfile["nutrients"];
  notes?: string;
}

/** Result returned by capture / refine APIs. */
export interface CaptureAnalysisResult {
  meal_name: string | null;
  items: CaptureItem[];
}

/** One line item inside a saved meal template. */
export interface SavedMealComponent {
  name: string;
  source?: MealSource;
  food_id?: string;
  serving_size_g?: number;
  servings: number;
  nutrients: Partial<
    Omit<
      Meal,
      | "id"
      | "date"
      | "meal_name"
      | "meal_group_id"
      | "meal_group_name"
      | "food_id"
      | "source"
      | "serving_size_g"
      | "servings"
      | "logged_at"
    >
  >;
}

export interface SavedMeal {
  id: string;
  name: string;
  components: SavedMealComponent[];
  sort_order: number;
  created_at: string;
}

export interface Meal {
  id: string;
  date: string;
  meal_name: string | null;
  /** Shared by every ingredient row of one logged meal (saved meal / AI capture). */
  meal_group_id: string | null;
  /** The meal's name when this row is one ingredient of it. */
  meal_group_name: string | null;
  food_id: string | null;
  source: MealSource | null;
  serving_size_g: number | null;
  servings: number | null;
  // Macros
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  // Fiber & sugars
  fiber_g: number | null;
  sugar_g: number | null;
  added_sugar_g: number | null;
  // Micronutrients
  cholesterol_mg: number | null;
  sodium_mg: number | null;
  potassium_mg: number | null;
  calcium_mg: number | null;
  iron_mg: number | null;
  magnesium_mg: number | null;
  zinc_mg: number | null;
  selenium_mcg: number | null;
  phosphorus_mg: number | null;
  vitamin_a_mcg: number | null;
  vitamin_c_mg: number | null;
  vitamin_d_mcg: number | null;
  vitamin_e_mg: number | null;
  vitamin_k_mcg: number | null;
  vitamin_b1_mg: number | null;
  vitamin_b2_mg: number | null;
  vitamin_b3_mg: number | null;
  vitamin_b5_mg: number | null;
  vitamin_b6_mg: number | null;
  folate_mcg: number | null;
  vitamin_b12_mcg: number | null;
  // Fatty acids
  omega3_g: number | null;
  omega6_g: number | null;
  monounsaturated_fat_g: number | null;
  polyunsaturated_fat_g: number | null;
  logged_at: string;
}

export interface WeightLog {
  id: string;
  date: string;
  weight_lbs: number;
  body_fat_pct: number | null;
  notes: string | null;
  /** Entered in Kova, or imported from a Garmin weigh-in. */
  source: "kova" | "garmin";
  external_id: string | null;
  /** When the weigh-in happened — the later one wins a day. */
  measured_at: string | null;
  /** Garmin body composition (smart scale), when present. */
  metrics: WeightMetrics | null;
  created_at: string;
}

export interface WeightMetrics {
  bmi?: number | null;
  body_water_pct?: number | null;
  muscle_mass_lbs?: number | null;
  bone_mass_lbs?: number | null;
  visceral_fat?: number | null;
  metabolic_age?: number | null;
}

/** Answers from the Weight-page visual body-fat eye test. */
export type VisualBodyFatAbs = "none" | "faint" | "clear" | "etched";
export type VisualBodyFatVeins = "none" | "arms" | "shoulders" | "widespread";
export type VisualBodyFatFace = "soft" | "some" | "sharp";
export type VisualBodyFatLower = "soft" | "shape" | "clear";

export type VisualBodyFatAnswers = {
  abs: VisualBodyFatAbs;
  veins: VisualBodyFatVeins;
  face: VisualBodyFatFace;
  lower: VisualBodyFatLower;
};

export type VisualBodyFatState = {
  pct: number;
  band_low: number;
  band_high: number;
  answers: VisualBodyFatAnswers;
  sex: "male" | "female" | "other";
  assessed_at: string;
  weight_lbs_at_baseline: number | null;
};

/** Gradual calorie climb after a cut until weight stabilizes near maintenance. */
export type ReverseDietState = {
  active: boolean;
  started_at: string;
  start_weight_lbs: number;
  /** Daily calorie target when reverse started (usually end-of-cut goal). */
  start_calories: number;
  /** Cumulative bumps applied since start. */
  added_kcal: number;
  step_kcal: number;
  review_every_days: number;
  last_review_at: string;
  /** When set, skip bumps until this date (scale rising too fast). */
  hold_until: string | null;
  completed_at: string | null;
};

/** Temporary eat-at-maintenance pause during a cut (no calorie ramp). */
export type DietBreakState = {
  active: boolean;
  started_at: string;
  start_weight_lbs: number;
  /** Planned length in days; null = open-ended. */
  duration_days: number | null;
  /** Inclusive end date when duration_days was set; null if open-ended. */
  ends_on: string | null;
  completed_at: string | null;
};

/**
 * One row per day of standard drinks (alcohol_logs). drinks = 0 means the day
 * was explicitly cleared. The retired habits / habit_logs tables are kept in
 * the schema for history only — the app no longer reads them.
 */
export interface AlcoholLog {
  id: string;
  date: string;
  drinks: number;
  created_at: string;
  updated_at: string;
}

export interface Supplement {
  id: string;
  name: string;
  default_dose: number | null;
  unit: string | null;
  notes: string | null;
  nutrients: Record<string, number> | null;
  is_active: boolean;
  sort_order: number;
  created_at: string;
}

export interface SupplementLog {
  id: string;
  supplement_id: string;
  date: string;
  taken: boolean;
  dose_taken: number | null;
  time_taken: string | null;
  notes: string | null;
}

export interface UserSettings {
  id: string;
  sleep_need_hours: number | null;
  /** Reference for the weight chart / insights — doesn't set calories. */
  weight_goal_lbs: number | null;
  /** Retired — calories follow calorie_mode now (column kept). */
  body_fat_goal_pct: number | null;
  /** cut | maintain | bulk — calorie target relative to maintenance. */
  calorie_mode: string | null;
  /** Deficit (cut) / surplus (bulk) in kcal; null = default (cut 500, bulk 250). */
  calorie_mode_kcal: number | null;
  age: number | null;
  height_m: number | null;
  biological_sex: string | null;
  /** sedentary | light | moderate | high — drives TDEE multiplier (default moderate). */
  activity_level: string | null;
  calorie_goal: number | null;
  protein_goal_g: number | null;
  carbs_goal_g: number | null;
  fat_goal_g: number | null;
  /** Retired — hydration tracking was removed (column kept for history). */
  water_goal_ml: number | null;
  step_goal: number | null;
  timezone: string | null;
  oura_access_token: string | null;
  oura_refresh_token: string | null;
  hevy_api_key: string | null;
  totp_secret: string | null;
  /** Retired — old water/caffeine tracker history (no longer read). */
  water_state: Record<string, unknown> | null;
  client_sync: ClientSyncPayload | null;
  cut_coach_cache: Record<string, unknown> | null;
  adaptive_energy_state: {
    adjustment: number;
    updated_at: string;
    manual?: boolean;
  } | null;
  /** Visual eye-test baseline + answers for rolling body-fat estimate. */
  visual_body_fat_state: VisualBodyFatState | null;
  /** Gradual reverse-diet ramp after a cut. */
  reverse_diet_state: ReverseDietState | null;
  /** Temporary eat-at-maintenance pause during a cut. */
  diet_break_state: DietBreakState | null;
  /** Run fuel carbs per hour beyond the first hour (30–60; null = 45). */
  run_fuel_carbs_per_hour: number | null;
  oura_last_synced_at: string | null;
  hevy_last_synced_at: string | null;
  updated_at: string;
}

/** Resolved body profile used across nutrition and calculations. */
export interface UserProfile {
  age: number | null;
  height_m: number | null;
  biological_sex: string | null;
  /** sedentary | light | moderate | high */
  activity_level: string | null;
  weight_lbs: number | null;
  body_fat_pct: number | null;
  /** Which fields are explicitly set in user_settings vs inferred from Oura. */
  sources: {
    age: "settings" | "oura" | null;
    height_m: "settings" | "oura" | null;
    biological_sex: "settings" | "oura" | null;
    activity_level: "settings" | null;
    weight_lbs: "weight_log" | "oura" | null;
    body_fat_pct: "weight_log" | "visual" | null;
  };
}

/** Cross-device localStorage snapshots stored in user_settings.client_sync. */
export interface ClientSyncPayload {
  coach?: Record<string, unknown>;
  finances?: Record<string, unknown>;
}

export interface PlaidItem {
  id: string;
  item_id: string;
  access_token: string;
  institution_id: string | null;
  institution_name: string | null;
  sync_cursor: string | null;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FinancialAccount {
  id: string;
  plaid_item_id: string;
  plaid_account_id: string;
  name: string;
  official_name: string | null;
  type: string | null;
  subtype: string | null;
  mask: string | null;
  current_balance: number | null;
  available_balance: number | null;
  iso_currency_code: string | null;
  updated_at: string;
}

export interface FinancialTransaction {
  id: string;
  plaid_transaction_id: string;
  plaid_account_id: string;
  amount: number;
  iso_currency_code: string | null;
  date: string;
  authorized_date: string | null;
  name: string | null;
  merchant_name: string | null;
  pending: boolean;
  payment_channel: string | null;
  category_primary: string | null;
  category_detailed: string | null;
  personal_finance_category: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

/**
 * Normalized full nutrient profile returned by the food-data layer
 * (USDA FoodData Central / Open Food Facts) before it is mapped onto a Meal.
 */
export interface NutrientProfile {
  food_id: string;
  source: MealSource;
  name: string;
  serving_size_g: number;
  nutrients: Partial<
    Omit<
      Meal,
      | "id"
      | "date"
      | "meal_name"
      | "meal_group_id"
      | "meal_group_name"
      | "food_id"
      | "source"
      | "serving_size_g"
      | "servings"
      | "logged_at"
    >
  >;
}

// ---------------------------------------------------------------------------
// Running nutrition + Plan Calendar (supabase/schema.sql "Running nutrition")
// Distances are canonical km; durations are minutes.
// ---------------------------------------------------------------------------

export type RunType = "easy" | "long" | "tempo" | "intervals" | "race";
/** Mode 3 events — races only. "custom" carries its own distance. */
export type RaceEventType = "ten_mile" | "half_marathon" | "marathon" | "custom";
export type PresetRaceEventType = Exclude<RaceEventType, "custom">;
export type PlannedRunStatus = "planned" | "completed" | "skipped";
export type ActualRunSource = "garmin" | "manual" | "oura";
export type RunFuelBasis = "planned" | "actual";
export type RunFuelKind = "run_fuel" | "carb_load";

/** The nutrition designation: a Mode 2 fueling run or a Mode 3 race. */
export interface PlannedRun {
  id: string;
  date: string;
  run_type: RunType;
  planned_distance_km: number | null;
  planned_duration_min: number | null;
  /** True when duration was estimated from recent easy pace. */
  duration_estimated: boolean;
  event_type: RaceEventType | null;
  is_race: boolean;
  /** Optional race title ("Shamrock Half"); falls back to the event label. */
  race_name: string | null;
  event_date: string | null;
  designated_at: string | null;
  status: PlannedRunStatus;
  created_at: string;
  updated_at: string;
}

export interface ActualRun {
  id: string;
  planned_run_id: string | null;
  date: string;
  run_type: RunType | null;
  actual_distance_km: number | null;
  actual_duration_min: number;
  started_at: string | null;
  source: ActualRunSource;
  external_id: string | null;
  /** Garmin detail — null for manual and Apple Health runs. */
  avg_hr: number | null;
  max_hr: number | null;
  elevation_gain_m: number | null;
  avg_cadence_spm: number | null;
  calories: number | null;
  metrics: RunMetrics | null;
  created_at: string;
  updated_at: string;
}

/** Everything else Garmin reports for a run (actual_runs.metrics jsonb). */
export interface RunMetrics {
  activity_name?: string | null;
  activity_type?: string | null;
  moving_duration_min?: number | null;
  elapsed_duration_min?: number | null;
  elevation_loss_m?: number | null;
  min_elevation_m?: number | null;
  max_elevation_m?: number | null;
  max_cadence_spm?: number | null;
  avg_speed_mps?: number | null;
  max_speed_mps?: number | null;
  /** Grade-adjusted speed — pace as if the course were flat. */
  avg_grade_adjusted_speed_mps?: number | null;
  avg_power_w?: number | null;
  max_power_w?: number | null;
  aerobic_te?: number | null;
  anaerobic_te?: number | null;
  te_label?: string | null;
  training_load?: number | null;
  vo2max?: number | null;
  /** Minutes in Garmin heart-rate zones 1–5. */
  hr_zone_min?: number[] | null;
  avg_stride_m?: number | null;
  avg_ground_contact_ms?: number | null;
  avg_vertical_oscillation_cm?: number | null;
  avg_vertical_ratio?: number | null;
  avg_respiration?: number | null;
  steps?: number | null;
  body_battery_delta?: number | null;
  moderate_intensity_min?: number | null;
  vigorous_intensity_min?: number | null;
  /** Fastest efforts within the run, minutes. */
  fastest_1k_min?: number | null;
  fastest_mile_min?: number | null;
  fastest_5k_min?: number | null;
  fastest_10k_min?: number | null;
  is_pr?: boolean | null;
  /** Cycling. */
  normalized_power_w?: number | null;
  training_stress_score?: number | null;
  intensity_factor?: number | null;
  max_cadence_rpm?: number | null;
  /** Strength. */
  total_sets?: number | null;
  total_reps?: number | null;
}

export type GarminSport = "cycling" | "strength";

/** A Garmin ride or strength session (garmin_activities). Runs are ActualRun. */
export interface GarminActivity {
  id: string;
  external_id: string;
  sport: GarminSport;
  activity_type: string | null;
  name: string | null;
  date: string;
  started_at: string | null;
  duration_min: number;
  distance_km: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  calories: number | null;
  elevation_gain_m: number | null;
  avg_power_w: number | null;
  avg_cadence_rpm: number | null;
  training_load: number | null;
  aerobic_te: number | null;
  anaerobic_te: number | null;
  metrics: RunMetrics | null;
  /** Only loaded for the detail view. */
  stream?: RunStreamPoints | null;
  created_at: string;
  updated_at: string;
}

/** One lap / split of a Garmin run. */
export interface RunLap {
  id: string;
  actual_run_id: string;
  lap_index: number;
  distance_km: number | null;
  duration_min: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  avg_cadence_spm: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  avg_power_w: number | null;
}

/** Down-sampled trace for the run chart (parallel arrays). */
export interface RunStreamPoints {
  /** Seconds from the start. */
  t: number[];
  hr: (number | null)[];
  speed: (number | null)[];
  alt: (number | null)[];
  dist: (number | null)[];
  /** Rides with a power meter / smart trainer. */
  power?: (number | null)[];
  /** Cadence (rpm for rides). */
  cad?: (number | null)[];
}

/** One per day, recomputed by the app — never hand-edited. */
export interface RunFuelAdjustment {
  id: string;
  date: string;
  basis: RunFuelBasis;
  kind: RunFuelKind;
  planned_run_id: string | null;
  load_day_index: number | null;
  load_day_count: number | null;
  added_carbs_g: number;
  added_kcal: number;
  added_protein_g: number;
  added_fat_g: number;
  target_carbs_g: number | null;
  target_fat_g: number | null;
  carbs_g_per_kg: number | null;
  basis_duration_min: number | null;
  computed_at: string;
}

/** Gels and other on-run fuel. Counts as intake; never moves targets. */
export interface MidRunIntake {
  id: string;
  date: string;
  planned_run_id: string | null;
  actual_run_id: string | null;
  label: string;
  carbs_g: number;
  kcal: number;
  caffeine_mg: number | null;
  /** Set when the fuel was taken on a Garmin ride. */
  activity_id: string | null;
  /** The saved product it was logged from (numbers are copied at log time). */
  product_id: string | null;
  taken_at_min: number | null;
  logged_at: string;
}

/** A saved gel / chew / drink mix — one tap logs it as a MidRunIntake. */
export interface FuelProduct {
  id: string;
  name: string;
  carbs_g: number;
  kcal: number;
  caffeine_mg: number | null;
  created_at: string;
  updated_at: string;
}

/** One run in the training plan queue — type + mileage, no date. */
export interface TrainingPlanRun {
  id: string;
  position: number;
  run_type: Exclude<RunType, "race">;
  distance_km: number | null;
  duration_min: number | null;
  notes: string | null;
  /** Set once a logged run completes this item; null = still upcoming. */
  actual_run_id: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Runs and races, plus lifts (Hevy) and rides (Garmin) on the Training calendar. */
export type CalendarEntryKind = "planned_run" | "race" | "completed_run" | "lift" | "ride" | "plan";
export type CalendarNutritionStatus = "none" | "fueling" | "carb_load";

/** One rendered calendar item — derived from the records above + the plan. */
export interface CalendarEntry {
  id: string;
  date: string;
  kind: CalendarEntryKind;
  run_type: RunType | null;
  planned_distance_km: number | null;
  planned_duration_min: number | null;
  event_type: RaceEventType | null;
  nutrition_status: CalendarNutritionStatus;
  planned_run_id: string | null;
  actual_run_id: string | null;
  label: string;
  /** Plan workouts: which sport, and whether it's upcoming / missed / skipped. */
  sport?: PlanSport;
  state?: string;
  /** Time-based runs: estimated distance at the current easy pace. */
  est_km?: number | null;
  /** Distance-based runs: estimated time at the current easy pace. */
  est_min?: number | null;
}
