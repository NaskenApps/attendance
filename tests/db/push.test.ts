import { randomBytes, randomUUID } from "node:crypto";
import { generateRequestDetails, sendNotification } from "web-push";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, todayIn } from "@/lib/dates";
import { pushMessage } from "@/lib/push";
import { makePushKeys } from "../helpers/push-keys";
import { addEmployeeRow, addProjectRow, giveAccess } from "../helpers/project-data";
import { apiClient, createAuthUser, createUserWithRole, db, ensureSuperAdmin, sql, stack, uniqueEmail } from "../helpers/database";

// Everything but the sending itself is the real library.
vi.mock("web-push", async (original) => ({ ...(await original<typeof import("web-push")>()), sendNotification: vi.fn(async () => ({ statusCode: 201 })) }));

const today = todayIn("Asia/Kolkata");
// Real keys, as a browser makes them, so that the library can encrypt with them.
const p256dh = makePushKeys().VAPID_PUBLIC_KEY;
const auth = randomBytes(16).toString("base64url");
let project: string;
let other: string;
let owner: string;
let sender: string;

const address = (host = "fcm.googleapis.com") => `https://${host}/fcm/send/${randomUUID()}`;

/** Someone signed in to a browser. */
async function browserOf(who: string) {
  const [{ id }] = await sql<{ id: string }>(
    `insert into login.session (token, "userId", "expiresAt", "updatedAt") values ($1, $2, now() + interval '1 day', now()) returning id`,
    [randomUUID(), who],
  );
  return { session: id, api: apiClient(who, { session_id: id }) };
}
async function turnOn(who: string, endpoint = address()) {
  const browser = await browserOf(who);
  const { error } = await browser.api.rpc("save_push_subscription", { p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth });
  expect(error).toBeNull();
  return { ...browser, endpoint };
}
async function join(name: string, projectId = project) {
  const email = uniqueEmail("push");
  const record = await addEmployeeRow(projectId, name, { email, start: "2026-01-01" });
  return { record, id: await createAuthUser(email) };
}
const choose = async (who: string, projectId: string | null, choice: string) =>
  expect((await apiClient(who).rpc("set_message_choice", { p_project_id: projectId ?? undefined, p_choice: choice })).error).toBeNull();
async function send(who: string, projectId: string | null, body: string, reply?: string) {
  const id = randomUUID();
  const { error } = await apiClient(who).rpc("send_message", { p_id: id, p_body: body, p_project_id: projectId ?? undefined, p_reply_to: reply });
  expect(error).toBeNull();
  return id;
}
/** Sends the notifications for a message, and says which browsers got one. */
async function notified(message: string) {
  vi.mocked(sendNotification).mockClear();
  await pushMessage(message);
  return vi.mocked(sendNotification).mock.calls.map(([to]) => to.endpoint).sort();
}
const left = async (endpoint: string) => (await sql("select 1 from public.push_subscriptions where endpoint = $1", [endpoint])).length;

beforeAll(async () => {
  for (const [name, value] of Object.entries({ ...stack.env, ...makePushKeys() })) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  project = await addProjectRow("Push A");
  other = await addProjectRow("Push B");
  owner = await ensureSuperAdmin();
});
beforeEach(async () => {
  // Each test has its own people, and hears from nobody else's browsers.
  await sql("delete from public.push_subscriptions");
  sender = (await join("Sam Example")).id;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await sql("delete from public.push_subscriptions");
  await db.end();
});

