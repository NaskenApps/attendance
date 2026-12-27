import Link from "next/link";
import { channelPath } from "@/lib/messages";

/** On a project's page: where its people talk. The messages themselves are only in Messages. */
export function ChannelLink({ projectId }: { projectId: string }) {
  return (
    <p>
      <Link className="link inline-flex min-h-9 items-center pointer-coarse:min-h-11" href={channelPath(projectId)} prefetch={false}>
        Messages for this project
      </Link>
    </p>
  );
}
