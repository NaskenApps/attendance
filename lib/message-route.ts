import "server-only";
import type { NextRequest } from "next/server";
import { projectOf } from "@/lib/messages-data";

const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const statuses: Record<string, number> = { "42501": 403, P0002: 404, PT409: 409, "22023": 400, PT429: 429 };

/** Sends what a database function answered. The functions check access themselves, so nothing is asked twice. */
export function answer({ data, error }: { data: unknown; error: { code: string } | null }) {
  if (!error) return reply({ data });
  // 401 is a session that ended, which the database refuses like any stranger.
  return reply({ error: error.code }, statuses[error.code] ?? 500);
}

/** Refuses a change that another site asked for. */
export function refuseOtherSites(request: NextRequest) {
  const site = request.headers.get("sec-fetch-site");
  return request.method !== "GET" && site && site !== "same-origin" ? reply({ error: "access" }, 403) : undefined;
}

/** Reads the channel, and for a change checks that it was asked for from this site. */
export async function openChannel(request: NextRequest, params: Promise<{ channel: string }>) {
  const refusal = refuseOtherSites(request);
  if (refusal) return { refusal };
  const projectId = projectOf((await params).channel);
  if (projectId === undefined) return { refusal: reply({ error: "missing" }, 404) };
  return { p_project_id: projectId ?? undefined };
}

export const invalid = () => reply({ error: "invalid" }, 400);
