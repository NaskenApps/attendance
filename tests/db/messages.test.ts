import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, todayIn } from "@/lib/dates";
import { addEmployeeRow, addProjectRow, giveAccess } from "../helpers/project-data";
import { apiClient, createAuthUser, createUserWithRole, db, ensureSuperAdmin, sql, uniqueEmail } from "../helpers/database";

type Message = {
  id: string; author_id: string; author: string; body: string | null; at: string; edited: boolean; changed_at: string;
  mentions: Record<string, string>; reply: { id: string; author: string; text: string | null } | null;
};
type Page = { messages: Message[]; first_unread: string | null; has_older: boolean; has_newer: boolean; now: string; archived: boolean; can_moderate: boolean };
type Changes = { now: string; reset: boolean; archived: boolean; messages: Message[] };
type Attention = { news: { kind: string; id: string; title: string; detail: string; by: string; href: string }[]; total: number; counts: { messages: number; mentions: number } };

const today = todayIn("Asia/Kolkata");
let project: string;
let other: string;
let owner: string;
const people: Record<string, string> = {};
const records: Record<string, string> = {};

async function join(name: string, projectId: string) {
  const email = uniqueEmail("messages");
  records[name] = await addEmployeeRow(projectId, name, { email, start: "2026-01-01" });
  people[name] = await createAuthUser(email);
  return people[name];
}

/** A null project is "Everyone". */
const at = (projectId: string | null) => ({ p_project_id: projectId ?? undefined });
const send = (who: string | undefined, projectId: string | null, body: string, more: { id?: string; reply?: string } = {}) =>
  apiClient(who).rpc("send_message", { p_id: more.id ?? randomUUID(), p_body: body, p_reply_to: more.reply, ...at(projectId) });
async function sent(who: string, projectId: string | null, body: string, more: { id?: string; reply?: string } = {}) {
  const { data, error } = await send(who, projectId, body, more);
  expect(error).toBeNull();
  return data as unknown as Message;
}
const open = async (who: string, projectId: string | null, more: { p_around?: string; p_before?: string; p_after?: string; p_latest?: boolean } = {}) => {
  const { data, error } = await apiClient(who).rpc("channel_messages", { ...at(projectId), ...more });
  expect(error).toBeNull();
  return data as unknown as Page;
};
const changes = async (who: string, projectId: string | null, since: string) => {
  const { data, error } = await apiClient(who).rpc("message_changes", { p_since: since, ...at(projectId) });
  expect(error).toBeNull();
  return data as unknown as Changes;
};
const channels = async (who?: string) => ((await apiClient(who).rpc("my_channels")).data ?? []) as unknown as { project_id: string | null; name: string; archived: boolean; unread: number }[];
const attention = async (who: string) => (await apiClient(who).rpc("my_attention", { p_github: false })).data as unknown as Attention;
const codeOf = async (call: PromiseLike<{ error: { code: string } | null }>) => (await call).error?.code;
/** Past the limit of 20 a minute, for tests that send a lot. */
const forgetRate = (who: string) => sql("update public.messages set created_at = created_at - interval '2 minutes' where author_id = $1", [who]);

/** Everything a person could try in a channel, and what each answers: null when it works. */
async function tryAll(who: string | undefined, projectId: string | null, message: string) {
  const api = apiClient(who);
  return {
    listed: (await channels(who)).some(({ project_id }) => project_id === projectId),
    read: (await codeOf(api.rpc("channel_messages", at(projectId)))) ?? null,
    follow: (await codeOf(api.rpc("message_changes", { p_since: new Date(0).toISOString(), ...at(projectId) }))) ?? null,
    people: (await codeOf(api.rpc("channel_people", at(projectId)))) ?? null,
    mark: (await codeOf(api.rpc("mark_messages_read", { p_message_id: message, ...at(projectId) }))) ?? null,
    write: (await codeOf(send(who, projectId, "Hello"))) ?? null,
  };
}
const allowed = { listed: true, read: null, follow: null, people: null, mark: null, write: null };
const refused = { listed: false, read: "42501", follow: "42501", people: "42501", mark: "42501", write: "42501" };

