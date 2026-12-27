import { expect, test, type Browser, type Page } from "@playwright/test";
import { choose, expectNoSidewaysScroll, openMenu, signInAs } from "../helpers/browser-session";
import { addEmployeeRow, addProjectRow, giveAccess } from "../helpers/project-data";
import { apiClient, createAuthUser, createUserWithRole, sql, uniqueEmail } from "../helpers/database";

const named = (first: string) => `${first} ${Math.random().toString(36).slice(2, 7)}`;
const desktop = { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };

async function makeTeam() {
  const name = named("Chat");
  const project = await addProjectRow(name);
  const join = async (person: string) => {
    const email = uniqueEmail("chat");
    await addEmployeeRow(project, person, { email, start: "2026-01-01" });
    const id = await createAuthUser(email);
    // Unread counts start when someone first loads them.
    await apiClient(id).rpc("my_attention", { p_github: false });
    return id;
  };
  const names = { priya: named("Priya"), ravi: named("Ravi") };
  return { name, project, names, priya: await join(names.priya), ravi: await join(names.ravi) };
}

async function openAs(browser: Browser, who: string, address: string, options = {}) {
  const context = await browser.newContext(options);
  await signInAs(context, who);
  const page = await context.newPage();
  await page.goto(address);
  return page;
}
const log = (page: Page) => page.getByRole("log");
const box = (page: Page) => page.getByLabel(/^Message to /);
async function write(page: Page, text: string) {
  await box(page).fill(text);
  await box(page).press("Enter");
}
const sendAs = async (who: string, project: string, body: string, reply?: string) => {
  const { data, error } = await apiClient(who).rpc("send_message", { p_id: crypto.randomUUID(), p_project_id: project, p_body: body, p_reply_to: reply });
  expect(error).toBeNull();
  return (data as { id: string }).id;
};

test("two people see each other's messages, edits and deletions without reloading", async ({ browser }) => {
  const { project, name, names, priya, ravi } = await makeTeam();
  const one = await openAs(browser, priya, "/messages", desktop);
  await one.getByRole("navigation", { name: "Channels" }).getByRole("link", { name }).click();
  await expect(one).toHaveURL(`/messages/${project}`);
  await expect(one.getByText("Everyone in this channel can read this, including its managers and the Owner.")).toBeVisible();
  const two = await openAs(browser, ravi, `/messages/${project}`);

  await write(one, "Is the hall booked?");
  await expect(log(one)).toContainText("Is the hall booked?");
  await expect(log(two)).toContainText("Is the hall booked?", { timeout: 10_000 });
  await expect(log(two)).toContainText(names.priya);

  // Shift and Enter makes a line, and @ offers the people here.
  await box(two).pressSequentially("Yes @Pri");
  await two.getByRole("option", { name: names.priya }).tap();
  await box(two).pressSequentially("until six");
  await box(two).press("Shift+Enter");
  await box(two).pressSequentially("**Main** hall");
  await box(two).press("Enter");
  const answer = log(one).locator("[data-message]").last();
  await expect(answer).toContainText(`Yes @${names.priya} until six\nMain hall`, { timeout: 10_000, useInnerText: true });
  await expect(answer.locator("strong")).toHaveText("Main");
  const [{ body }] = await sql<{ body: string }>("select body from public.messages where project_id = $1 and author_id = $2", [project, ravi]);
  expect(body).toBe(`Yes <@${priya}> until six\n**Main** hall`);

  await log(one).getByRole("button", { name: /^More for your message/ }).click();
  await one.getByRole("menuitem", { name: "Edit" }).click();
  await one.getByLabel("Change your message").fill("Is the big hall booked?");
  await one.getByLabel("Change your message").press("Enter");
  await expect(log(two)).toContainText("Is the big hall booked?", { timeout: 10_000 });
  await expect(log(two)).toContainText("edited");

  await log(one).getByRole("button", { name: /^More for your message/ }).click();
  await one.getByRole("menuitem", { name: "Delete" }).click();
  await one.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(log(two)).toContainText("Message deleted", { timeout: 10_000 });
  await expect(log(two)).not.toContainText("big hall");
  await expectNoSidewaysScroll(two);
  await expectNoSidewaysScroll(one);
});

test("unread messages are counted, mentions and replies are news, and reading clears both", async ({ page, context }) => {
  const { project, name, names, priya, ravi } = await makeTeam();
  const question = await sendAs(ravi, project, "Who has the key?");
  await sendAs(priya, project, "I do", question);
  for (let index = 0; index < 30; index += 1) {
    await sql(
      "insert into public.messages (id, project_id, author_id, body, created_at) values (gen_random_uuid(), $1, $2, $3, clock_timestamp())",
      [project, priya, `Line ${index}`],
    );
  }
  await signInAs(context, ravi);
  await page.goto("/time");
  const menu = await openMenu(page);
  await expect(menu.getByRole("link", { name: /^Messages/ })).toHaveText(/31 unread/);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Needs your attention/ }).click();
  const news = page.getByRole("region", { name: "New for you" });
  await expect(news).toContainText(`${names.priya} replied to your message`);
  await expect(news).not.toContainText("Line 1");
  await page.keyboard.press("Escape");

  // A phone shows the list first, then the conversation, at the first unread message.
  await page.goto("/messages");
  const channel = page.getByRole("navigation", { name: "Channels" }).getByRole("link", { name });
  await expect(channel).toHaveText(/31 unread/);
  await channel.click();
  await expect(log(page).getByText("New", { exact: true })).toBeInViewport();
  await expect(page.getByRole("navigation", { name: "Channels" })).toBeHidden();
  await expectNoSidewaysScroll(page);
  // Reading on to the end: the last few load as the end comes near.
  const unread = async () => ((await apiClient(ravi).rpc("my_attention", { p_github: false })).data as { counts: { messages: number } }).counts.messages;
  await expect(async () => {
    await log(page).evaluate((element) => (element.scrollTop = element.scrollHeight));
    await page.keyboard.press("Shift");
    await page.waitForTimeout(1000);
    expect(await unread()).toBe(0);
  }).toPass({ timeout: 20_000 });
  expect(await sql("select 1 from public.message_reads where profile_id = $1", [ravi])).toHaveLength(1);
  await page.goto("/time");
  await expect((await openMenu(page)).getByRole("link", { name: /^Messages/ })).toHaveText("Messages");
});

