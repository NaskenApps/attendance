import Link from "next/link";
import type { ReactNode } from "react";
import { getAttention } from "@/lib/attention-data";
import { channelPath, MENTIONS, type Channel } from "@/lib/messages";
import { WaitingCount } from "./mentions/waiting-count";

const linkClass =
  "flex min-h-9 items-center gap-2 rounded-md border border-transparent px-2 text-muted-foreground hover:text-foreground aria-[current=page]:border-border aria-[current=page]:bg-card aria-[current=page]:font-medium aria-[current=page]:text-foreground pointer-coarse:min-h-11";

type Props = {
  channels: Channel[];
  current?: string | null;
  /** The Mentions page is open. */
  onMentions?: boolean;
};

/**
 * The left side: "Mentions", "Everyone", then the viewer's projects. The open channel has no count, because it is being
 * read. The number of mentions comes with the sidebar's counts, so it adds no database call.
 */
export async function ChannelList({ channels, current, onMentions }: Props) {
  const { counts } = await getAttention();
  const open = channels.filter(({ archived }) => !archived);
  const archived = channels.filter((channel) => channel.archived);
  const list = (items: Channel[], label: string, first?: ReactNode) => (
    <ul aria-label={label} className="space-y-0.5">
      {first}
      {items.map((channel) => {
        const isCurrent = current !== undefined && channel.project_id === current;
        return (
          <li key={channel.project_id}>
            <Link
              href={channelPath(channel.project_id)}
              prefetch={false}
              aria-current={isCurrent ? "page" : undefined}
              className={linkClass}
            >
              <span className="min-w-0 break-words">{channel.name}</span>
              {channel.unread > 0 && !isCurrent && (
                <span className="ml-auto text-xs font-medium text-foreground">
                  {channel.unread}
                  <span className="sr-only"> unread</span>
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
  return (
    <nav aria-label="Channels" className="space-y-3 md:max-h-[calc(100dvh-9rem)] md:overflow-y-auto">
      {list(
        open,
        "Mentions and channels",
        <li>
          <Link href={MENTIONS} prefetch={false} aria-current={onMentions ? "page" : undefined} className={linkClass}>
            Mentions
            <WaitingCount initial={counts.mentions} />
          </Link>
        </li>,
      )}
      {archived.length > 0 && (
        <details open={archived.some(({ project_id }) => project_id === current)}>
          <summary className="link inline-flex min-h-9 cursor-pointer items-center px-2 text-xs pointer-coarse:min-h-11">Archived projects</summary>
          {list(archived, "Archived projects")}
        </details>
      )}
    </nav>
  );
}