beforeAll(async () => {
  project = await addProjectRow("Messages A");
  other = await addProjectRow("Messages B");
  owner = await ensureSuperAdmin();
  for (const name of ["editor", "viewer", "outsider"]) people[name] = await createUserWithRole("admin");
  people.pending = await createUserWithRole("pending");
  await giveAccess(people.editor, project);
  await giveAccess(people.viewer, project, "view");
  await giveAccess(people.outsider, other);
  for (const name of ["Priya", "Ravi", "Lead"]) await join(name, project);
  await giveAccess(people.Lead, project, "manage");
  await join("Omar", other);
  // Leads the other project, and may view this one.
  await join("Visitor", other);
  await giveAccess(people.Visitor, other, "view");
  await giveAccess(people.Visitor, project, "view");
  for (const id of Object.values(people)) await apiClient(id).rpc("my_attention", { p_github: false });
  await apiClient(owner).rpc("my_attention", { p_github: false });
});
afterAll(() => db.end());

describe("who is in a channel", () => {
  it("a project's: the people who work on it, its managers and the owner", async () => {
    const { id } = await sent(people.Priya, project, "Hello, team");
    for (const who of ["Priya", "Ravi", "Lead", "editor", "viewer"]) expect(await tryAll(people[who], project, id), who).toEqual(allowed);
    expect(await tryAll(owner, project, id), "owner").toEqual(allowed);
    for (const who of ["Omar", "outsider", "Visitor", "pending"]) expect(await tryAll(people[who], project, id), who).toEqual(refused);
  });

  it("Everyone: every member, and nobody else", async () => {
    const { id } = await sent(people.Priya, null, "Hello, all");
    for (const who of ["Priya", "Omar", "Visitor", "editor", "viewer", "outsider"]) expect(await tryAll(people[who], null, id), who).toEqual(allowed);
    expect(await tryAll(owner, null, id), "owner").toEqual(allowed);
    expect(await tryAll(people.pending, null, id)).toEqual(refused);
  });

  it("nothing for a signed-out visitor, and no way round the functions", async () => {
    const { id } = await sent(people.Priya, project, "Secret");
    expect(Object.values(await tryAll(undefined, project, id)).filter((answer) => answer === null || answer === true)).toEqual([]);
    for (const who of [undefined, people.Priya, owner]) {
      expect((await apiClient(who).from("messages" as never).select("*")).error).not.toBeNull();
      expect((await apiClient(who).from("message_reads" as never).select("*")).error).not.toBeNull();
    }
    for (const change of ["edit_message", "delete_message"] as const) {
      const call = (who?: string) => apiClient(who).rpc(change, { p_id: id, ...(change === "edit_message" && { p_body: "Mine now" }) } as never);
      expect(await codeOf(call(people.Omar))).toBe("P0002");
      expect(await codeOf(call(people.Visitor))).toBe("P0002");
      expect((await call()).error).not.toBeNull();
    }
  });

  it("the check for another person agrees with the check for the one asking", async () => {
    for (const [name, id] of [...Object.entries(people), ["owner", owner]]) {
      for (const channel of [project, other, null]) {
        const [{ same }] = await sql<{ same: boolean }>(
          `select private.is_in_channel($1, $2) = coalesce(private.reads_knowledge($2), false) as same
           from (select set_config('request.jwt.claims', json_build_object('sub', $1::uuid)::text, true)) claims`,
          [id, channel],
        );
        expect(same, `${name} in ${channel ?? "Everyone"}`).toBe(true);
      }
    }
  });

  it("someone who moves project loses the old channel at once, and has the new one", async () => {
    const mover = await join("Mover", project);
    const { id } = await sent(mover, project, "Bye");
    const { error } = await apiClient(owner).rpc("move_employee", { p_employee_id: records.Mover, p_project_id: other } as never);
    expect(error).toBeNull();
    expect(await tryAll(mover, project, id)).toEqual(refused);
    expect(await codeOf(apiClient(mover).rpc("delete_message", { p_id: id }))).toBe("P0002");
    const news = await sent(people.Omar, other, "Welcome");
    expect(await tryAll(mover, other, news.id)).toEqual(allowed);
  });

  it("someone who left loses every channel at once", async () => {
    const leaver = await join("Leaver", project);
    const { id } = await sent(leaver, project, "Last day");
    const all = await sent(leaver, null, "Goodbye");
    await sql("update public.employees set left_on = $2 where id = $1", [records.Leaver, addDays(today, -1)]);
    expect(await tryAll(leaver, project, id)).toEqual(refused);
    expect(await tryAll(leaver, null, all.id)).toEqual(refused);
  });

  it("an archived project's channel can be read, and not written in", async () => {
    const closed = await addProjectRow("Messages closed");
    const asker = await join("Closer", closed);
    const { id } = await sent(asker, closed, "Done here");
    await sql("update public.projects set archived = true where id = $1", [closed]);
    expect((await open(asker, closed)).archived).toBe(true);
    expect((await changes(asker, closed, new Date().toISOString())).archived).toBe(true);
    expect((await channels(asker)).find(({ project_id }) => project_id === closed)?.archived).toBe(true);
    expect(await codeOf(send(asker, closed, "One more"))).toBe("PT409");
    expect(await codeOf(apiClient(asker).rpc("edit_message", { p_id: id, p_body: "Changed" }))).toBe("PT409");
    // A retry of one that was saved still says so, and its author can still take it back.
    expect((await sent(asker, closed, "Done here", { id })).id).toBe(id);
    expect(await codeOf(apiClient(asker).rpc("delete_message", { p_id: id }))).toBeUndefined();
  });
});

