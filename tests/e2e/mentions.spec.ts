import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectNoSidewaysScroll, signInAs } from "../helpers/browser-session";
import { addEmployeeRow, addProjectRow } from "../helpers/project-data";
import { apiClient, createAuthUser, sql, uniqueEmail } from "../helpers/database";

const devices = { "a phone": {}, "a computer": { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false } };

/** A project with a person for each name. */
async function makeTeam<Name extends string>(...names: Name[]) {
  const name = `Team ${randomUUID().slice(0, 5)}`;
  const project = await addProjectRow(name);
  const ids = {} as Record<Name, string>;
  for (const person of names) {
    const email = uniqueEmail("mentions");
    await addEmployeeRow(project, person, { email, start: "2026-01-01" });
    ids[person] = await createAuthUser(email);
    await apiClient(ids[person]).rpc("my_attention", { p_github: false });
  }
  return { name, project, ids };
}
async function openAs(browser: Browser, who: string, address: string, options = {}) {
  const context = await browser.newContext(options);
  await signInAs(context, who);
  const page = await context.newPage();
  await page.goto(address);
  return page;
}
const sendAs = async (who: string, project: string, body: string) => {
  const { data, error } = await apiClient(who).rpc("send_message", { p_id: randomUUID(), p_project_id: project, p_body: body });
  expect(error).toBeNull();
  return (data as { id: string }).id;
};
const log = (page: Page) => page.getByRole("log");
const row = (page: Page, id: string) => page.locator(`[data-mention="${id}"]`);
const view = (page: Page, name: "Waiting" | "Done") => page.getByRole("navigation", { name: "Mentions to show" }).getByRole("link", { name });
const hasRead = async (who: string) => (await sql("select 1 from public.message_reads where profile_id = $1", [who])).length > 0;
const bodies = async (project: string, who: string) =>
  (await sql<{ body: string }>("select body from public.messages where project_id = $1 and author_id = $2 order by created_at", [project, who])).map(({ body }) => body);

