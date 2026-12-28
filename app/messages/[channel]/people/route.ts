import type { NextRequest } from "next/server";
import { createClient } from "@/lib/database/server";
import { answer, openChannel } from "@/lib/message-route";

/** Who can be mentioned in a channel, for an answer written on the Mentions page. */
export async function GET(request: NextRequest, { params }: RouteContext<"/messages/[channel]/people">) {
  const { p_project_id, refusal } = await openChannel(request, params);
  if (refusal) return refusal;
  return answer(await (await createClient()).rpc("channel_people", { p_project_id }));
}
