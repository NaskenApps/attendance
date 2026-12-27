import type { NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/database/server";
import { answer, invalid, openChannel } from "@/lib/message-route";

export async function POST(request: NextRequest, { params }: RouteContext<"/messages/[channel]/read">) {
  const { p_project_id, refusal } = await openChannel(request, params);
  if (refusal) return refusal;
  const parsed = z.object({ id: z.uuid() }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalid();
  const supabase = await createClient();
  return answer(await supabase.rpc("mark_messages_read", { p_project_id, p_message_id: parsed.data.id }));
}
