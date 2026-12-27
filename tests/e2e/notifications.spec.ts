import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { choose, expectNoSidewaysScroll, openFromAccountMenu, signInAs } from "../helpers/browser-session";
import { addEmployeeRow, addProjectRow } from "../helpers/project-data";
import { apiClient, createAuthUser, sql, uniqueEmail } from "../helpers/database";

// The full browser: the smaller one the other tests run in refuses every notification.
test.use({ channel: "chromium" });

async function makePerson(project: string, name: string) {
  const email = uniqueEmail("push");
  await addEmployeeRow(project, name, { email, start: "2026-01-01" });
  return createAuthUser(email);
}

test("notifications are asked for only by pressing the button, chosen for each channel, and end with signing out", async ({ page, context, baseURL }) => {
  test.setTimeout(60_000);
  const name = `Push ${randomUUID().slice(0, 5)}`;
  const project = await addProjectRow(name);
  const asha = await makePerson(project, "Asha Example");
  await context.grantPermissions(["notifications"], { origin: baseURL });
  // No push service here: the browser's part of subscribing is a stand-in, and nothing is ever sent to the address.
  const endpoint = `https://fcm.googleapis.com/fcm/send/test-${randomUUID()}`;
  await page.addInitScript((address) => {
    const seen = window as unknown as { asked: number };
    seen.asked = 0;
    const ask = Notification.requestPermission.bind(Notification);
    Notification.requestPermission = () => {
      seen.asked += 1;
      return ask();
    };
    let current: object | null = localStorage.getItem("push") ? {} : null;
    const subscription = {
      toJSON: () => ({ endpoint: address, keys: { p256dh: `B${"a".repeat(86)}`, auth: "b".repeat(22) } }),
      unsubscribe: async () => {
        current = null;
        localStorage.removeItem("push");
        return true;
      },
    };
    if (current) current = subscription;
    PushManager.prototype.getSubscription = async () => current as PushSubscription | null;
    PushManager.prototype.subscribe = async () => {
      current = subscription;
      localStorage.setItem("push", "1");
      return subscription as unknown as PushSubscription;
    };
  }, endpoint);
  const saved = () => sql("select 1 from public.push_subscriptions where endpoint = $1 and profile_id = $2", [endpoint, asha]);
  // Signed out, the service worker is still the script and not the sign-in page, or the browser would drop it.
  const script = await page.request.get("/sw.js", { maxRedirects: 0 });
  expect(script.status()).toBe(200);
  expect(script.headers()).toMatchObject({ "content-type": expect.stringContaining("javascript"), "cache-control": "no-cache" });
  const asked = () => page.evaluate(() => (window as unknown as { asked: number }).asked);

  await signInAs(context, asha);
  await page.goto("/messages");
  const turnOn = page.getByRole("button", { name: "Turn on notifications" });
  const turnOff = page.getByRole("button", { name: "Turn off notifications" });
  await expect(turnOn).toBeVisible();
  expect(await asked()).toBe(0);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  await turnOn.click();
  await expect(turnOff).toBeVisible();
  expect(await asked()).toBe(1);
  expect(await saved()).toHaveLength(1);
  await expectNoSidewaysScroll(page);

  await page.getByRole("link", { name: "Choose for each channel" }).click();
  await expect(page).toHaveURL("/settings#message-notifications");
  await expect(turnOff).toBeVisible();
  await choose(page, name, "All messages");
  await expect.poll(() => sql("select choice from public.message_choices where profile_id = $1 and project_id = $2", [asha, project])).toEqual([{ choice: "all" }]);
  await page.reload();
  await expect(page.getByLabel(name, { exact: true })).toHaveText("All messages");
  await expect(page.getByLabel("Everyone", { exact: true })).toHaveText("Mentions and replies");

  await openFromAccountMenu(page, "Sign out");
  await expect(page).toHaveURL("/sign-in");
  expect(await saved()).toHaveLength(0);
  // The browser still has its own part, but signing in again doesn't turn them on without asking.
  await signInAs(context, asha);
  await page.goto("/messages");
  await expect(turnOn).toBeVisible();
});

test("a push shows a notification, or makes the open conversation ask at once", async ({ page, context, baseURL }) => {
  const project = await addProjectRow("Push");
  const [asha, ravi] = [await makePerson(project, "Asha Example"), await makePerson(project, "Ravi Example")];
  await context.grantPermissions(["notifications"], { origin: baseURL });
  await signInAs(context, asha);
  await page.goto("/time");
  const session = await context.newCDPSession(page);
  const found = new Promise<string>((resolve) =>
    session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => registrations[0] && resolve(registrations[0].registrationId)),
  );
  await session.send("ServiceWorker.enable");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  const registrationId = await found;
  const push = (body: string) =>
    session.send("ServiceWorker.deliverPushMessage", {
      origin: baseURL!,
      registrationId,
      data: JSON.stringify({ channel: project, title: "Ravi Example in Push", body, url: `/messages/${project}` }),
    });
  const shown = () =>
    page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(({ title, body }) => `${title}: ${body}`));

  await push("One");
  await expect.poll(shown).toEqual(["Ravi Example in Push: One"]);
  await push("Two");
  await expect.poll(shown).toEqual(["Ravi Example in Push: Two"]);

  await page.goto(`/messages/${project}`);
  await expect(page.getByText("No messages yet.")).toBeVisible();
  await page.evaluate(async () => {
    for (const one of await (await navigator.serviceWorker.ready).getNotifications()) one.close();
  });
  const id = randomUUID();
  expect((await apiClient(ravi).rpc("send_message", { p_id: id, p_body: "Straight away", p_project_id: project })).error).toBeNull();
  const asks = page.waitForRequest((request) => request.url().includes("since="), { timeout: 3000 });
  await push("Straight away");
  await asks;
  await expect(page.getByRole("log")).toContainText("Straight away");
  expect(await shown()).toEqual([]);
});
