"use server";

import { z } from "zod";
import { createClient } from "@/lib/database/server";
import { choices } from "@/lib/messages";

type Result = { error?: string };

const subscription = z.object({ endpoint: z.url({ protocol: /^https$/ }).max(2000), keys: z.object({ p256dh: z.string(), auth: z.string() }) });

/** Remembers this browser. The database accepts only the known push services' addresses. */
export async function turnOnNotifications(asked: unknown): Promise<Result> {
  const parsed = subscription.safeParse(asked);
  if (!parsed.success) return { error: "This browser's notifications aren't supported" };
  const { endpoint, keys } = parsed.data;
  const { error } = await (await createClient()).rpc("save_push_subscription", { p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth });
  if (error?.code === "22023") return { error: "This browser's notifications aren't supported" };
  return error ? { error: "Could not turn on notifications. Try again." } : {};
}

export async function turnOffNotifications(): Promise<Result> {
  const { error } = await (await createClient()).rpc("remove_push_subscription");
  return error ? { error: "Could not turn off notifications. Try again." } : {};
}

export async function chooseNotifications(projectId: string | null, choice: string): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid().nullable(), choice: z.enum(choices) }).safeParse({ projectId, choice });
  if (!parsed.success) return { error: "Could not save your choice" };
  const { error } = await (await createClient()).rpc("set_message_choice", { p_project_id: parsed.data.projectId ?? undefined, p_choice: parsed.data.choice });
  return error ? { error: "Could not save your choice. Try again." } : {};
}
