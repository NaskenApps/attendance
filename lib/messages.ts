/** Messages as the pages and the browser use them. The database functions in 0004_messages.sql make the same shapes. */

export type Message = {
  id: string;
  author_id: string;
  author: string;
  /** Markdown, with each mention as <@profile id>. Null once deleted. */
  body: string | null;
  at: string;
  edited: boolean;
  changed_at: string;
  /** The names of the people mentioned, by profile id. */
  mentions: Record<string, string>;
  /** The message this one answers. Its text is null once that is deleted. */
  reply: { id: string; author: string; text: string | null } | null;
};
/** What to be notified about in a channel. */
export const choices = ["all", "mentions", "off"] as const;
export type Choice = (typeof choices)[number];

export type Channel = { project_id: string | null; name: string; archived: boolean; unread: number; choice: Choice };
export type ChannelPerson = { id: string; name: string };
export type Conversation = {
  project_id: string | null;
  name: string;
  archived: boolean;
  me: string;
  can_moderate: boolean;
  /** When the database answered, to ask what changed since. */
  now: string;
  first_unread: string | null;
  messages: Message[];
  has_older: boolean;
  has_newer: boolean;
};
export type Changes = { now: string; archived: boolean; reset: boolean; messages: Message[] };

export const MAX_MESSAGE = 4000;
export const EDIT_MINUTES = 15;

/** "Everyone" has a word for its address, a project its id. */
export const channelPath = (projectId: string | null) => `/messages/${projectId ?? "everyone"}`;

const mention = /<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/g;

/** As the database counts: a mention is one character, whatever the length of its id. */
export const messageLength = (body: string) => body.replace(mention, "@").length;

/** The text with names in place of ids, for the message box, a quote or a work item. */
export const withNames = (body: string, names: Record<string, string>) => body.replace(mention, (_, id: string) => `@${names[id] ?? "someone"}`);

/** What is typed, with "@Priya Example" as an id for each person in the channel with that name. */
export function withIds(text: string, people: ChannelPerson[]) {
  if (people.length === 0) return text;
  // The longest name first, so that "@Priya Example" isn't taken for someone called Priya.
  const names = [...people].sort((a, b) => b.name.length - a.name.length);
  const one = names.map(({ name }) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])@(${one})(?![\\p{L}\\p{N}])`, "gu"), (_, name: string) => `<@${names.find((person) => person.name === name)!.id}>`);
}

/** The "@" and what follows it just before the cursor, while someone's name is being typed. */
export function mentionBeing(text: string, cursor: number) {
  const found = text.slice(0, cursor).match(/(?:^|[\s(])@([^@\n]{0,40})$/);
  return found ? { start: cursor - found[1].length - 1, query: found[1] } : null;
}

/** People whose name, or a word in it, starts with what was typed. */
export function matchPeople(people: ChannelPerson[], query: string, most = 6) {
  const wanted = query.toLowerCase();
  return people.filter(({ name }) => name.toLowerCase().startsWith(wanted) || name.toLowerCase().split(/\s+/).some((word) => word.startsWith(wanted))).slice(0, most);
}

/** Sent order. The database's times are all in one zone, so they compare as text without losing microseconds. */
const inOrder = (a: Message, b: Message) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1);
export const isAfter = (a: Message, b: Message) => inOrder(a, b) > 0;

/**
 * Adds what the server sent to what is shown. The same message can come more than once, so each id is kept once, in
 * its latest state. A quote follows the message it quotes, so a deleted text doesn't stay in an answer to it.
 */
export function merge(shown: Message[], fresh: Message[], { append = true }: { append?: boolean } = {}) {
  const all = new Map(shown.map((message) => [message.id, message]));
  // While later messages are still to be loaded, a new one would leave a gap before it.
  const last = append ? undefined : shown.at(-1);
  for (const message of fresh) {
    const known = all.get(message.id);
    if (known ? message.changed_at >= known.changed_at : !last || !isAfter(message, last)) all.set(message.id, message);
  }
  const changed = new Map(fresh.map((message) => [message.id, message]));
  return [...all.values()].sort(inOrder).map((message) => {
    const quoted = message.reply && changed.get(message.reply.id);
    if (!quoted || !message.reply) return message;
    const text = quoted.body === null ? null : withNames(quoted.body, quoted.mentions).slice(0, 200);
    return text === message.reply.text && quoted.author === message.reply.author ? message : { ...message, reply: { id: quoted.id, author: quoted.author, text } };
  });
}

/** The New work item form's first values: the message's first line, its text, and the way back to it. */
export function workItemFrom(message: Message, address: string) {
  const text = withNames(message.body ?? "", message.mentions).trim();
  const link = `\n\nFrom a message by ${message.author}: ${address}`;
  const cut = (value: string, most: number) => (value.length > most ? `${value.slice(0, most - 1).trimEnd()}…` : value);
  return { title: cut(text.split("\n")[0], 200), details: `${cut(text, 4000 - link.length)}${link}` };
}
