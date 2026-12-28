import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { PageTip } from "@/components/page-tip";
import { Tabs } from "@/components/tabs";
import { requireMember } from "@/lib/auth";
import { MENTIONS } from "@/lib/messages";
import { getChannels, getMentions } from "@/lib/messages-data";
import { getClock } from "@/lib/time-data";
import { ChannelList } from "../channel-list";
import { NotificationPanel } from "../notification-panel";
import { MentionList } from "./mention-list";
import { WaitingProvider } from "./waiting-count";

export const metadata: Metadata = { title: "Mentions" };

export default async function MentionsPage({ searchParams }: PageProps<"/messages/mentions">) {
  await requireMember();
  const done = (await searchParams).view === "done";
  const [initial, channels, { timezone }] = await Promise.all([getMentions(done), getChannels(), getClock()]);
  return (
    // Made afresh each time the server answers, such as for the other view.
    <WaitingProvider key={initial.now} initial={initial.waiting}>
      <PageHeader help="mentions" title="Mentions" crumbs={[{ href: "/messages", label: "Messages" }]} />
      <div className="gap-6 md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
        {/* A phone shows one at a time, as with a channel. */}
        <div className="hidden md:block">
          <ChannelList channels={channels} onMentions />
          <NotificationPanel />
        </div>
        <div className="space-y-4">
          <PageTip id="mentions" />
          <Tabs
            look="switch"
            label="Mentions to show"
            tabs={[
              { href: MENTIONS, label: "Waiting", current: !done },
              { href: `${MENTIONS}?view=done`, label: "Done", current: done },
            ]}
          />
          <MentionList initial={initial} done={done} timeZone={timezone} />
        </div>
      </div>
    </WaitingProvider>
  );
}
