"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { type ActionState, parseForm, parseInput, runAction } from "@/lib/core/action";
import { requireUser } from "@/lib/core/auth";
import { createSchedule, deleteSchedule, paySchedule, scheduleInput, skipSchedule, updateSchedule } from "@/lib/modules/schedules/service";

export async function saveScheduleAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction("save_schedule", async () => {
    const { id: userId } = await requireUser();
    const input = parseForm(scheduleInput, form);
    const id = form.get("id");
    if (typeof id === "string" && id) await updateSchedule(userId, parseInput(z.uuid(), id), input);
    else await createSchedule(userId, input);
    refresh();
  });
}

export async function deleteScheduleAction(id: string): Promise<ActionState> {
  return runAction("delete_schedule", async () => {
    const { id: userId } = await requireUser();
    await deleteSchedule(userId, parseInput(z.uuid(), id));
    refresh();
  });
}

const due = z.object({ id: z.uuid(), on: z.iso.date() });

// `on` is the date the person saw as due; if the schedule moved on since, nothing is written.
export async function payScheduleAction(id: string, on: string, change: { amount?: string; date?: string } = {}): Promise<ActionState> {
  return runAction("pay_schedule", async () => {
    const { id: userId } = await requireUser();
    const d = parseInput(due, { id, on });
    await paySchedule(userId, d.id, d.on, change);
    refresh();
  });
}

export async function skipScheduleAction(id: string, on: string): Promise<ActionState> {
  return runAction("skip_schedule", async () => {
    const { id: userId } = await requireUser();
    const d = parseInput(due, { id, on });
    await skipSchedule(userId, d.id, d.on);
    refresh();
  });
}