for (const [device, options] of Object.entries(devices)) {
  test(`on ${device}, a typed name reaches the person, waits after the channel is read, and is answered from Mentions`, async ({ browser }) => {
    test.setTimeout(60_000);
    const { name, project, ids } = await makeTeam("Asha Example", "Ravi Sample");
    const [asha, ravi] = [ids["Asha Example"], ids["Ravi Sample"]];
    const writer = await openAs(browser, ravi, `/messages/${project}`, options);
    // Again if it was typed before the page's code had loaded.
    await expect(async () => {
      await writer.getByLabel(/^Message to /).fill("");
      await writer.getByLabel(/^Message to /).pressSequentially("@asha can you check **this**? Not asha@example.com");
      await expect(writer.getByRole("button", { name: "Send" })).toBeEnabled({ timeout: 500 });
    }).toPass();
    await writer.getByRole("button", { name: "Send" }).click();
    await expect(log(writer)).toContainText("@Asha Example can you check this?");
    await expect.poll(() => bodies(project, ravi)).toEqual([`<@${asha}> can you check **this**? Not asha@example.com`]);
    // To the writer it is someone else's name.
    await expect(log(writer).locator("mark")).toHaveCount(0);
    const [{ id }] = await sql<{ id: string }>("select id from public.messages where project_id = $1", [project]);

    const page = await openAs(browser, asha, "/messages", options);
    const channels = page.getByRole("navigation", { name: "Channels" });
    await expect(channels.getByRole("link").first()).toHaveText("Mentions1 waiting");
    await channels.getByRole("link", { name }).click();
    await expect(log(page).locator("mark")).toHaveText("@Asha Example");
    await page.keyboard.press("Shift");
    await expect.poll(() => hasRead(asha), { timeout: 10_000 }).toBe(true);

    // Read, and still waiting: under To do, not New for you.
    await page.goto("/messages");
    await page.getByRole("button", { name: /^Needs your attention/ }).click();
    await expect(page.getByRole("region", { name: "New for you" })).toContainText("Nothing new.");
    const line = page.getByRole("region", { name: "To do" }).getByRole("listitem").filter({ hasText: "1 mention to answer" });
    await expect(line).toContainText(`Latest from Ravi Sample in ${name}`);
    await expect(line.getByRole("button")).toHaveCount(0);
    const asked: string[] = [];
    page.on("request", (request) => request.url().endsWith("/people") && asked.push(request.url()));
    await line.getByRole("link").click();
    await expect(page).toHaveURL("/messages/mentions");
    const list = page.getByRole("navigation", { name: "Channels" });
    if (device === "a phone") await expect(list).toBeHidden();
    else await expect(list.getByRole("link", { name: "Mentions" })).toHaveAttribute("aria-current", "page");
    await expect(row(page, id)).toContainText(`Ravi Sample`);
    await expect(row(page, id)).toContainText(`in ${name}`);
    await expect(row(page, id).locator("strong")).toHaveText("this");
    await expectNoSidewaysScroll(page);
    expect(asked).toEqual([]);

    await row(page, id).getByRole("button", { name: "Reply to Ravi Sample" }).click();
    await expect(row(page, id)).toContainText("Everyone in this channel can read this, including its managers and the Owner.");
    const answer = page.getByLabel(`Reply to Ravi Sample in ${name}`);
    await expect(answer).toBeFocused();
    await answer.pressSequentially("Yes @RAVI, today");
    await expectNoSidewaysScroll(page);
    await row(page, id).getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Reply sent." })).toHaveCount(1);
    expect(asked).toHaveLength(1);
    await expect(page.getByText("No mentions waiting for you.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Mentions", level: 1 })).toBeFocused();
    if (device === "a computer") await expect(list.getByRole("link", { name: "Mentions" })).toHaveText("Mentions");
    const reply = log(writer).locator("[data-message]").last();
    await writer.keyboard.press("Shift");
    await expect(reply).toContainText("Yes @Ravi Sample, today", { timeout: 10_000 });
    await expect(reply).toContainText("In answer to Ravi Sample");

    await view(page, "Done").click();
    await expect(row(page, id)).toContainText("You answered this.");
    await row(page, id).getByRole("link", { name: "Open in channel" }).click();
    await expect(page).toHaveURL(`/messages/${project}?m=${id}`);
    await expect(log(page)).toContainText("Yes @Ravi Sample, today");
  });

  test(`on ${device}, Done, Undo and Move back, without marking the channel as read`, async ({ browser }) => {
    const { project, ids } = await makeTeam("Asha Example", "Ravi Sample");
    const [asha, ravi] = [ids["Asha Example"], ids["Ravi Sample"]];
    const [first, second] = [await sendAs(ravi, project, `<@${asha}> first`), await sendAs(ravi, project, `<@${asha}> second`)];
    const page = await openAs(browser, asha, "/messages/mentions", options);
    const rows = page.locator("[data-mention]");
    await expect(rows).toHaveText([/first/, /second/]);
    await row(page, first).getByRole("button", { name: "Done" }).click();
    await expect(rows).toHaveText([/second/]);
    await expect(row(page, second)).toBeFocused();
    await expect(page.getByRole("status").filter({ hasText: "Marked as done." })).toHaveCount(1);
    // The button is just before the row that has the focus.
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveText([/first/, /second/]);
    await expect(row(page, first)).toBeFocused();

    await row(page, first).getByRole("button", { name: "Done" }).click();
    await expect(rows).toHaveText([/second/]);
    await row(page, second).getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("No mentions waiting for you.")).toBeVisible();
    await view(page, "Done").click();
    // The newest first.
    await expect(rows).toHaveText([/second[^]*You marked this as done/, /first/]);
    await row(page, first).getByRole("button", { name: "Move back to Waiting" }).click();
    await expect(rows).toHaveText([/second/]);
    // One that was answered goes back too.
    await apiClient(asha).rpc("mark_mention", { p_message_id: second, p_done: false });
    expect((await apiClient(asha).rpc("send_message", { p_id: randomUUID(), p_body: "Yes", p_project_id: project, p_reply_to: second })).error).toBeNull();
    await page.reload();
    await expect(row(page, second)).toContainText("You answered this.");
    await row(page, second).getByRole("button", { name: "Move back to Waiting" }).click();
    await expect(page.getByText("Nothing here yet.")).toBeVisible();
    await view(page, "Waiting").click();
    await expect(rows).toHaveText([/first/, /second/]);
    expect(await hasRead(asha)).toBe(false);
    await expectNoSidewaysScroll(page);
  });

  test(`on ${device}, a name that fits two people is asked about before anything is sent`, async ({ browser }) => {
    test.setTimeout(60_000);
    const { project, ids } = await makeTeam("Omar Sample", "Sandesh Example", "Sandesh Sample");
    const omar = ids["Omar Sample"];
    const page = await openAs(browser, omar, `/messages/${project}`, options);
    const box = page.getByLabel(/^Message to /);
    const question = page.getByRole("group", { name: "Who do you mean by @sandesh?" });
    const pick = async (name: string) => {
      const button = question.getByRole("button", { name });
      if (device === "a phone") await button.tap();
      else {
        while (!(await button.evaluate((element) => element === document.activeElement))) await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
      }
    };
    await box.fill("@sandesh can you check?");
    await box.press("Enter");
    await expect(question.getByRole("button")).toHaveText(["Sandesh Example", "Sandesh Sample", "Nobody, send it as text"]);
    await expect(question.getByRole("button").first()).toBeFocused();
    await expectNoSidewaysScroll(page);
    // Back to the text, which is still there, and nothing was sent.
    await page.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("@sandesh can you check?");
    expect(await bodies(project, omar)).toEqual([]);
    await box.press("Enter");
    await pick("Sandesh Sample");
    await expect(log(page)).toContainText("@Sandesh Sample can you check?");
    await expect(box).toHaveValue("");
    await expect(box).toBeFocused();
    await box.fill("Written by @sandesh, not to them");
    await box.press("Enter");
    await pick("Nobody, send it as text");
    await expect(log(page)).toContainText("Written by @sandesh, not to them");
    await expect.poll(() => bodies(project, omar)).toEqual([`<@${ids["Sandesh Sample"]}> can you check?`, "Written by @sandesh, not to them"]);

    // The same when a message is changed. One chosen before isn't asked about again.
    await log(page).getByRole("button", { name: /^More for your message: @Sandesh Sample/ }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const change = page.getByLabel("Change your message");
    await change.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));
    await change.pressSequentially(" Or @sandesh?");
    await page.getByRole("button", { name: "Save" }).click();
    await pick("Sandesh Example");
    await expect.poll(async () => (await bodies(project, omar))[0]).toBe(`<@${ids["Sandesh Sample"]}> can you check? Or <@${ids["Sandesh Example"]}>?`);
  });
}

