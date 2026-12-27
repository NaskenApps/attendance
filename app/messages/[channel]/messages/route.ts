import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/database/server";
import { answer, invalid, openChannel } from "@/lib/message-route";
import { pushMessage } from "@/lib/push";

const asked = z.union([
  // What changed, which an open conversation asks every few seconds.
  z.strictObject({ since: z.iso.datetime({ offset: true }) }),
  // More to read, further up or down, or the end.
  z.strictObject({ before: z.uuid() }),
  z.strictObject({ after: z.uuid() }),
  z.strictObject({ around: z.uuid() }),
  z.strictObject({ latest: z.literal("1") }),
  z.strictObject({}),
]);

export async function GET(request: NextRequest, { params }: RouteContext<"/messages/[channel]/messages">) {
  const { p_project_id, refusal } = await openChannel(request, params);
  if (refusal) return refusal;
  const parsed = asked.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return invalid();
  const supabase = await createClient();
  const what = parsed.data;
  if ("since" in what) return answer(await supabase.rpc("message_changes", { p_project_id, p_since: what.since }));
  return answer(
    await supabase.rpc("channel_messages", {
      p_project_id,
      ...("before" in what && { p_before: what.before }),
      ...("after" in what && { p_after: what.after }),
      ...("around" in what && { p_around: what.around }),
      ...("latest" in what && { p_latest: true }),
    }),
  );
}

const newMessage = z.object({ id: z.uuid(), body: z.string().max(8000), reply_to: z.uuid().nullable() });

export async function POST(request: NextRequest, { params }: RouteContext<"/messages/[channel]/messages">) {
  const { p_project_id, refusal } = await openChannel(request, params);
  if (refusal) return refusal;
  const parsed = newMessage.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalid();
  const { id, body, reply_to } = parsed.data;
  const supabase = await createClient();
  const saved = await supabase.rpc("send_message", { p_project_id, p_id: id, p_body: body, p_reply_to: reply_to ?? undefined });
  if (!saved.error) after(() => pushMessage(id));
  return answer(saved);
}
