# Kova

Kova is my personal health app. It pulls my Garmin watch, my Hevy lifting log and my food logging into one place, then uses that data to plan my running as I build toward the Berlin Marathon next year: what to run this week, how many carbs a long run needs, and how recovered I am.

I built it because my training, sleep and nutrition lived in separate apps that never talked to each other. It runs on Vercel and is installed on my iPhone as a web app (PWA). One user: me.

**At a glance:** Next.js 16 + React 19 + TypeScript, Supabase (Postgres), about 43,000 lines of TypeScript, 23 pages, 49 API routes, 48 tables, about 175 commits from June to December 2026.

The live app is password-protected because it holds my health data, so the walkthrough video shows it running. Everything else is in this repo.

---

## How it works

```mermaid
flowchart LR
  subgraph Sources
    G[Garmin watch]
    H[Hevy app]
    P[Meal photo]
    F[Food search: USDA, Open Food Facts, dining menus]
  end

  G -->|Personal API + .FIT files| SG[Garmin sync]
  H -->|webhook + daily cron| SH[Hevy sync]
  P -->|Claude vision| C[Meal capture + review]
  F --> N[Nutrition logging]

  SG --> DB[(Supabase Postgres)]
  SH --> DB
  C --> DB
  N --> DB

  DB --> L[Pure logic: run fuel, Recovery, training plan, insights]
  L --> UI[Dashboard pages]
  DB --> UI
  DB <-->|bearer-token API| M[Muse assistant]
```

- **Everything goes through the database.** Syncs write to Postgres, and pages only read Postgres, never a third-party API. If Garmin is down, the app still works.
- **Syncs happen when I open the app** (`after()` in [`app/(dashboard)/layout.tsx`](app/(dashboard)/layout.tsx)), plus daily crons in [`vercel.json`](vercel.json). Vercel's free plan only allows daily crons, so syncing on open keeps data fresh.
- **Logic is split from data access.** Pure functions live in `lib/` (`run-fuel.ts`, `performance.ts`, `plan-engine.ts`, `plan-adapt.ts`, `insights.ts`). Database reads and writes live in `lib/data/`.
- **One schema file.** [`supabase/schema.sql`](supabase/schema.sql) is idempotent and applied with `npm run db:push`.

---

## A tour of the app

| Page | What it shows |
|---|---|
| **Home** | Sleep, Body Battery and steps; macro rings; today's training; race countdown; a daily AI coach for my cut. |
| **Training** | One calendar for runs, lifts and rides, colored by sport. A plan built from weekly targets that re-plans itself when I log something or move a session. |
| **Running** | Each run from Garmin with laps, heart-rate zones and a pace and heart-rate chart, plus run fuel and race carb-loading. |
| **Performance** | Recovery and Strain scores, fitness and fatigue over time, time in heart-rate zones, race predictions. |
| **Insights** | A weekly report, and how food ties into recovery and performance. |
| **Nutrition** | Food search, restaurant and Duke dining catalogs, saved meals, and photo logging with Claude. |
| **Sleep, Body Battery & HRV, Activity** | Garmin's daily data, with my older Oura history kept. |
| **Trends** | Correlations across sources, such as sleep vs. Recovery, strain vs. next-day Recovery, and sleep vs. run pace. |

---

## Three design decisions

### 1. One run, many sources

**Problem:** the same run can arrive from Garmin, from a manual log, and from Apple Health (relayed through Oura). It has to count once, and I want to keep the best record.