describe("who is notified", () => {
  it("by default, those mentioned or replied to, with the sender, the channel and the start of the text", async () => {
    const [asha, ravi] = [await join("Asha Example"), await join("Ravi Example")];
    const [ashas, ravis] = [await turnOn(asha.id), await turnOn(ravi.id)];
    const senders = await turnOn(sender);
    expect(await notified(await send(sender, project, "Hello all"))).toEqual([]);

    const mention = await send(sender, project, `<@${asha.id}> <@${sender}>\n${"long ".repeat(60)}`);
    expect(await notified(mention)).toEqual([ashas.endpoint]);
    const [, payload, options] = vi.mocked(sendNotification).mock.calls[0];
    const news = JSON.parse(payload as string);
    expect(news).toMatchObject({ channel: project, title: "Sam Example in Push A", url: `/messages/${project}?m=${mention}` });
    expect(news.body).toHaveLength(100);
    expect(news.body.startsWith("@Asha Example @Sam Example long long")).toBe(true);
    expect(options?.topic).toBe(project.replaceAll("-", ""));
    // The library accepts all of it: it checks, encrypts and signs, and only doesn't send.
    const [to] = vi.mocked(sendNotification).mock.calls[0];
    const request = generateRequestDetails(to, payload as string, options);
    expect(request).toMatchObject({ method: "POST", endpoint: ashas.endpoint, headers: { TTL: 86_400, Topic: options?.topic } });
    expect(String(request.headers.Authorization)).toMatch(/^vapid t=/);
    expect(request.body.toString()).not.toContain("Asha");

    const question = await send(ravi.id, project, "Who has the key?");
    await notified(question);
    expect(await notified(await send(sender, project, "I do", question))).toEqual([ravis.endpoint]);
    expect(await left(senders.endpoint)).toBe(1);
  });

  it("as each person chose for each channel, and never about their own message", async () => {
    const [all, off, plain] = await Promise.all(["All Example", "Off Example", "Plain Example"].map((name) => join(name)));
    const [alls] = [await turnOn(all.id), await turnOn(off.id), await turnOn(plain.id), await turnOn(sender)];
    const second = await turnOn(all.id);
    await choose(all.id, project, "all");
    await choose(off.id, project, "off");
    await choose(sender, project, "all");
    const both = [alls.endpoint, second.endpoint].sort();
    expect(await notified(await send(sender, project, "Hello"))).toEqual(both);
    expect(await notified(await send(sender, project, `<@${off.id}>`))).toEqual(both);
    // The choice is for that channel only.
    expect(await notified(await send(sender, null, "Hello"))).toEqual([]);
    expect(await notified(await send(sender, null, `<@${off.id}>`))).toHaveLength(1);

    await choose(all.id, project, "mentions");
    expect(await notified(await send(sender, project, "Hello"))).toEqual([]);
    const listed = (await apiClient(off.id).rpc("my_channels")).data as { project_id: string | null; choice: string }[];
    expect(listed.map(({ project_id, choice }) => [project_id, choice])).toEqual([[null, "mentions"], [project, "off"]]);
    expect((await apiClient(off.id).rpc("set_message_choice", { p_project_id: other, p_choice: "all" })).error?.code).toBe("42501");
    expect((await apiClient(off.id).rpc("set_message_choice", { p_project_id: project, p_choice: "some" })).error?.code).toBe("22023");
  });

  it("once for each message, not again for an old one, and not for a deleted one", async () => {
    const asha = await join("Asha Example");
    await turnOn(asha.id);
    const message = await send(sender, project, `<@${asha.id}>`);
    expect(await notified(message)).toHaveLength(1);
    expect(await notified(message)).toEqual([]);
    const deleted = await send(sender, project, `<@${asha.id}>`);
    await apiClient(sender).rpc("delete_message", { p_id: deleted });
    expect(await notified(deleted)).toEqual([]);
    const old = await send(sender, project, `<@${asha.id}>`);
    await sql("update public.messages set created_at = now() - interval '11 minutes' where id = $1", [old]);
    expect(await notified(old)).toEqual([]);
  });
});