describe("writing", () => {
  it("keeps one message however often it is sent, and never gives an id to someone else", async () => {
    const id = randomUUID();
    const answers = await Promise.all([1, 2, 3].map(() => send(people.Priya, project, "Once", { id })));
    expect(answers.map(({ error }) => error)).toEqual([null, null, null]);
    expect(await sql("select body from public.messages where id = $1", [id])).toEqual([{ body: "Once" }]);
    expect(await codeOf(send(people.Ravi, project, "Mine", { id }))).toBe("22023");
    expect(await codeOf(send(people.Priya, null, "Elsewhere", { id }))).toBe("22023");
  });

  it("takes 1 to 4,000 characters, counting a mention as one", async () => {
    for (const bad of ["", " \n ", "x".repeat(4001)]) expect(await codeOf(send(people.Priya, project, bad))).toBe("22023");
    await sent(people.Priya, project, "x".repeat(4000));
    await sent(people.Priya, project, `${"x".repeat(3999)}<@${people.Ravi}>`);
    expect((await sent(people.Priya, project, "  two\r\nlines \n")).body).toBe("two\nlines");
  });

  it("allows 20 a minute for each person, in all channels together", async () => {
    const fast = await join("Fast", project);
    const first = randomUUID();
    await sent(fast, null, "0", { id: first });
    await Promise.all(Array.from({ length: 19 }, (_, index) => sent(fast, project, String(index + 1))));
    expect(await codeOf(send(fast, project, "Too many"))).toBe("PT429");
    expect(await codeOf(send(fast, null, "Too many"))).toBe("PT429");
    // A retry isn't a new message, and others aren't held back.
    expect((await sent(fast, null, "0", { id: first })).id).toBe(first);
    await sent(people.Ravi, project, "Still fine");
    await forgetRate(fast);
    await sent(fast, project, "A minute later");
  });

  it("stores mentions as ids, only of people in the channel", async () => {
    const token = (id: string) => `<@${id}>`;
    const message = await sent(people.Priya, project, `${token(people.Ravi)} and ${token(people.Omar)}`);
    expect(message.mentions).toEqual({ [people.Ravi]: "Ravi" });
    expect(await sql("select mentions from public.messages where id = $1", [message.id])).toEqual([{ mentions: [people.Ravi] }]);
    const names = async (who: string, channel: string | null) =>
      ((await apiClient(who).rpc("channel_people", at(channel))).data as { id: string; name: string }[]).map(({ id }) => id);
    const here = await names(people.Priya, project);
    expect(here).toEqual(expect.arrayContaining([people.Ravi, people.Lead, people.editor, people.viewer, owner]));
    for (const who of ["Priya", "Omar", "Visitor", "outsider", "pending"]) expect(here, who).not.toContain(people[who]);
    expect(await names(people.Priya, null)).toEqual(expect.arrayContaining([people.Omar, people.outsider]));
  });

  it("quotes an earlier message of the same channel, and not its text once that is deleted", async () => {
    const question = await sent(people.Priya, project, `When, <@${people.Ravi}>?`);
    const reply = await sent(people.Ravi, project, "Monday", { reply: question.id });
    expect(reply.reply).toEqual({ id: question.id, author: "Priya", text: "When, @Ravi?" });
    expect(await codeOf(send(people.Ravi, null, "Leak", { reply: question.id }))).toBe("22023");
    await apiClient(people.Priya).rpc("delete_message", { p_id: question.id });
    const again = (await open(people.Ravi, project, { p_around: reply.id })).messages.find(({ id }) => id === reply.id);
    expect(again?.reply).toEqual({ id: question.id, author: "Priya", text: null });
    expect(await codeOf(send(people.Ravi, project, "Late", { reply: question.id }))).toBe("22023");
  });

  it("lets only the author edit, for 15 minutes", async () => {
    const { id } = await sent(people.Priya, project, "Tuseday");
    const edit = (who: string, body: string) => apiClient(who).rpc("edit_message", { p_id: id, p_body: body });
    for (const who of [people.Ravi, people.editor, owner]) expect(await codeOf(edit(who, "Mine"))).toBe("42501");
    expect((await edit(people.Priya, "Tuesday")).data).toMatchObject({ body: "Tuesday", edited: true });
    expect(await codeOf(edit(people.Priya, " "))).toBe("22023");
    await sql("update public.messages set created_at = now() - interval '14 minutes' where id = $1", [id]);
    expect((await edit(people.Priya, "Wednesday")).error).toBeNull();
    await sql("update public.messages set created_at = now() - interval '16 minutes' where id = $1", [id]);
    expect(await codeOf(edit(people.Priya, "Thursday"))).toBe("PT409");
  });

  it("lets the author delete at any time, and whoever manages the project; removes the text and logs it without", async () => {
    const remove = (who: string, id: string) => apiClient(who).rpc("delete_message", { p_id: id });
    const old = await sent(people.Priya, project, "Confidential words");
    await sql("update public.messages set created_at = now() - interval '90 days' where id = $1", [old.id]);
    for (const who of ["Ravi", "viewer"]) expect(await codeOf(remove(people[who], old.id)), who).toBe("42501");
    expect((await remove(people.Priya, old.id)).data).toMatchObject({ body: null, mentions: {} });
    expect((await remove(people.Priya, old.id)).error).toBeNull();
    expect(await sql("select body from public.messages where id = $1", [old.id])).toEqual([{ body: null }]);
    const log = await sql("select actor_id, related_id, before, after from public.audit_log where entity_id = $1", [old.id]);
    expect(log).toEqual([{ actor_id: people.Priya, related_id: project, before: null, after: { own: true } }]);
    expect(await codeOf(apiClient(people.Priya).rpc("edit_message", { p_id: old.id, p_body: "Back" }))).toBe("PT409");

    for (const who of [people.editor, people.Lead, owner]) {
      const { id } = await sent(people.Priya, project, "Off topic");
      expect(await codeOf(remove(who, id))).toBeUndefined();
      expect(await sql("select after from public.audit_log where entity_id = $1", [id])).toEqual([{ after: { own: false } }]);
    }
    const all = await sent(people.Priya, null, "Off topic");
    for (const who of ["editor", "Lead"]) expect(await codeOf(remove(people[who], all.id)), who).toBe("42501");
    expect(await codeOf(remove(owner, all.id))).toBeUndefined();
  });
});

