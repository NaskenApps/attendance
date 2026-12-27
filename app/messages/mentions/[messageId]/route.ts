import type { NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/database/server";
import { answer, invalid, refuseOtherSites } from "@/lib/message-route";

/** Marks a mention of the viewer as done, or moves it back to Waiting. */
export async function POST(request: NextRequest, { params }: RouteContext<"/messages/mentions/[messageId]">) {
  const refusal = refuseOtherSites(request);
  if (refusal) return refusal;
  const id = z.uuid().safeParse((await params).messageId);
  const parsed = z.object({ done: z.boolean() }).safeParse(await request.json().catch(() => null));
  if (!id.success || !parsed.success) return invalid();
  const supabase = await createClient();
  return answer(await supabase.rpc("mark_mention", { p_message_id: id.data, p_done: parsed.data.done }));
}