describe("someone without access hears nothing", () => {
  it("after moving to another project, though they still hear from Everyone", async () => {
    const asha = await join("Asha Example");
    const ashas = await turnOn(asha.id);
    await choose(asha.id, project, "all");
    await choose(asha.id, null, "all");
    const before = await send(sender, project, `<@${asha.id}>`);
    expect((await apiClient(owner).rpc("move_employee", { p_employee_id: asha.record, p_project_id: other, p_date: today })).error).toBeNull();
    // Sent before the move, and pushed after it.
    expect(await notified(before)).toEqual([]);
    expect(await notified(await send(sender, project, "Hello"))).toEqual([]);
    expect(await notified(await send(sender, null, "Hello"))).toEqual([ashas.endpoint]);
  });

  it("a manager whose access was taken away, and a tech lead who only views the project", async () => {
    const manager = await createUserWithRole("admin");
    await giveAccess(manager, project);
    const lead = await join("Lead Example", other);
    await giveAccess(lead.id, project, "view");
    const managers = await turnOn(manager);
    await turnOn(lead.id);
    await choose(manager, project, "all");
    await sql("insert into public.message_choices (profile_id, project_id, choice) values ($1, $2, 'all')", [lead.id, project]);
    expect(await notified(await send(sender, project, "Hello"))).toEqual([managers.endpoint]);
    await sql("delete from public.project_access where profile_id = $1", [manager]);
    expect(await notified(await send(sender, project, "Hello"))).toEqual([]);
  });

  it("a leaver, whose browsers are forgotten, as when they are erased or revoked", async () => {
    const [asha, ravi] = [await join("Asha Example"), await join("Ravi Example")];
    const [ashas, ravis] = [await turnOn(asha.id), await turnOn(ravi.id)];
    const message = await send(sender, project, `<@${asha.id}> <@${ravi.id}>`);
    expect((await apiClient(owner).rpc("mark_as_left", { p_employee_id: asha.record, p_last_day: addDays(today, -1) })).error).toBeNull();
    expect(await left(ashas.endpoint)).toBe(0);
    expect(await notified(message)).toEqual([ravis.endpoint]);

    // The last working day passes without a change to the record: nothing is sent, and the daily job forgets the browser.
    const later = await send(sender, project, `<@${ravi.id}>`);
    await sql("begin; set local session_replication_role = replica; update public.employees set left_on = current_date - 3 where id = '" + ravi.record + "'; commit");
    expect(await left(ravis.endpoint)).toBe(1);
    expect(await notified(later)).toEqual([]);
    await sql("select public.finish_leavers()");
    expect(await left(ravis.endpoint)).toBe(0);

    const manager = await createUserWithRole("admin");
    const managers = await turnOn(manager);
    await sql("update public.profiles set role = 'revoked' where id = $1", [manager]);
    expect(await left(managers.endpoint)).toBe(0);
  });

  it("a manager whose last day is over", async () => {
    const manager = await createUserWithRole("admin");
    const managers = await turnOn(manager);
    await sql("begin; set local session_replication_role = replica; update public.profiles set left_on = current_date - 3 where id = '" + manager + "'; commit");
    expect(await notified(await send(sender, null, `<@${manager}>`))).toEqual([]);
    await sql("select public.finish_leavers()");
    expect(await left(managers.endpoint)).toBe(0);
  });

  it("a browser that signed out, or whose sign-in ended", async () => {
    const asha = await join("Asha Example");
    const [one, two] = [await turnOn(asha.id), await turnOn(asha.id)];
    await sql("delete from login.session where id = $1", [one.session]);
    expect(await left(one.endpoint)).toBe(0);
    expect(await notified(await send(sender, project, `<@${asha.id}>`))).toEqual([two.endpoint]);
    await sql(`update login.session set "expiresAt" = now() where id = $1`, [two.session]);
    expect(await notified(await send(sender, project, `<@${asha.id}>`))).toEqual([]);
  });
});

