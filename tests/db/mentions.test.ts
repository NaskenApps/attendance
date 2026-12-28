import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, todayIn } from "@/lib/dates";
import { addEmployeeRow, addProjectRow, giveAccess } from "../helpers/project-data";
import { apiClient, createAuthUser, db, ensureSuperAdmin, sql, uniqueEmail } from "../helpers/database";

type Mention = { id: string; body: string; author: string; at: string; state: string; channel: string; project_id: string | null; archived: boolean; reply: { text: string } | null };
type Page = { waiting: number; has_more: boolean; mentions: Mention[] };
type Attention = { todo: { key: string; kind: string; title: string; detail: string; href: string; hideable: boolean }[]; news: { kind: string; id: string }[]; counts: { mentions: number; messages: number } };

let project: string;
let owner: string;
const records: Record<string, string> = {};

async function join(name: string, projectId: string) {
  const email = uniqueEmail("mentions");
  records[name] = await addEmployeeRow(projectId, name, { email, start: "2026-01-01" });
  const id = await createAuthUser(email);
  await apiClient(id).rpc("my_attention", { p_github: false });
  return id;
}
/** Two people of their own for each test, so that no test sees another's mentions. */
async function pair(projectId = project) {
  return { asha: await join(`Asha ${randomUUID().slice(0, 4)}`, projectId), ravi: await join("Ravi Example", projectId) };
}
async function send(who: string, body: string, { projectId = project, reply }: { projectId?: string | null; reply?: string } = {}) {
  const { data, error } = await apiClient(who).rpc("send_message", { p_id: randomUUID(), p_body: body, p_project_id: projectId ?? undefined, p_reply_to: reply });
  expect(error).toBeNull();
  return (data as { id: string }).id;
}
async function page(who: string, done = false, after?: Mention) {
  const { data, error } = await apiClient(who).rpc("my_mentions", { p_done: done, ...(after && { p_after_at: after.at, p_after: after.id }) });
  expect(error).toBeNull();
  return data as unknown as Page;
}
/** Every mention someone has, by where it stands. */
async function all(who: string) {
  const [waiting, done] = [await page(who), await page(who, true)];
  expect(waiting.waiting).toBe(waiting.mentions.length);
  expect(waiting.mentions.every(({ state }) => state === "waiting")).toBe(true);
  return [...waiting.mentions, ...done.mentions].map(({ id, state }) => [id, state]);
}
const mark = async (who: string | undefined, id: string, done: boolean) => (await apiClient(who).rpc("mark_mention", { p_message_id: id, p_done: done })).error?.code ?? null;
const attention = async (who: string) => (await apiClient(who).rpc("my_attention", { p_github: false })).data as unknown as Attention;
const remove = async (who: string, id: string) => expect((await apiClient(who).rpc("delete_message", { p_id: id })).error).toBeNull();

beforeAll(async () => {
  project = await addProjectRow("Home record");
  owner = await ensureSuperAdmin();
});
afterAll(() => db.end());

