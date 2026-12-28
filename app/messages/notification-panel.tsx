import Link from "next/link";
import type { Channel } from "@/lib/messages";
import { getPush } from "@/lib/push";
import { ChannelChoice, NotificationSwitch } from "./notifications";

/** Under the list of channels. Nothing at all when the site has no keys for notifications. */
export async function NotificationPanel({ channel }: { channel?: Channel }) {
  const push = await getPush();
  if (!push) return null;
  return (
    <section aria-label="Notifications" className="mt-4 space-y-3 border-t pt-4">
      <NotificationSwitch {...push} />
      {channel && !channel.archived && <ChannelChoice key={channel.project_id} channel={channel} label="Notify me about" />}
      <Link className="link inline-flex min-h-9 items-center text-xs pointer-coarse:min-h-11" href="/settings#message-notifications" prefetch={false}>
        Choose for each channel
      </Link>
    </section>
  );
}