describe("reading", () => {
  let room: string;
  let reader: string;
  let writer: string;
  beforeAll(async () => {
    room = await addProjectRow("Messages long");
    reader = await join("Reader", room);
    writer = await join("Writer", room);
    for (const id of [reader, writer]) await apiClient(id).rpc("my_attention", { p_github: false });
    // 120 messages, a second apart, ending now.
    await sql(
      `insert into public.messages (id, project_id, author_id, body, created_at, changed_at)
       select gen_random_uuid(), $1, $2, 'Line ' || n, t, t from generate_series(1, 120) n, lateral (select clock_timestamp() + (n || ' milliseconds')::interval as t) x`,
      [room, writer],
    );
  });
  const lines = (page: Page) => page.messages.map(({ body }) => Number(body?.replace("Line ", "")));

  it("opens at the first unread message, then loads 50 at a time either way", async () => {
    expect((await channels(reader)).find(({ project_id }) => project_id === room)?.unread).toBe(120);
    const start = await open(reader, room);
    expect([lines(start)[0], start.messages.length, start.has_older, start.has_newer]).toEqual([1, 25, false, true]);
    expect(start.first_unread).toBe(start.messages[0].id);
    const next = await open(reader, room, { p_after: start.messages.at(-1)!.id });
    expect([lines(next)[0], lines(next).at(-1), next.has_newer]).toEqual([26, 75, true]);
    const middle = next.messages[24];
    expect((await apiClient(reader).rpc("mark_messages_read", { p_message_id: middle.id, ...at(room) })).data).toBe(70);
    // Going back never makes messages unread again.
    expect((await apiClient(reader).rpc("mark_messages_read", { p_message_id: start.messages[0].id, ...at(room) })).data).toBe(70);
    const again = await open(reader, room);
    expect(again.messages.find(({ id }) => id === again.first_unread)?.body).toBe("Line 51");
    expect([lines(again)[0], lines(again).at(-1), again.has_older, again.has_newer]).toEqual([26, 75, true, true]);
    expect(lines(await open(reader, room, { p_latest: true })).at(-1)).toBe(120);
    // The writer has nothing unread, so starts at the end.
    const own = await open(writer, room);
    expect([lines(own)[0], lines(own).at(-1), own.first_unread, own.has_older, own.has_newer]).toEqual([71, 120, null, true, false]);
    const older = await open(writer, room, { p_before: own.messages[0].id });
    expect([lines(older)[0], lines(older).at(-1)]).toEqual([21, 70]);
    expect(await sql("select count(*)::int as n from public.message_reads where profile_id = $1", [reader])).toEqual([{ n: 1 }]);
  });

  it("follows what is sent, edited and deleted, looking 10 seconds back", async () => {
    await sql("update public.messages set created_at = created_at - interval '1 minute', changed_at = changed_at - interval '1 minute' where project_id = $1", [room]);
    const { now } = await open(reader, room);
    expect((await changes(reader, room, now)).messages).toEqual([]);
    const one = await sent(writer, room, "New");
    const two = await sent(writer, room, "Typo");
    await apiClient(writer).rpc("edit_message", { p_id: two.id, p_body: "Fixed" });
    await apiClient(writer).rpc("delete_message", { p_id: one.id });
    const next = await changes(reader, room, now);
    expect(next.messages.map(({ id, body, edited }) => [id, body, edited])).toEqual([[one.id, null, false], [two.id, "Fixed", true]]);
    // Saved within the last 10 seconds, so they come again, and the page drops them by id.
    expect((await changes(reader, room, next.now)).messages).toHaveLength(2);
    expect((await changes(reader, room, new Date(Date.parse(next.now) + 60_000).toISOString())).messages).toEqual([]);
  });

  it("asks the page to start afresh when there is too much to follow", async () => {
    await sql(
      "insert into public.messages (id, project_id, author_id, body) select gen_random_uuid(), $1, $2, 'More ' || n from generate_series(1, 201) n",
      [room, writer],
    );
    expect(await changes(reader, room, new Date(Date.now() - 1000).toISOString())).toMatchObject({ reset: true, messages: [] });
  });

  it("someone new starts with nothing unread, whatever was written before", async () => {
    const late = await join("Newcomer", room);
    expect((await attention(late)).counts.messages).toBe(0);
    // Looking at something older doesn't make what came after it unread.
    const { messages } = await open(late, room);
    expect((await apiClient(late).rpc("mark_messages_read", { p_message_id: messages[0].id, ...at(room) })).data).toBe(0);
    await forgetRate(writer);
    await sent(writer, room, "Welcome");
    expect((await attention(late)).counts.messages).toBe(1);
  });
});