describe("what waits", () => {
  it("is a message by someone else that mentions the viewer, and reading the channel doesn't change that", async () => {
    const { asha, ravi } = await pair();
    const asked = await send(ravi, `<@${asha}> can you check **this**?`);
    await send(ravi, "Not for anyone");
    await send(ravi, `<@${owner}> for the Owner`);
    const { mentions } = await page(asha);
    expect(mentions).toMatchObject([{ id: asked, body: `<@${asha}> can you check **this**?`, author: "Ravi Example", channel: "Home record", project_id: project, archived: false, state: "waiting", reply: null }]);
    expect(await all(ravi)).toEqual([]);
    expect((await apiClient(asha).rpc("mark_messages_read", { p_message_id: asked, p_project_id: project })).error).toBeNull();
    expect(await all(asha)).toEqual([[asked, "waiting"]]);
    // One's own message never waits, even when it names oneself.
    await send(asha, `<@${asha}> note to self`);
    expect(await all(asha)).toEqual([[asked, "waiting"]]);
  });

  it("includes Everyone, and the message it answers", async () => {
    const { asha, ravi } = await pair();
    const question = await send(asha, "Who has the key?", { projectId: null });
    const answer = await send(ravi, `<@${asha}> the desk`, { projectId: null, reply: question });
    expect((await page(asha)).mentions).toMatchObject([{ id: answer, channel: "Everyone", project_id: null, reply: { text: "Who has the key?" } }]);
  });

  it("follows edits and deletion of the message", async () => {
    const { asha, ravi } = await pair();
    const id = await send(ravi, "Can you check?");
    const edit = (body: string) => apiClient(ravi).rpc("edit_message", { p_id: id, p_body: body });
    expect(await all(asha)).toEqual([]);
    await edit(`<@${asha}> can you check?`);
    expect(await all(asha)).toEqual([[id, "waiting"]]);
    await edit("Never mind");
    expect(await all(asha)).toEqual([]);
    expect(await mark(asha, id, true)).toBe("P0002");
    await edit(`<@${asha}> do check`);
    await remove(ravi, id);
    expect(await all(asha)).toEqual([]);
    expect(await mark(asha, id, true)).toBe("P0002");
  });

  it("ends with leaving the channel", async () => {
    const other = await addProjectRow("Mentions elsewhere");
    const mover = await join("Mover", project);
    const ravi = await join("Ravi Example", project);
    const [here, everyone] = [await send(ravi, `<@${mover}> here`), await send(ravi, `<@${mover}> there`, { projectId: null })];
    expect((await all(mover)).map(([id]) => id)).toEqual([here, everyone]);
    expect((await apiClient(owner).rpc("move_employee", { p_employee_id: records.Mover, p_project_id: other } as never)).error).toBeNull();
    expect(await all(mover)).toEqual([[everyone, "waiting"]]);
    expect(await mark(mover, here, true)).toBe("P0002");
    expect((await attention(mover)).counts.mentions).toBe(1);
  });

  it("is nothing in an archived project: those are under Done, and can't go back", async () => {
    const closed = await addProjectRow("Mentions closed");
    const { asha, ravi } = await pair(closed);
    const [open, finished] = [await send(ravi, `<@${asha}> one`, { projectId: closed }), await send(ravi, `<@${asha}> two`, { projectId: closed })];
    expect(await mark(asha, finished, true)).toBeNull();
    await sql("update public.projects set archived = true where id = $1", [closed]);
    expect(await all(asha)).toEqual([[finished, "done"], [open, "archived"]]);
    expect((await page(asha, true)).mentions.every(({ archived }) => archived)).toBe(true);
    for (const id of [open, finished]) expect(await mark(asha, id, false)).toBe("PT409");
    const now = await attention(asha);
    expect([now.counts.mentions, now.todo.filter(({ kind }) => kind === "mentions")]).toEqual([0, []]);
    // Taken up again, it waits again.
    await sql("update public.projects set archived = false where id = $1", [closed]);
    expect(await all(asha)).toEqual([[open, "waiting"], [finished, "done"]]);
  });
});

describe("what is done", () => {
  it("is what the viewer answered, until that answer is deleted", async () => {
    const { asha, ravi } = await pair();
    const id = await send(ravi, `<@${asha}> when?`);
    await send(asha, "Something else");
    await send(ravi, "Me too", { reply: id });
    expect(await all(asha)).toEqual([[id, "waiting"]]);
    const answer = await send(asha, "Monday", { reply: id });
    expect(await all(asha)).toEqual([[id, "answered"]]);
    await remove(asha, answer);
    expect(await all(asha)).toEqual([[id, "waiting"]]);
  });

  it("is what the viewer marked, and can be undone and marked again", async () => {
    const { asha, ravi } = await pair();
    const id = await send(ravi, `<@${asha}> FYI`);
    for (const done of [true, true, false, false, true]) {
      expect(await mark(asha, id, done)).toBeNull();
      expect(await all(asha)).toEqual([[id, done ? "done" : "waiting"]]);
    }
    expect(await sql("select count(*)::int as n from public.mention_marks where profile_id = $1", [asha])).toEqual([{ n: 1 }]);
  });

  it("once moved back, only a later answer counts", async () => {
    const { asha, ravi } = await pair();
    const id = await send(ravi, `<@${asha}> how many?`);
    const early = await send(asha, "Four", { reply: id });
    expect(await mark(asha, id, false)).toBeNull();
    expect(await all(asha)).toEqual([[id, "waiting"]]);
    const later = await send(asha, "Five, sorry", { reply: id });
    expect(await all(asha)).toEqual([[id, "answered"]]);
    await remove(asha, later);
    expect(await all(asha)).toEqual([[id, "waiting"]]);
    expect(await mark(asha, id, true)).toBeNull();
    await remove(asha, early);
    expect(await all(asha)).toEqual([[id, "done"]]);
  });
});

