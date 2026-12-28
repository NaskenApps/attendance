import { expect, test, type Page } from "@playwright/test";
import { addDays, todayIn } from "@/lib/dates";
import { expectNoSidewaysScroll, openMenu, signInAs } from "../helpers/browser-session";
import { addEmployeeRow, addProjectRow, giveAccess } from "../helpers/project-data";
import { apiClient, createUserWithRole, createAuthUser, ensureSuperAdmin, sql, uniqueEmail } from "../helpers/database";

// Other runs share the database, so each name is new.
const named = (first: string) => `${first} ${Math.random().toString(36).slice(2, 7)}`;
// Projects keep India time unless set otherwise, and overdue is worked out in it.
const today = todayIn("Asia/Kolkata");

async function makeTeam() {
  const name = named("Board");
  const project = await addProjectRow(name);
  const join = async (person: string) => {
    const email = uniqueEmail("work");
    await addEmployeeRow(project, person, { email, start: "2026-01-01" });
    return createAuthUser(email);
  };
  const asker = await join(named("Asha Example"));
  const doer = await join(named("Dev Example"));
  const other = await join(named("Ojas Example"));
  const lead = await join(named("Lena Example"));
  // A tech lead with Edit sees everyone's items; with View, only their own.
  await giveAccess(lead, project, "manage");
  const manager = await createUserWithRole("admin");
  await giveAccess(manager, project);
  return { name, project, asker, doer, other, lead, manager };
}

/** An open item, asked by one person of another, due some days from today (negative: overdue). */
const ask = async (project: string, by: string, of: string, title: string, due: number) =>
  (await sql<{ id: string }>(
    "insert into public.work_items (project_id, title, created_by, assignee_id, due_on) values ($1, $2, $3, $4, $5) returning id",
    [project, title, by, of, addDays(today, due)],
  ))[0].id;

