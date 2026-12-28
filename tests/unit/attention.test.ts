import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { noAttention, shownAttention, titleWithCount, unreadFor, type Attention, type TodoEntry } from "@/lib/attention-state";
import { markdownHeadings } from "@/lib/markdown";
import { attentionLearnMore, pageTips } from "@/lib/tips";

const root = path.join(__dirname, "..", "..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : sources(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}
const code = ["app", "components", "lib"].flatMap((dir) => sources(path.join(root, dir))).map((file) => ({ file: path.relative(root, file), text: readFileSync(file, "utf8") }));

describe("one counts call per page load", () => {
  it("asks the database in one place only, shared for the whole request", () => {
    const callers = code.filter(({ text }) => /rpc\(\s*"my_attention"/.test(text)).map(({ file }) => file);
    expect(callers).toEqual(["lib/attention-data.ts"]);
    const data = readFileSync(path.join(root, "lib", "attention-data.ts"), "utf8");
    // cache() gives every caller in one request the same answer.
    expect(data).toMatch(/export const getAttention = cache\(async/);
  });

  it("feeds the sidebar, the bell, the tab title and the tips from that one answer", () => {
    const shell = readFileSync(path.join(root, "components", "member-shell.tsx"), "utf8");
    expect(shell).toMatch(/getAttention\(\)/);
    expect(shell).toMatch(/unread: attention\.counts/);
    expect(shell).toMatch(/<AttentionBell attention=\{attention\}/);
    const tip = readFileSync(path.join(root, "components", "page-tip.tsx"), "utf8");
    expect(tip).toMatch(/await getAttention\(\)/);
    // Nothing on the client asks for counts by itself.
    expect(code.filter(({ text }) => text.startsWith('"use client"') && /getAttention|my_attention/.test(text))).toEqual([]);
  });
});

describe("the tab title", () => {
  it("puts the total in front, once", () => {
    expect(titleWithCount("Attendance", 3)).toBe("(3) Attendance");
    expect(titleWithCount("(3) My work | Attendance", 5)).toBe("(5) My work | Attendance");
    expect(titleWithCount("(3) Attendance", 0)).toBe("Attendance");
  });

  it("matches sidebar counts to their items", () => {
    const counts = { reviews: 1, work: 2, feedback: 3, inbox: 4, knowledge: 5, reports: 6, email: 7, messages: 8, mentions: 9 };
    expect(unreadFor("/work", counts, "employee")).toBe(2);
    expect(unreadFor("/knowledge", counts, "admin")).toBe(5);
    expect(unreadFor("/feedback/inbox", counts, "super_admin")).toBe(4);
    // Work, reviews, team reports and team email are all tabs of an employee's project.
    expect(unreadFor("/my/project", counts, "employee")).toBe(2 + 1 + 6 + 7);
    expect(unreadFor("/projects", counts, "admin")).toBe(7);
    // A project a tech lead only views has no Email tab.
    expect(unreadFor("/projects/some-project", counts, "employee")).toBe(0);
    expect(unreadFor("/messages", counts, "employee")).toBe(8);
    expect(unreadFor("/", counts, "admin")).toBe(0);
    expect(unreadFor("/time", counts, "employee")).toBe(0);
  });
});

describe("what the app shows of To do", () => {
  const entry = (kind: string, n: number, days?: number): TodoEntry => ({
    key: `${kind}:${n}`, kind, title: `Item ${n}`, detail: `Overdue by ${days} days`, href: `/work/${n}`, at: "2026-12-01", overdue: days !== undefined, days, hideable: false,
  });
  const show = (todo: TodoEntry[], news: Attention["news"] = []) => shownAttention({ ...noAttention, todo, news, total: todo.length + news.length, open_panel: true });
  const mine = entry("work_item", 1, 9);
  const review = entry("review", 2);

  it("stays as it is with no overdue item in the viewer's projects, or one", () => {
    for (const todo of [[], [mine, review], [mine, entry("escalated", 3, 1), review]]) {
      expect(show(todo).todo).toEqual(todo);
      expect(show(todo).total).toBe(todo.length);
    }
  });

  it("makes several one red line that can't be hidden, and keeps what is assigned to the viewer", () => {
    const { todo, total } = show([mine, entry("escalated", 3, 1), entry("escalated", 4, 3), entry("escalated", 5, 2), review]);
    expect(todo).toEqual([
      mine,
      expect.objectContaining({ kind: "escalated", title: "3 overdue work items", detail: "The oldest by 3 days", href: "/work", overdue: true, hideable: false }),
      review,
    ]);
    expect(total).toBe(3);
    expect(show([entry("escalated", 3, 1), entry("escalated", 4, 1)]).todo[0].detail).toBe("The oldest by 1 day");
  });

  it("counts the rows shown, news included, in the bell and the tab title", () => {
    const news: Attention["news"] = [{ key: "work_item:7", kind: "work_item", id: "7", title: "Plan", detail: "marked it done", by: "Priya Example", href: "/work/7", at: "2026-12-01" }];
    const shown = show([entry("escalated", 3, 1), entry("escalated", 4, 3), review], news);
    expect(shown.total).toBe(shown.todo.length + shown.news.length);
    expect(titleWithCount("Attendance", shown.total)).toBe("(3) Attendance");
  });

  it("leaves out blockers the database still has, and doesn't open the panel for them alone", () => {
    const blocker = entry("blocker", 6);
    expect(show([blocker, review])).toMatchObject({ todo: [review], total: 1, open_panel: true });
    expect(show([blocker], [{ ...blocker, id: "6", by: null, at: "2026-12-01" } as unknown as Attention["news"][number]])).toMatchObject({ todo: [], news: [], total: 0, open_panel: false });
  });
});

describe("tips", () => {
  const anchor = (link: string) => {
    const [address, id] = link.split("#");
    const slug = address.replace("/knowledge/guide/", "");
    const file = readFileSync(path.join(root, "docs", "guide", slug === "employees" ? "employees.md" : `${slug}.md`), "utf8");
    return markdownHeadings(file).some((heading) => heading.id === id);
  };

  // On My work and a project's Work tab: which of the two to use, in the same words as the guide.
  const whichToUse = "Need an answer? Mention someone in Messages. Need something done by a date? Make a work item.";

  it("say when to use a message or a work item, as the guide does", () => {
    expect([pageTips.work.text, pageTips["project-work"].text]).toEqual([whichToUse, whichToUse]);
    for (const file of ["employees.md", "managers.md"]) expect(readFileSync(path.join(root, "docs", "guide", file), "utf8").replace("[Messages](/messages)", "Messages"), file).toContain(whichToUse);
  });

  it("are one sentence each, starting with what to do, with Learn more pointing at a real heading in the guide", () => {
    for (const [id, { text, learnMore }] of Object.entries(pageTips)) {
      if (text !== whichToUse) {
        expect(text.split(/(?<=[.?!])\s/).length, id).toBe(1);
        expect(text, id).toMatch(/^(Press|Read|Set|Connect|Open|Choose|Tick)\b/);
      }
      expect(anchor(learnMore), `${id}: ${learnMore}`).toBe(true);
    }
    expect(anchor(attentionLearnMore)).toBe(true);
  });

  it("appear on the pages that need them, one each", () => {
    const uses = code.flatMap(({ file, text }) => [...text.matchAll(/<PageTip id="([^"]+)"/g)].map((match) => ({ file, id: match[1] })));
    expect(uses.map(({ id }) => id).toSorted()).toEqual(Object.keys(pageTips).toSorted());
    for (const { file } of uses) expect(uses.filter((use) => use.file === file), file).toHaveLength(1);
  });

  it("can't be hidden by Show tips when they're field help, tooltips or empty states", () => {
    // Only the first-visit tip reads the setting; the rest save it, show it in Settings, or describe its type.
    const setting = ["app/attention/actions.ts", "app/settings/forms.tsx", "app/settings/page.tsx", "lib/attention-state.ts", "lib/database.types.ts"];
    expect(code.filter(({ file, text }) => /show_tips/.test(text) && !setting.includes(file)).map(({ file }) => file)).toEqual(["components/page-tip.tsx"]);
  });
});