test("an answer that isn't sent keeps its text and is sent once, and coming back to the tab asks at most every 30 seconds", async ({ browser }) => {
  const { name, project, ids } = await makeTeam("Asha Example", "Ravi Sample");
  const [asha, ravi] = [ids["Asha Example"], ids["Ravi Sample"]];
  const id = await sendAs(ravi, project, `<@${asha}> when?`);
  const page = await openAs(browser, asha, "/messages/mentions");
  // The server saves it, and the answer is lost on the way back.
  await page.route(`**/messages/${project}/messages`, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await row(page, id).getByRole("button", { name: "Reply" }).click();
  const answer = page.getByLabel(`Reply to Ravi Sample in ${name}`);
  await answer.fill("Monday");
  // Not before the people in the channel are here, because a typed name couldn't be worked out.
  await expect(row(page, id).getByRole("button", { name: "Send" })).toBeEnabled();
  await answer.press("Enter");
  await expect(row(page, id).getByRole("alert")).toContainText("Not sent. Your text is still here.");
  await expect(answer).toHaveValue("Monday");

  // Loading again meanwhile: the mention is answered now, but its row and the text stay.
  const lists: string[] = [];
  page.on("request", (request) => request.url().includes("/mentions/list") && lists.push(request.url()));
  const comeBack = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const later = (seconds: number) => page.evaluate((ms) => { const now = Date.now; Date.now = () => now() + ms; }, seconds * 1000);
  await comeBack();
  await page.waitForTimeout(300);
  expect(lists).toHaveLength(0);
  await later(31);
  const loaded = page.waitForResponse(/mentions\/list/);
  await comeBack();
  await loaded;
  await comeBack();
  await page.waitForTimeout(300);
  expect(lists).toHaveLength(1);
  await expect(answer).toHaveValue("Monday");

  // Changed before trying again: still one message, with the later text.
  await page.unroute(`**/messages/${project}/messages`);
  await answer.fill("Tuesday");
  await row(page, id).getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No mentions waiting for you.")).toBeVisible();
  expect(await bodies(project, asha)).toEqual(["Tuesday"]);
});

test("shows 50 at a time, and keeps what was loaded after an action", async ({ browser }) => {
  const { project, ids } = await makeTeam("Asha Example", "Ravi Sample");
  const [asha, ravi] = [ids["Asha Example"], ids["Ravi Sample"]];
  await sql(
    `insert into public.messages (id, project_id, author_id, body, mentions, created_at)
     select gen_random_uuid(), $1, $2, 'Number ' || n || '.', array[$3::uuid], now() - interval '1 day' + (n || ' minutes')::interval from generate_series(1, 60) n`,
    [project, ravi, asha],
  );
  const page = await openAs(browser, asha, "/messages/mentions");
  const rows = page.locator("[data-mention]");
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText("Number 1.");
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(60);
  await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
  const reloaded = page.waitForResponse((response) => response.url().includes("after="));
  await rows.first().getByRole("button", { name: "Done" }).click();
  await reloaded;
  await expect(rows).toHaveCount(59);
  await expect(rows.last()).toContainText("Number 60.");
});
