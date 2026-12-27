import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { requireMember } from "@/lib/auth";
import { getChannels } from "@/lib/messages-data";
import { ChannelList } from "./channel-list";
import { NotificationPanel } from "./notification-panel";

export const metadata: Metadata = { title: "Messages" };

export default async function MessagesPage() {
  await requireMember();
  const channels = await getChannels();
  return (
    <>
      <PageHeader help="messages" title="Messages" />
      <div className="gap-6 md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
        <div>
          <ChannelList channels={channels} />
          <NotificationPanel />
        </div>
        <p className="hidden text-muted-foreground md:block">Choose a channel to read it.</p>
      </div>
    </>
  );
}
