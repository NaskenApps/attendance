import "server-only";
import { notFound } from "next/navigation";
import type { Channel, ChannelPerson, Conversation, MentionPage } from "@/lib/messages";
import { createClient } from "@/lib/database/server";
import { getAssignable, getWorkProjects } from "@/lib/work-data";

/** The project a channel's address names, null for "Everyone", or undefined when it is neither. */
export function projectOf(channel: string): string | null | undefined {
  if (channel === "everyone") return null;
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(channel) ? channel : undefined;
}

export async function getChannels() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_channels");
  if (error) throw new Error("Could not load your channels", { cause: error });
  return data as unknown as Channel[];
}

/** A channel that isn't the viewer's is "not found", like one that doesn't exist. */
export async function getConversation(channel: string, around?: string) {
  const projectId = projectOf(channel);
  if (projectId === undefined) notFound();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("channel_messages", { p_project_id: projectId ?? undefined, p_around: around });
  if (error?.code === "42501") notFound();
  if (error) throw new Error("Could not load the messages", { cause: error });
  return data as unknown as Conversation;
}

export async function getChannelPeople(projectId: string | null) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("channel_people", { p_project_id: projectId ?? undefined });
  if (error) throw new Error("Could not load the people in this channel", { cause: error });
  return data as unknown as ChannelPerson[];
}

/** The viewer's mentions, the first 50 of those waiting or of the others. */
export async function getMentions(done: boolean) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_mentions", { p_done: done });
  if (error) throw new Error("Could not load your mentions", { cause: error });
  return data as unknown as MentionPage;
}

/** What the New work item form needs for one project. Empty when the viewer can't ask for work there. */
export async function getAskableIn(projectId: string) {
  const project = (await getWorkProjects()).find(({ id }) => id === projectId);
  return project ? [{ ...project, people: await getAssignable(projectId) }] : [];
}
