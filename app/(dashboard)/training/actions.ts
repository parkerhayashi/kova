"use server";

import { revalidatePath } from "next/cache";
import {
  adjustPlan,
  createPlan,
  moveWorkout,
  resolveSuggestion,
  unpinWorkout,
  setWorkoutSkipped,
  type CreatePlanInput,
} from "@/lib/data/plan";
import type { PlanSettings } from "@/types";

function refresh() {
  revalidatePath("/training");
  revalidatePath("/running");
  revalidatePath("/nutrition");
  revalidatePath("/");
}

export async function createPlanAction(input: CreatePlanInput): Promise<void> {
  await createPlan(input);
  refresh();
}

export async function adjustPlanAction(settings: PlanSettings): Promise<void> {
  await adjustPlan(settings);
  refresh();
}

export async function moveWorkoutAction(id: string, date: string): Promise<void> {
  await moveWorkout(id, date);
  refresh();
}

export async function unpinWorkoutAction(id: string): Promise<void> {
  await unpinWorkout(id);
  refresh();
}

export async function setWorkoutSkippedAction(id: string, skipped: boolean): Promise<void> {
  await setWorkoutSkipped(id, skipped);
  refresh();
}

export async function resolveSuggestionAction(id: string, accept: boolean): Promise<void> {
  await resolveSuggestion(id, accept);
  refresh();
}