describe("what needs someone", () => {
  it("counts every unread message in the sidebar, and only replies as news, while mentions are to do", async () => {
    const room = await addProjectRow("Messages news");
    const [a, b] = [await join("Asha", room), await join("Bilal", room)];
    const before = await attention(a);
    const mine = await sent(a, room, "Who has the key?");
    await sent(b, room, "Good morning");
    const plain = await attention(a);
    expect([plain.counts.messages, plain.total]).toEqual([before.counts.messages + 1, before.total]);
    const reply = await sent(b, room, "I do", { reply: mine.id });
    const mention = await sent(b, room, `<@${a}> at the desk`);
    const gone = await sent(b, room, `<@${a}> oops`);
    await apiClient(b).rpc("delete_message", { p_id: gone.id });
    const now = await attention(a);
    expect(now.counts.messages).toBe(before.counts.messages + 3);
    expect(now.total).toBe(before.total + 2);
    expect(now.news.filter(({ kind }) => kind === "message")).toMatchObject([
      { id: reply.id, title: "Messages news", detail: "replied to your message", by: "Bilal", href: `/messages/${room}?m=${reply.id}` },
    ]);
    expect(now.counts.mentions).toBe(1);
    // Never for oneself, and gone once read. The mention stays to do: it was read, not answered.
    expect((await attention(b)).news.filter(({ kind }) => kind === "message")).toEqual([]);
    await apiClient(a).rpc("mark_messages_read", { p_message_id: mention.id, ...at(room) });
    const after = await attention(a);
    expect([after.counts.messages, after.counts.mentions, after.total]).toEqual([before.counts.messages, 1, before.total + 1]);
    expect(await sql("select count(*)::int as n from public.read_markers where profile_id = $1", [a])).toEqual([{ n: 0 }]);
  });
});