const sections = /^(Waiting on me|I asked|Team's open items|History) \(\d+\)$/;
const sectionsOf = (page: Page) => page.getByRole("heading", { level: 2, name: sections });
const myWorkTabs = (page: Page) => page.getByRole("navigation", { name: "My work" }).getByRole("link");

test("an employee's left panel has exactly six items, with My to-dos instead of My work", async ({ page, context }) => {
  const { name, asker } = await makeTeam();
  await signInAs(context, asker);
  await page.goto("/");
  const menu = await openMenu(page);
  await expect(menu.getByRole("link")).toHaveText(["Home", name, "Messages", "My to-dos", "My time", "Knowledge"]);
  await menu.getByRole("link", { name: "My to-dos" }).click();
  await expect(page).toHaveURL("/to-dos");
  await expect(page.getByRole("heading", { name: "My to-dos", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /Sharing/ })).toBeVisible();
  await page.getByRole("link", { name: "Shared with me" }).click();
  await expect(page).toHaveURL("/to-dos/shared");
});

test("each old My work address opens the right part of the Work tab, or My to-dos", async ({ page, context }) => {
  const { asker } = await makeTeam();
  await signInAs(context, asker);
  for (const [old, now] of [
    ["/work", "/my/project/work#waiting-on-me"],
    ["/work?tab=asked-of-me", "/my/project/work#waiting-on-me"],
    ["/work?tab=i-asked", "/my/project/work#i-asked"],
    ["/work?tab=blockers", "/my/project/work#waiting-on-me"],
    ["/work?tab=to-dos", "/to-dos"],
    ["/work?tab=to-dos&view=shared", "/to-dos/shared"],
  ]) {
    await page.goto(old);
    await expect(page, old).toHaveURL(now);
  }
  await page.goto("/work");
  await expect(page.getByRole("navigation", { name: "Project pages" }).getByRole("link", { name: "Work" })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#waiting-on-me")).toBeVisible();
});

test("the Work tab has its sections in order, overdue first and marked, and a tech lead also the team's", async ({ page, context }) => {
  const { project, asker, doer, other, lead } = await makeTeam();
  const late = named("Late slides");
  const soon = named("Soon notes");
  const mine = named("My question");
  const theirs = named("Their task");
  await ask(project, doer, asker, soon, 3);
  await ask(project, doer, asker, late, -3);
  await ask(project, asker, doer, mine, 2);
  await ask(project, doer, other, theirs, -1);

  await signInAs(context, asker);
  await page.goto("/my/project/work");
  await expect(sectionsOf(page)).toHaveText(["Waiting on me (2)", "I asked (1)", "History (3)"]);
  const waiting = page.getByRole("table", { name: "Waiting on me" }).getByRole("row");
  await expect(waiting.nth(1)).toContainText(late);
  await expect(waiting.nth(1)).toContainText("Overdue");
  await expect(waiting.nth(2)).toContainText(soon);
  await expect(waiting.nth(2)).not.toContainText("Overdue");
  await expect(page.getByRole("table", { name: "I asked" })).toContainText(mine);
  // Still at the top: the button, and no link to My work or note about it.
  await expect(page.getByRole("button", { name: "New work item" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Raise a blocker" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "My work", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Work items you asked for/)).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  // Someone with nothing open sees the empty states.
  await signInAs(context, (await makeTeam()).asker);
  await page.goto("/my/project/work");
  await expect(page.getByText("Nobody is waiting on you.")).toBeVisible();
  await expect(page.getByText("You haven't asked anyone for anything.")).toBeVisible();

  await signInAs(context, lead);
  await page.goto("/my/project/work");
  await expect(sectionsOf(page)).toHaveText(["Waiting on me (0)", "I asked (0)", "Team's open items (4)", "History (4)"]);
  const team = page.getByRole("table", { name: "Team's open items" }).getByRole("row");
  await expect(team.nth(1)).toContainText(late);
  await expect(team.nth(2)).toContainText(theirs);
  await expect(team.nth(2)).toContainText("Overdue");
});

test("managers and the CEO have My work, and their project's Work tab", async ({ page, context }) => {
  const { project, manager } = await makeTeam();
  for (const who of [manager, await ensureSuperAdmin()]) {
    await signInAs(context, who);
    await page.goto("/");
    await expect((await openMenu(page)).getByRole("link", { name: "My work" })).toHaveAttribute("href", "/work");
    await page.goto("/work");
    await expect(page.getByRole("heading", { name: "My work", level: 1 })).toBeVisible();
    await expect(myWorkTabs(page)).toHaveText([/^Work items \(\d+\)$/, "My to-dos"]);
    await page.goto("/work?tab=to-dos");
    await expect(page).toHaveURL("/work?tab=to-dos");
    await page.goto("/to-dos");
    await expect(page).toHaveURL("/work?tab=to-dos");
    await page.goto(`/projects/${project}/work`);
    await expect(page.getByRole("heading", { name: /^Overdue/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Waiting on me/ })).toHaveCount(0);
  }
});

test("links from Home, the bell, an item's page and Catch-up land on the right section", async ({ page, context }) => {
  const { name, project, asker, doer } = await makeTeam();
  const late = named("Late slides");
  const item = await ask(project, doer, asker, late, -2);

  await signInAs(context, asker, crypto.randomUUID());
  await page.goto("/");
  const box = page.getByRole("link", { name: `${name} → Work` });
  await expect(box).toHaveAttribute("href", "/my/project/work#waiting-on-me");
  await box.click();
  await expect(page).toHaveURL("/my/project/work#waiting-on-me");

  // The bell opens the item itself, and its page leads back to the section it is in.
  const panel = page.getByRole("dialog", { name: "Needs your attention" });
  if (!(await panel.isVisible())) await page.getByRole("button", { name: /^Needs your attention/ }).click();
  const link = panel.getByRole("link", { name: new RegExp(late) }).first();
  await expect(link).toHaveAttribute("href", `/work/${item}`);
  await link.click();
  const back = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Work" });
  await expect(back).toHaveAttribute("href", "/my/project/work#waiting-on-me");
  await signInAs(context, doer);
  await page.goto(`/work/${item}`);
  await expect(back).toHaveAttribute("href", "/my/project/work#i-asked");

  // Catch-up opens the item itself.
  await page.goto("/catch-up");
  await page.getByRole("region", { name: "Since you last looked" }).getByRole("link", { name: new RegExp(late) }).first().click();
  await expect(page).toHaveURL(`/work/${item}`);
});

const computer = { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
for (const [device, options] of [["a phone", {}], ["a computer", computer]] as const) {
  test.describe(`on ${device}`, () => {
    test.use(options);

    test("My work lists each item once, for a manager and the CEO, with several overdue ones as one line on Home", async ({ page, context }) => {
      const { project, asker, doer, other, manager } = await makeTeam();
      const [own, first, both, later] = [named("Own task"), named("First late"), named("Asked and late"), named("Later task")];
      // What came before a first visit is never unread.
      await apiClient(manager).rpc("my_attention", { p_github: false });
      // Asked through the app, so it is news for the manager.
      const { data: asked, error } = await apiClient(asker).rpc("create_work_item", { p_project_id: project, p_title: own, p_details: "", p_assignee_id: manager, p_due_on: today });
      expect(error).toBeNull();
      await sql("update public.work_items set due_on = $2 where id = $1", [asked, addDays(today, -1)]);
      await ask(project, asker, doer, first, -5);
      await ask(project, manager, other, both, -2);
      await ask(project, manager, doer, later, 4);

      await signInAs(context, manager, crypto.randomUUID());
      await page.goto("/");
      // What the manager does themselves keeps its own row; the two others are one.
      const needs = page.getByRole("region", { name: "Needs you" });
      await expect(needs).toContainText(own);
      await expect(needs).not.toContainText(first);
      await expect(needs).not.toContainText(both);
      const line = needs.getByRole("listitem").filter({ hasText: "2 overdue work items" });
      await expect(line).toContainText("The oldest by 5 days");
      await expect(line.getByRole("button", { name: "Hide until tomorrow" })).toHaveCount(0);
      // The bell and the tab title say as many as there are rows.
      const bell = page.getByRole("button", { name: /^Needs your attention/ });
      await bell.click();
      const rows = await page.getByRole("dialog").getByRole("listitem").count();
      await expect(page).toHaveTitle(new RegExp(`^\\(${rows}\\) `));
      await page.keyboard.press("Escape");
      await expect(bell).toHaveAccessibleName(`Needs your attention: ${rows}`);
      await expectNoSidewaysScroll(page);
      await line.getByRole("link").click();
      await expect(page).toHaveURL("/work");

      await expect(myWorkTabs(page)).toHaveText(["Work items (4)", "My to-dos"]);
      const table = page.getByRole("table", { name: "Work items", exact: true });
      const row = table.getByRole("row");
      await expect(row).toHaveCount(5);
      for (const [index, [title, askedBy, assigned, state]] of [
        [first, "", "", "Overdue by 5 days"], [both, "You", "", "Overdue by 2 days"], [own, "", "You", "Overdue by 1 day"], [later, "You", "", "Open"],
      ].entries()) {
        await expect(row.nth(index + 1)).toContainText(title);
        await expect(row.nth(index + 1)).toContainText(state);
        if (askedBy) await expect(row.nth(index + 1).getByRole("cell").nth(0)).toContainText(askedBy);
        if (assigned) await expect(row.nth(index + 1).getByRole("cell").nth(1)).toContainText(assigned);
      }
      await expect(page.getByRole("button", { name: "Raise a blocker" })).toHaveCount(0);
      await expect(page.getByText("Need an answer? Mention someone in Messages. Need something done by a date? Make a work item.")).toBeVisible();
      await expectNoSidewaysScroll(page);
      // One button for the whole list.
      await page.getByRole("button", { name: "Mark all as read" }).click();
      await expect(table.getByText("Unread:")).toHaveCount(0);

      // The CEO sees every project's, among other tests' data.
      await signInAs(context, await ensureSuperAdmin());
      await page.goto("/work");
      for (const title of [first, both]) await expect(table.getByRole("link", { name: new RegExp(title) })).toHaveCount(1);
      await expect(table.getByRole("link", { name: new RegExp(later) })).toHaveCount(0);
      await expectNoSidewaysScroll(page);

      // Nothing open.
      await signInAs(context, await createUserWithRole("admin"));
      await page.goto("/work");
      await expect(page.getByText("No open work items. Press New work item to ask someone for something.")).toBeVisible();
    });

    test("old addresses open the list, or an employee's Work tab, which has no blockers", async ({ page, context }) => {
      const { manager, asker } = await makeTeam();
      const old = ["/work/blockers/3f0c2f0e-0000-4000-8000-000000000000", "/work?tab=asked-of-me", "/work?tab=i-asked", "/work?tab=blockers"];
      for (const who of [manager, await ensureSuperAdmin()]) {
        await signInAs(context, who);
        for (const address of old) {
          await page.goto(address);
          await expect(page.getByRole("heading", { name: "My work", level: 1 })).toBeVisible();
          await expect(myWorkTabs(page).nth(0), address).toHaveAttribute("aria-current", "page");
        }
      }
      await signInAs(context, asker);
      await page.goto(old[0]);
      await expect(page).toHaveURL("/my/project/work#waiting-on-me");
      await expect(sectionsOf(page)).toHaveText(["Waiting on me (0)", "I asked (0)", "History (0)"]);
      await expect(page.getByText(/blocker/i)).toHaveCount(0);
      await expectNoSidewaysScroll(page);
    });
  });
}
