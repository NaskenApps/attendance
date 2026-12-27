import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { requireMember } from "@/lib/auth";
import { getAskableIn, getChannelPeople, getChannels, getConversation } from "@/lib/messages-data";
import { getClock } from "@/lib/time-data";
import { ChannelList } from "../channel-list";
import { NotificationPanel } from "../notification-panel";
import { ConversationView } from "./conversation";

export const metadata: Metadata = { title: "Messages" };

export default async function ChannelPage({ params, searchParams }: PageProps<"/messages/[channel]">) {
  await requireMember();
  const [{ channel }, { m }] = await Promise.all([params, searchParams]);
  const target = typeof m === "string" && /^[0-9a-f-]{36}$/.test(m) ? m : undefined;
  const conversation = await getConversation(channel, target);
  const { project_id, archived, name } = conversation;
  const [channels, people, askable, { timezone }] = await Promise.all([
    getChannels(),
    archived ? [] : getChannelPeople(project_id),
    project_id && !archived ? getAskableIn(project_id) : [],
    getClock(),
  ]);
  return (
    <>
      <PageHeader help="messages" title={name} crumbs={[{ href: "/messages", label: "Messages" }]} label={archived ? "Archived" : undefined} />
      <div className="gap-6 md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
        {/* A phone shows one at a time: the trail above goes back to the list. */}
        <div className="hidden md:block">
          <ChannelList channels={channels} current={project_id} />
          <NotificationPanel channel={channels.find((one) => one.project_id === project_id)} />
        </div>
        {/* Made afresh for each channel and each link to a message. */}
        <ConversationView key={`${channel}:${target}`} initial={conversation} people={people} askable={askable} timeZone={timezone} target={target} />
      </div>
    </>
  );
}
