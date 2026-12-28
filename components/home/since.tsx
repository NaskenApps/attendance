import Link from "next/link";
import { CaughtUp } from "@/components/home/caught-up";
import { HomeSection } from "@/components/home/home-section";
import { MarkAllRead, Unread } from "@/components/unread";
import { getUnread } from "@/lib/attention-data";
import { formatDateTime, formatDay } from "@/lib/dates";
import { describeEntry } from "@/lib/work";
import { getCatchUp } from "@/lib/work-data";

/** What happened to work items since the viewer last caught up (or in the days asked for), by day. */
export async function SinceYouLastLooked({ from, to }: { from?: string; to?: string }) {
  const chosen = Boolean(from || to);
  const data = await getCatchUp(from, to);
  const entries = data.days.flatMap(({ entries: list }) => list);
  const ids = [...new Set(entries.map(({ item_id }) => item_id))];
  const unread = await getUnread("work_item", ids);
  const local = (at: string) => new Date(at).toLocaleTimeString("en-GB", { timeZone: data.zone, hour: "2-digit", minute: "2-digit", hour12: false });
  const since = chosen
    ? "In the days you chose."
    : data.caught_up_at
      ? `Since you last caught up, ${formatDateTime(data.caught_up_at, data.zone)}.`
      : "In the last 7 days.";
  return (
    <HomeSection
      id="since"
      title="Since you last looked"
      empty={data.days.length === 0 ? "Nothing new on work items." : null}
      action={
        <span className="flex flex-wrap gap-2">
          <MarkAllRead kind="work_item" ids={ids.filter((id) => unread.has(id))} />
          {!chosen && <CaughtUp />}
        </span>
      }
    >
      <p className="text-muted-foreground">
        {since}
        {chosen && (
          <>
            {" "}
            <Link className="link" href="/#since">
              Show what&apos;s new instead
            </Link>
          </>
        )}
      </p>
      {data.days.map(({ day, entries: list }) => (
        <section key={day} aria-label={formatDay(day)} className="space-y-2">
          <h3 className="font-medium">{formatDay(day)}</h3>
          <ul className="space-y-2">
            {list.map((entry) => (
              <li key={entry.id} className="flex gap-3">
                <span className="w-12 shrink-0 text-muted-foreground tabular-nums">{local(entry.at)}</span>
                <span className="min-w-0 break-words">
                  <Link className="link" href={`/work/${entry.item_id}`}>
                    <Unread unread={unread.has(entry.item_id)}>{describeEntry(entry)}</Unread>
                  </Link>
                  <span className="block text-xs text-muted-foreground">{entry.project}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </HomeSection>
  );
}
