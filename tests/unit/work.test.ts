import { describe, expect, it } from "vitest";
import { employeeWorkAddress, myWorkItems, whoIn, type WorkItem } from "@/lib/work";

const item = (id: string, more: Partial<WorkItem> = {}): WorkItem => ({
  id, project_id: "p", project: "Riverside", title: `Item ${id}`, details: null, created_by: "asha", creator: "Asha Example", assignee_id: "omar", assignee: "Omar Example",
  due_on: "2026-12-10", state: "open", decline_reason: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", closed_at: null, overdue: false, days_overdue: null, ...more,
});
const ids = (items: WorkItem[]) => items.map(({ id }) => id);

describe("My work", () => {
  it("shows an item once when it is both escalated to the viewer and asked by them", () => {
    const late = item("late", { overdue: true, days_overdue: 2, due_on: "2026-12-02" });
    expect(ids(myWorkItems({ assigned: [], escalated: [late], waiting_on: [{ ...late }, item("open")] }))).toEqual(["late", "open"]);
    expect(myWorkItems({ assigned: [], escalated: [], waiting_on: [] })).toEqual([]);
  });

  it("puts overdue first, then goes by due date, then by when it was asked", () => {
    const work = {
      assigned: [item("c", { due_on: "2026-12-09" }), item("b", { due_on: "2026-12-03", overdue: true })],
      // Overdue goes by the project's own time zone, so an item due the same day can be overdue in one project only.
      escalated: [item("a", { due_on: "2026-12-01", overdue: true }), item("late-zone", { due_on: "2026-12-09", overdue: true })],
      waiting_on: [item("d", { created_at: "2026-12-02T10:00:00Z" }), item("e", { created_at: "2026-12-01T09:00:00Z" })],
    };
    expect(ids(myWorkItems(work))).toEqual(["a", "b", "late-zone", "c", "e", "d"]);
  });

  it("says You for the viewer, whichever side they are on", () => {
    expect(whoIn(item("1"), "asha")).toEqual({ asker: "You", doer: "Omar Example" });
    expect(whoIn(item("1"), "omar")).toEqual({ asker: "Asha Example", doer: "You" });
    expect(whoIn(item("1"), "someone")).toEqual({ asker: "Asha Example", doer: "Omar Example" });
    expect(whoIn(item("1"))).toEqual({ asker: "Asha Example", doer: "Omar Example" });
  });
});

describe("an employee's old My work addresses", () => {
  it("go to the Work tab's sections, and an old Blockers address to the top one", () => {
    const at = (tab?: string) => employeeWorkAddress({ tab });
    expect([at(), at("asked-of-me"), at("blockers"), at("i-asked"), at("to-dos")]).toEqual([
      "/my/project/work#waiting-on-me", "/my/project/work#waiting-on-me", "/my/project/work#waiting-on-me", "/my/project/work#i-asked", "/to-dos",
    ]);
  });
});