describe("paging", () => {
  it("gives 50 at a time: Waiting from the longest waiting, Done from the newest, also after a row has left", async () => {
    const { asha, ravi } = await pair();
    // Three at each moment, so that the id has to decide between them.
    await sql(
      `insert into public.messages (id, project_id, author_id, body, mentions, created_at, changed_at)
       select gen_random_uuid(), $1, $2, '<@' || $3::text || '> ' || n, array[$3::uuid], t, t
       from generate_series(1, 120) n, lateral (select now() - interval '1 day' + ((n / 3) || ' seconds')::interval as t) x`,
      [project, ravi, asha],
    );
    const order = (await sql<{ id: string }>("select id from public.messages where mentions @> array[$1::uuid] order by created_at, id", [asha])).map(({ id }) => id);
    const ids = ({ mentions }: Page) => mentions.map(({ id }) => id);
    const first = await page(asha);
    expect([ids(first), first.has_more, first.waiting]).toEqual([order.slice(0, 50), true, 120]);
    // The last one shown is done before the next page is asked for.
    expect(await mark(asha, order[49], true)).toBeNull();
    const second = await page(asha, false, first.mentions[49]);
    expect([ids(second), second.has_more, second.waiting]).toEqual([order.slice(50, 100), true, 119]);
    const third = await page(asha, false, second.mentions[49]);
    expect([ids(third), third.has_more]).toEqual([order.slice(100), false]);
    await sql("insert into public.mention_marks (profile_id, message_id, done) select $1, id, true from unnest($2::uuid[]) id on conflict do nothing", [asha, order]);
    const done = await page(asha, true);
    const newest = order.toReversed();
    expect([ids(done), done.has_more, done.waiting]).toEqual([newest.slice(0, 50), true, 0]);
    expect(ids(await page(asha, true, done.mentions[49]))).toEqual(newest.slice(50, 100));
  });

  it("finds mentions by their index", async () => {
    const client = await db.connect();
    try {
      await client.query("begin");
      // The table is small here, so reading all of it would be quicker. This asks whether the index can be used at all.
      await client.query("set local enable_seqscan = off");
      const { rows } = await client.query<{ "QUERY PLAN": string }>("explain select 1 from public.messages m where m.mentions @> array[auth.uid()]");
      expect(rows.map((row) => row["QUERY PLAN"]).join("\n")).toContain("messages_mentions_idx");
      const [{ prosrc }] = (await client.query<{ prosrc: string }>("select prosrc from pg_proc where oid = 'private.my_mentions()'::regprocedure")).rows;
      expect(prosrc).toContain("m.mentions @> array[auth.uid()]");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

describe("who can see and mark", () => {
  it("only the person mentioned: to anyone else, the Owner too, there is no such message", async () => {
    const { asha, ravi } = await pair();
    const viewer = await join("Viewer", project);
    await giveAccess(viewer, project, "manage");
    const id = await send(ravi, `<@${asha}> just you`);
    for (const who of [ravi, viewer, owner]) {
      expect(await mark(who, id, true)).toBe("P0002");
      expect((await all(who)).map(([one]) => one)).not.toContain(id);
    }
    expect(await mark(asha, randomUUID(), true)).toBe("P0002");
    expect(await all(asha)).toEqual([[id, "waiting"]]);
    // The marks of two people mentioned together are their own.
    const both = await send(ravi, `<@${asha}> <@${viewer}> both`);
    expect(await mark(viewer, both, true)).toBeNull();
    expect(await all(asha)).toEqual([[id, "waiting"], [both, "waiting"]]);
  });

  it("nobody who is signed out, waiting for approval or going to the table itself", async () => {
    const { asha, ravi } = await pair();
    const id = await send(ravi, `<@${asha}> hello`);
    const pending = await createAuthUser(uniqueEmail("mentions-pending"));
    expect((await apiClient().rpc("my_mentions")).error).not.toBeNull();
    expect(await mark(undefined, id, true)).not.toBeNull();
    expect((await apiClient(pending).rpc("my_mentions")).error?.code).toBe("42501");
    expect(await mark(pending, id, true)).toBe("P0002");
    await mark(asha, id, true);
    for (const who of [undefined, asha, owner]) {
      const table = apiClient(who).from("mention_marks" as never);
      expect((await table.select("*")).error, "read").not.toBeNull();
      expect((await table.insert({ profile_id: asha, message_id: id, done: false } as never)).error, "add").not.toBeNull();
      expect((await table.delete().eq("message_id" as never, id as never)).error, "delete").not.toBeNull();
    }
    expect(await all(asha)).toEqual([[id, "done"]]);
  });
});

describe("what needs someone", () => {
  it("has one line for all of them, never their text, that can't be hidden; and none of them is news", async () => {
    const { asha, ravi } = await pair();
    const line = async () => (await attention(asha)).todo.filter(({ kind }) => kind === "mentions");
    expect(await line()).toEqual([]);
    const first = await send(ravi, `<@${asha}> secret words`);
    expect(await line()).toMatchObject([{ title: "1 mention to answer", detail: "Latest from Ravi Example in Home record", href: "/messages/mentions", hideable: false }]);
    const priya = await join("Priya Example", project);
    await send(priya, `<@${asha}> secret words too`, { projectId: null });
    const mine = await send(asha, "A question");
    const both = await send(ravi, `<@${asha}> an answer`, { reply: mine });
    const plain = await send(ravi, "Another answer", { reply: mine });
    const now = await attention(asha);
    expect(now.todo.filter(({ kind }) => kind === "mentions")).toMatchObject([{ title: "3 mentions to answer", detail: "Latest from Ravi Example in Home record" }]);
    expect(now.counts).toMatchObject({ mentions: 3, messages: 4 });
    expect(now.news.filter(({ kind }) => kind === "message").map(({ id }) => id)).toEqual([plain]);
    expect(JSON.stringify(now)).not.toContain("secret");
    expect((await apiClient(asha).rpc("hide_todo", { p_key: now.todo.find(({ kind }) => kind === "mentions")!.key })).error?.code).toBe("22023");
    await mark(asha, both, true);
    expect(await line()).toMatchObject([{ title: "2 mentions to answer", detail: "Latest from Priya Example in Everyone" }]);
    // The morning email is made from the same list.
    const [{ todo }] = await sql<{ todo: { kind: string }[] }>(
      "select private.attention_todo(false) as todo from (select set_config('request.jwt.claims', json_build_object('sub', $1::uuid)::text, true)) claims",
      [asha],
    );
    expect(todo.filter(({ kind }) => kind === "mentions")).toHaveLength(1);
    expect(JSON.stringify(todo)).not.toContain("secret");
    expect(first).toBeTruthy();
  });

  it("goes when the person is erased", async () => {
    const ravi = await join("Ravi Example", project);
    const leaver = await join("Tessa Example", project);
    const id = await send(ravi, `<@${leaver}> bye`);
    await mark(leaver, id, true);
    expect((await apiClient(owner).rpc("mark_as_left", { p_employee_id: records["Tessa Example"], p_last_day: addDays(todayIn("Asia/Kolkata"), -1) })).error).toBeNull();
    expect((await apiClient(leaver).rpc("my_mentions")).error?.code).toBe("42501");
    expect((await apiClient(owner).rpc("erase_former_employee", { p_employee_id: records["Tessa Example"], p_confirm: "Tessa Example" })).error).toBeNull();
    expect(await sql("select 1 from public.mention_marks where profile_id = $1", [leaver])).toEqual([]);
  });
});