**How it works** ([`lib/data/running.ts`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/data/running.ts#L1101-L1131)):
- `sameRun` treats two records as the same run if their time windows overlap. Without start times, it falls back to the same day with durations within 25%.
- `SOURCE_PRIORITY` ranks Garmin above manual above Apple Health, because Garmin has the most detail.
- [`ingestActualRuns`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/data/running.ts#L1148-L1262): when a better record arrives, it **takes over the existing row in place**, keeping the row's id. My training plan and gel logs point at that id, so nothing breaks.
- Deleting an imported run records its id in `dismissed_run_imports`, so the next sync never brings it back.

**Why not the alternatives:**
- Matching on exact start times fails, because devices disagree by minutes and manual logs have no start time.
- Keeping both records and merging when reading would push that logic into every query.
- Deleting and re-inserting the better record would break the links that point at it.

**Tradeoff:** two runs of similar length on the same day, with no start times, can be merged by mistake.

### 2. Estimate first, then correct to reality

**Problem:** a long run changes how many carbs I should eat that day, but in the morning the run hasn't happened yet.

**How it works:**
- [`lib/run-fuel.ts`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/run-fuel.ts#L111-L135): runs over 75 minutes, or hard runs over 60, add carbs for every hour after the first. These are pure functions.
- [`recomputeDay`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/data/running.ts#L268-L310) estimates the day's target from the plan, then recomputes it from the actual run once it syncs. It stores which one it used (`basis`: planned or actual), so the app shows "estimated" or "actual".
- Races get a multi-day carb load sized in grams per kilogram of body weight. It shortens automatically if I add a race too close to race day.

**Tradeoff:** every place that writes a run has to trigger the recompute. If a new one forgets, the target goes stale.

### 3. AI with guardrails: the model proposes, code checks, I approve

**Problem:** AI output that touches my health data or training plan shouldn't change anything on its own.

**How it works:**
- **Weekly training review** ([`lib/plan-review.ts`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/plan-review.ts#L24-L36)):
  - Claude must answer in a fixed schema.
  - [`toOp`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/plan-review.ts#L111-L148) checks each proposed change against the real plan. It only allows four actions (shorten, make easy, skip, swap a run for a ride) and rejects unknown or finished sessions.
  - Valid changes are saved as suggestions. Nothing changes until I tap Accept.
- **Meal photos:**
  - Claude lists each food with an estimated weight and its nutrients ([`lib/nutrition-capture.ts`](lib/nutrition-capture.ts)).
  - A photo can't show depth, so portion estimates can be off. Instead of trusting them, the review screen shows each item's confidence and lets me edit grams (nutrients rescale) or type a correction ([`MealCaptureReview.tsx`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/components/nutrition/MealCaptureReview.tsx#L79-L128)).
- **Automatic vs. suggested plan changes** ([`lib/plan-adapt.ts`](lib/plan-adapt.ts)):
  - Changes that follow what I actually logged apply on their own (`reconcile`): a missed session carries forward, a moved session re-plans the rest of the week.
  - Judgment calls about pain, injury or ramping up too fast are suggestions I approve (`proposeChanges`).
- **Muse**, my AI assistant, connects through a bearer-token API ([`lib/muse/auth.ts`](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/lib/muse/auth.ts#L16-L27)). It can read everything but only write a few things: log runs, gels and injuries. It can't replace the training plan while one is active ([returns 409](https://github.com/parkerhayashi/kova/blob/89e73c92f440973a90a5c42b49f293be50e85d83/app/api/muse/running-plan/route.ts#L131-L139)).

**Tradeoff:** Muse uses one token for all of its routes, with no per-route permission and no log of what it wrote.

---

## Challenges I hit

| Problem | What I changed | Commit |
|---|---|---|
| My AI coach kept telling me I was losing about 1 lb a week when my weight was flat. Daily scale swings and a lagging 14-day average fed it a misleading number, and the model repeated it. It took three rounds to fix. | Compute the pace in code, not in the model: a [7-day rolling rate](https://github.com/parkerhayashi/kova/blob/391b18e5fa0bdfb4be32f7b8e650dc1e11432a5c/lib/cut-coach.ts#L235-L242) with 3-day windows to mute single-day spikes, and anything under 0.3 lb a week counts as flat. The model gets that number plus a [hard rule](https://github.com/parkerhayashi/kova/blob/391b18e5fa0bdfb4be32f7b8e650dc1e11432a5c/lib/cut-coach.ts#L664-L672) never to claim a loss on a flat week, and a rules-based fallback takes over if the AI call fails or times out. | [`2098c3d`](https://github.com/parkerhayashi/kova/commit/2098c3d), [`b51c7d2`](https://github.com/parkerhayashi/kova/commit/b51c7d2), [`00768a9`](https://github.com/parkerhayashi/kova/commit/00768a9) |
| Weigh-ins saved onto the wrong day and wiped it, from time-zone shifts and the iOS date picker | Resolve "today" on the server in my time zone; treat calendar dates and timestamps as different types | [`264baf8`](https://github.com/parkerhayashi/kova/commit/264baf8), [`d70a1bb`](https://github.com/parkerhayashi/kova/commit/d70a1bb) |
| Photo capture kept failing: model retired, numbers returned as strings, strict JSON mode rejected my schema | Parse and validate the model's output on the server instead of relying on the API's strict mode | [`9091c44`](https://github.com/parkerhayashi/kova/commit/9091c44), [`56e3ceb`](https://github.com/parkerhayashi/kova/commit/56e3ceb) |
| Duplicate runs: I first ranked manual logs above Garmin | Flipped to Garmin first, and made the better record take over the existing row | [`c2102a5`](https://github.com/parkerhayashi/kova/commit/c2102a5), [`3229410`](https://github.com/parkerhayashi/kova/commit/3229410) |
| A data route was reachable without logging in: the login check skipped every `/api/sync` path, assuming all were crons | Exempt exact paths only, and make cron routes refuse everything in production without a secret | [`67060e3`](https://github.com/parkerhayashi/kova/commit/67060e3) |

---

## Data model (key tables)

- `actual_runs`: one row per run, with `source` and a unique `external_id`. Each has `run_laps` and `run_streams`.
- `sleep` and `activity`: one row per day, with a `source` column. When I switched from Oura to Garmin, Garmin data went into the same tables, so history continued. Garmin-only stats live in `garmin_daily`.
- `meals`, `mid_run_intakes` (gels), `planned_runs` and `run_fuel_adjustments` (the day's carb change, planned or actual).
- `training_plans`, with many `plan_workouts`, `plan_suggestions` (proposed or applied changes) and `plan_reviews` (one AI review per week).

---

## What I'd improve next

- **Open it to other people.** Kova is built for one user today: no table has a user id, one shared password protects the app, and my Garmin and Hevy keys are app-wide settings. Opening it up means real accounts, a `user_id` on every table with row-level security policies per user (security is already switched on, with no policies yet), each person connecting their own Garmin and Hevy, and limits on AI usage per user.
- **Tests.** There's no automated test suite yet. The scheduler, the fuel math and run de-duplication are pure functions, so they're the first thing I'd put under tests.
- **Scoped, audited AI access.** Give each of Muse's write routes its own permission, and log every write it makes.
- **Error handling.** Many database reads treat a failed query as "no data" instead of surfacing the error.
- **Schema cleanup.** Move to versioned migrations, and drop tables left over from features I removed.

---

## How I built it

I used AI coding agents (Cursor, then Claude Code) to write most of the code; every commit says so in its co-author line. I decided what to build and why, designed the data model, made the tradeoffs above, and checked every change against my own real data. When the result was wrong, I caught it and pushed until the fix held. The coach misreading my weight trend took three rounds.

---

## Running it locally

```bash
npm install
cp .env.example .env.local   # Supabase + integration credentials
npm run db:push              # apply supabase/schema.sql (safe to re-run)
npm run db:check             # confirm every table is reachable
npm run dev
```

Requires Node 25. All credentials are server-side environment variables (see [`.env.example`](.env.example)). The app sits behind a password and authenticator-code login ([`proxy.ts`](proxy.ts)). Cron routes need `CRON_SECRET` and refuse every request in production without it.

**Stack:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Recharts, Supabase (Postgres), Vercel. Integrations: Garmin Connect Personal API with `@garmin/fitsdk`, Hevy, Claude API, USDA FoodData Central, Open Food Facts, Oura (retired).

**Layout:**

```
app/(dashboard)/   pages: home, training, running, performance, insights, nutrition...
app/api/           syncs, Hevy webhook, nutrition, Muse API, auth
lib/               pure logic and integrations
lib/data/          database reads and writes
supabase/          schema.sql
types/             shared types
```

## License

All rights reserved. See [LICENSE](LICENSE). The code is public to read, not licensed for reuse.