it("erasing a person clears the text of their messages and shows them as a former employee", async () => {
  const person = await join("Tessa Example", project);
  const { id } = await sent(person, project, "My number is 555 0100");
  const reply = await sent(people.Ravi, project, `Thanks <@${person}>`, { reply: id });
  await apiClient(person).rpc("mark_messages_read", { p_message_id: id, ...at(project) });
  expect((await apiClient(owner).rpc("mark_as_left", { p_employee_id: records["Tessa Example"], p_last_day: addDays(today, -1) })).error).toBeNull();
  expect((await apiClient(owner).rpc("erase_former_employee", { p_employee_id: records["Tessa Example"], p_confirm: "Tessa Example" })).error).toBeNull();
  expect(await sql("select body, mentions from public.messages where author_id = $1", [person])).toEqual([{ body: null, mentions: [] }]);
  expect(await sql("select 1 from public.message_reads where profile_id = $1", [person])).toEqual([]);
  const { messages } = await open(people.Ravi, project, { p_around: reply.id });
  const label = messages.find((message) => message.id === id)!.author;
  expect(label).toMatch(/^Former employee #\d+$/);
  expect(messages.find((message) => message.id === reply.id)).toMatchObject({ mentions: { [person]: label }, reply: { author: label, text: null } });
});
