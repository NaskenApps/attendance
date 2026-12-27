import Link from "next/link";
import { channelPath, type Channel } from "@/lib/messages";

/** The left side: "Everyone", then the viewer's projects. The open one has no count, because it is being read. */
export function ChannelList({ channels, current }: { channels: Channel[]; current?: string | null }) {
  const open = channels.filter(({ archived }) => !archived);
  const archived = channels.filter((channel) => channel.archived);
  const list = (items: Channel[], label: string) => (
    <ul aria-label={label} className="space-y-0.5">
      {items.map((channel) => {
        const isCurrent = current !== undefined && channel.project_id === current;
        return (
          <li key={channel.project_id}>
            <Link
              href={channelPath(channel.project_id)}
              prefetch={false}
              aria-current={isCurrent ? "page" : undefined}
              className="flex min-h-9 items-center gap-2 rounded-md border border-transparent px-2 text-muted-foreground hover:text-foreground aria-[current=page]:border-border aria-[current=page]:bg-card aria-[current=page]:font-medium aria-[current=page]:text-foreground pointer-coarse:min-h-11"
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
      {list(open, "Open channels")}
      {archived.length > 0 && (
        <details open={archived.some(({ project_id }) => project_id === current)}>
          <summary className="link inline-flex min-h-9 cursor-pointer items-center px-2 text-xs pointer-coarse:min-h-11">Archived projects</summary>
          {list(archived, "Archived projects")}
        </details>
      )}
    </nav>
  );
}
