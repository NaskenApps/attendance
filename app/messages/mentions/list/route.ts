import type { NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/database/server";
import { answer, invalid } from "@/lib/message-route";

const asked = z.union([
  // After the last one shown.
  z.strictObject({ view: z.enum(["waiting", "done"]), at: z.iso.datetime({ offset: true }), after: z.uuid() }),
  z.strictObject({ view: z.enum(["waiting", "done"]) }),
]);

export async function GET(request: NextRequest) {
  const parsed = asked.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return invalid();
  const what = parsed.data;
  const supabase = await createClient();
  return answer(await supabase.rpc("my_mentions", { p_done: what.view === "done", ...("after" in what && { p_after_at: what.at, p_after: what.after }) }));
}
