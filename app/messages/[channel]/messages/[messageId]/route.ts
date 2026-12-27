import type { NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/database/server";
import { answer, invalid, openChannel } from "@/lib/message-route";

/** A new text, or null to delete the message. */
const change = z.object({ body: z.string().max(8000).nullable() });

export async function POST(request: NextRequest, { params }: RouteContext<"/messages/[channel]/messages/[messageId]">) {
  const { refusal } = await openChannel(request, params);
  if (refusal) return refusal;
  const id = z.uuid().safeParse((await params).messageId);
  const parsed = change.safeParse(await request.json().catch(() => null));
  if (!id.success || !parsed.success) return invalid();
  const supabase = await createClient();
  return answer(
    parsed.data.body === null
      ? await supabase.rpc("delete_message", { p_id: id.data })
      : await supabase.rpc("edit_message", { p_id: id.data, p_body: parsed.data.body }),
  );
}