describe("where notifications may be sent", () => {
  it("only to the known push services, over https", async () => {
    const { api } = await browserOf(sender);
    const save = async (endpoint: string, keys = { p_p256dh: p256dh, p_auth: auth }) => (await api.rpc("save_push_subscription", { p_endpoint: endpoint, ...keys })).error?.code;
    for (const host of ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns2-pn1p.notify.windows.com"]) expect(await save(address(host)), host).toBeUndefined();
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://example.com/fcm/send/x",
      "https://fcm.googleapis.com.example.com/x",
      "https://fcm.googleapis.com@example.com/x",
      "https://example.com/https://fcm.googleapis.com/x",
      "https://example.com#.push.apple.com/x",
      "https://user:word@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://storage.googleapis.com/x",
      "https://evilpush.apple.com/x",
      "https://xnotify.windows.com/x",
      "https://127.0.0.1/x",
      "https://fcm.googleapis.com/x\nhost: y",
      "https://fcm.googleapis.com",
      "",
    ]) expect(await save(bad), bad).toBe("22023");
    expect(await save(address(), { p_p256dh: "short", p_auth: auth })).toBe("22023");
    expect(await save(address(), { p_p256dh: p256dh, p_auth: "short" })).toBe("22023");
    // One for each browser: the last one stands.
    expect(await sql("select 1 from public.push_subscriptions where profile_id = $1", [sender])).toHaveLength(1);
  });

  it("only the server reads them, and a browser needs its own sign-in", async () => {
    const { api, endpoint } = await turnOn(sender);
    for (const who of [api, apiClient(owner), apiClient()]) {
      expect((await who.from("push_subscriptions").select()).error).not.toBeNull();
      expect((await who.from("message_choices").select()).error).not.toBeNull();
      expect((await who.rpc("claim_message_push", { p_message_id: randomUUID() })).error).not.toBeNull();
      expect((await who.rpc("drop_push_subscription", { p_endpoint: endpoint })).error).not.toBeNull();
    }
    const asha = await join("Asha Example");
    const { session } = await browserOf(asha.id);
    const save = (who: string, claims?: Record<string, string>) => apiClient(who, claims).rpc("save_push_subscription", { p_endpoint: address(), p_p256dh: p256dh, p_auth: auth });
    expect((await save(sender)).error?.code).toBe("42501");
    // Someone else's session.
    expect((await save(sender, { session_id: session })).error?.code).toBe("42501");
    const pending = await createUserWithRole("pending");
    expect((await save(pending, { session_id: (await browserOf(pending)).session })).error?.code).toBe("42501");
  });

  it("a shared browser goes to whoever turned them on last, and can be turned off", async () => {
    const asha = await join("Asha Example");
    const { endpoint } = await turnOn(sender);
    const { api } = await turnOn(asha.id, endpoint);
    expect(await sql("select profile_id from public.push_subscriptions where endpoint = $1", [endpoint])).toEqual([{ profile_id: asha.id }]);
    expect((await api.rpc("has_push_subscription")).data).toBe(true);
    expect((await api.rpc("remove_push_subscription")).error).toBeNull();
    expect((await api.rpc("has_push_subscription")).data).toBe(false);
    expect(await left(endpoint)).toBe(0);
  });
});

describe("sending", () => {
  it("forgets a browser the push service says is gone, and keeps one that failed for another reason", async () => {
    const people = await Promise.all(["A Example", "B Example", "C Example", "D Example"].map((name) => join(name)));
    const browsers = [];
    for (const { id } of people) browsers.push(await turnOn(id));
    const answers: Record<string, unknown> = { [browsers[0].endpoint]: { statusCode: 410 }, [browsers[1].endpoint]: { statusCode: 404 }, [browsers[2].endpoint]: { statusCode: 500 } };
    vi.mocked(sendNotification).mockImplementation(async (to) => {
      if (answers[to.endpoint]) throw Object.assign(new Error("refused"), answers[to.endpoint]);
      return { statusCode: 201, body: "", headers: {} };
    });
    const message = await send(sender, project, people.map(({ id }) => `<@${id}>`).join(" "));
    expect(await notified(message)).toHaveLength(4);
    expect(await Promise.all(browsers.map(({ endpoint }) => left(endpoint)))).toEqual([0, 0, 1, 1]);
    expect(vi.mocked(console.error).mock.calls.flat().join()).not.toContain("https://");
  });

  it("does nothing, and says nothing, without the keys", async () => {
    const asha = await join("Asha Example");
    await turnOn(asha.id);
    const message = await send(sender, project, `<@${asha.id}>`);
    for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) {
      const value = process.env[name]!;
      vi.stubEnv(name, "");
      expect(await notified(message)).toEqual([]);
      vi.stubEnv(name, value);
    }
    expect(await notified(message)).toHaveLength(1);
  });
});
