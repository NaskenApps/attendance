/** Messages as the pages and the browser use them. The database functions in 0004_messages.sql and 0006_mentions.sql make the same shapes. */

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
/** Where a mention of the viewer stands. In an archived project nobody can answer any more. */
export type Mention = Message & { project_id: string | null; channel: string; archived: boolean; state: "waiting" | "answered" | "done" | "archived" };
export type MentionPage = { now: string; me: string; waiting: number; has_more: boolean; mentions: Mention[] };
export type Changes = { now: string; archived: boolean; reset: boolean; messages: Message[] };

/** What to add to "Not sent.", by the status the server answered with. */
export const whyNotSent: Record<number, string> = { 409: "This project is archived.", 429: "You sent 20 messages in a minute. Wait a little." };

export const MAX_MESSAGE = 4000;
export const EDIT_MINUTES = 15;

export const MENTIONS = "/messages/mentions";

/** "Everyone" has a word for its address, a project its id. */
export const channelPath = (projectId: string | null) => `/messages/${projectId ?? "everyone"}`;

const mention = /<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/g;

/** As the database counts: a mention is one character, whatever the length of its id. */
export const messageLength = (body: string) => body.replace(mention, "@").length;

/** The text with names in place of ids, for the message box, a quote or a work item. */
export const withNames = (body: string, names: Record<string, string>) => body.replace(mention, (_, id: string) => `@${names[id] ?? "someone"}`);

/** Where a name chosen from the list is, from its "@" to its end, in a text being written. */
export type Chosen = { start: number; end: number; id: string };

/** A stored text as the message box shows it, with its mentions as chosen names. */
export function toTyped(body: string, names: Record<string, string>) {
  const chosen: Chosen[] = [];
  let text = "";
  let from = 0;
  for (const found of body.matchAll(mention)) {
    text += body.slice(from, found.index);
    const start = text.length;
    text += `@${names[found[1]] ?? "someone"}`;
    chosen.push({ start, end: text.length, id: found[1] });
    from = found.index + found[0].length;
  }
  return { text: text + body.slice(from), chosen };
}

/** The chosen names a change to the text left whole, at their new places. One that was changed is typed text again. */
export function keepChosen(before: string, after: string, chosen: Chosen[]) {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start += 1;
  let same = 0;
  while (same < most - start && before[before.length - 1 - same] === after[after.length - 1 - same]) same += 1;
  const end = before.length - same;
  const moved = after.length - before.length;
  return chosen.flatMap((one) => (one.end <= start ? [one] : one.start >= end ? [{ ...one, start: one.start + moved, end: one.end + moved }] : []));
}

const simple = (name: string) => name.toLowerCase().replace(/[^\S\n]+/g, " ").replaceAll("’", "'");

/** Every way to type the people's names: the full name, its first words, or any one word of it. */
export function knownNames(people: ChannelPerson[]) {
  const ways = new Map<string, ChannelPerson[]>();
  for (const person of people) {
    const words = simple(person.name).split(" ").filter(Boolean);
    for (const way of new Set([...words.map((_, index) => words.slice(0, index + 1).join(" ")), ...words])) {
      ways.set(way, [...(ways.get(way) ?? []), person]);
    }
  }
  if (ways.size === 0) return null;
  // The longest first, so that "@Priya Example" isn't taken for someone called Priya.
  const one = [...ways.keys()]
    .sort((a, b) => b.length - a.length)
    .map((way) => way.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "[^\\S\\n]+").replaceAll("'", "['’]"))
    .join("|");
  // Not inside a web or email address, and not the start of a longer name such as Anne-Marie.
  const pattern = `https?://\\S+|(?<![\\p{L}\\p{N}\\p{M}][.+%_-]*)@(${one})(?![\\p{L}\\p{N}\\p{M}@]|[_-][\\p{L}\\p{N}])`;
  return { ways, pattern: new RegExp(pattern, "giu") };
}

/** A typed name that fits several people. */
export type Unclear = { typed: string; people: ChannelPerson[] };

/**
 * What is typed, as it is stored: with an id for each name that was chosen from the list or that fits one person. One
 * that fits several is left as it is and returned, until `answers` says who it is, or null for nobody.
 */
export function readMentions(text: string, names: ReturnType<typeof knownNames>, chosen: Chosen[] = [], answers: Record<string, string | null> = {}) {
  const unclear = new Map<string, Unclear>();
  const found = chosen.filter(({ end }) => !/^[\p{L}\p{N}\p{M}]/u.test(text.slice(end)));
  for (const match of names && text.includes("@") ? text.matchAll(names.pattern) : []) {
    const [{ length }, typed] = match;
    const { index } = match;
    if (!typed || found.some(({ start, end }) => index < end && index + length > start)) continue;
    const way = simple(typed);
    const people = names?.ways.get(way) ?? [];
    const id = people.length === 1 ? people[0].id : answers[way];
    if (id) found.push({ start: index, end: index + length, id });
    else if (people.length > 1 && id === undefined && !unclear.has(way)) unclear.set(way, { typed, people });
  }
  let body = "";
  let from = 0;
  for (const { start, end, id } of found.sort((a, b) => a.start - b.start)) {
    body += `${text.slice(from, start)}<@${id}>`;
    from = end;
  }
  return { body: (body + text.slice(from)).trim(), unclear: [...unclear.values()] };
}

/** How an answer to "Who do you mean" is kept, so that it counts for the same name in any case. */
export const answerKey = ({ typed }: Unclear) => simple(typed);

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
const inOrder = (a: Message, b: Message) => (a.id === b.id ? 0 : a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1);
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