test("a message that wasn't answered can be sent again without a second copy", async ({ page, context }) => {
  const { project, priya } = await makeTeam();
  await signInAs(context, priya);
  await page.goto(`/messages/${project}`);
  const count = async (text: string) => (await sql("select 1 from public.messages where project_id = $1 and body = $2", [project, text])).length;
  // The server saves it, and the answer is lost on the way back. Checks are held too, or they would find it first.
  let lose = true;
  await page.route(`**/messages/${project}/messages**`, async (route) => {
    if (!lose) return route.continue();
    if (route.request().method() === "POST") await route.fetch();
    await route.abort();
  });
  await write(page, "Only once");
  await expect(log(page).getByRole("alert")).toContainText("Not sent.");
  expect(await count("Only once")).toBe(1);
  lose = false;
  await log(page).getByRole("button", { name: "Try again" }).click();
  await expect(log(page).getByRole("alert")).toBeHidden();
  await expect(log(page).getByText("Only once")).toHaveCount(1);
  expect(await count("Only once")).toBe(1);

  // One that never reached the server.
  lose = true;
  await page.unroute(`**/messages/${project}/messages**`);
  await page.route(`**/messages/${project}/messages**`, (route) => (lose ? route.abort() : route.continue()));
  await write(page, "Later");
  await expect(log(page).getByRole("alert")).toContainText("Not sent.");
  expect(await count("Later")).toBe(0);
  lose = false;
  await log(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => count("Later")).toBe(1);
  await expect(log(page).getByText("Later")).toHaveCount(1);
});

test("a message becomes a work item with its text and a link back, except in Everyone", async ({ page, context }) => {
  const { project, names, priya, ravi } = await makeTeam();
  const message = await sendAs(ravi, project, `Book the hall\nfor <@${priya}>`);
  await signInAs(context, priya);
  await page.goto(`/messages/${project}`);
  await log(page).getByRole("button", { name: /^More for/ }).click();
  await page.getByRole("menuitem", { name: "Make a work item" }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByLabel("What are you asking for?")).toHaveValue("Book the hall");
  await expect(form.getByLabel("Details (optional)")).toHaveValue(new RegExp(`^Book the hall\\nfor @${names.priya}\\n\\n.*${message}$`));
  await choose(page, "Assigned to", names.ravi);
  await form.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("heading", { name: "Book the hall" })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(message) }).click();
  await expect(page).toHaveURL(`/messages/${project}?m=${message}`);
  await expect(log(page).locator(`[data-message="${message}"]`)).toBeInViewport();

  await page.goto("/messages/everyone");
  await write(page, "Good morning");
  await log(page).getByRole("button", { name: /^More for your message/ }).last().click();
  await expect(page.getByRole("menuitem", { name: "Reply" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Make a work item" })).toBeHidden();
});

test("the project page links to its channel, older messages load on scroll, and a lost channel closes", async ({ browser }) => {
  const { project, priya, ravi } = await makeTeam();
  await sql(
    `insert into public.messages (id, project_id, author_id, body, created_at)
     select gen_random_uuid(), $1, $2, 'Old ' || n, now() - interval '2 days' + (n || ' minutes')::interval from generate_series(1, 120) n`,
    [project, ravi],
  );
  const manager = await createUserWithRole("admin");
  await giveAccess(manager, project);
  const managers = await openAs(browser, manager, `/projects/${project}`);
  await managers.getByRole("link", { name: "Messages for this project" }).click();
  await expect(managers).toHaveURL(`/messages/${project}`);

  const page = await openAs(browser, priya, "/my/project", desktop);
  await page.getByRole("link", { name: "Messages for this project" }).click();
  await expect(log(page).getByText("Old 120", { exact: true })).toBeInViewport();
  await expect(log(page).getByText("Old 71", { exact: true })).toHaveCount(1);
  await expect(log(page).getByText("Old 70", { exact: true })).toHaveCount(0);
  await log(page).hover();
  await expect(async () => {
    await page.mouse.wheel(0, -2000);
    await expect(log(page).getByText("Old 1", { exact: true })).toBeInViewport({ timeout: 500 });
  }).toPass();

  await sql("update public.employees set left_on = current_date - 2 where profile_id = $1", [priya]);
  await expect(page.getByText("You can't read this channel any more.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Old 1", { exact: true })).toHaveCount(0);
});

test("no page but an open conversation asks for messages", async ({ browser }) => {
  test.setTimeout(60_000);
  const { project, priya } = await makeTeam();
  const page = await openAs(browser, priya, "/messages", desktop);
  const asked: string[] = [];
  page.on("request", (request) => request.url().includes("since=") && asked.push(request.url()));
  for (const address of ["/", "/messages"]) {
    await page.goto(address);
    await page.mouse.move(200, 200);
    await page.waitForTimeout(5500);
  }
  expect(asked).toEqual([]);
  await page.goto(`/messages/${project}`);
  await expect.poll(() => asked.length, { timeout: 10_000 }).toBeGreaterThan(0);
});
