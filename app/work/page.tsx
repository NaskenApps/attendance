import { ListChecks } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { PageTip } from "@/components/page-tip";
import { Tabs } from "@/components/tabs";
import { MarkAllRead } from "@/components/unread";
import { getUnread } from "@/lib/attention-data";
import { requireMember } from "@/lib/auth";
import { employeeWorkAddress, myWorkItems } from "@/lib/work";
import { getAskable, getMyWork } from "@/lib/work-data";
import { ToDoSharing, ToDoTab } from "./_to-dos/to-do-page";
import { NewWorkItem } from "./forms";
import { ItemTable } from "./work-tables";

export const metadata: Metadata = { title: "My work" };

/**
 * A manager's or the Owner's work across their projects, in one list: what people asked of them, what was
 * escalated and what they asked of others. Their private to-dos are the other tab; any other or older tab in
 * the address opens the list. An employee's one place for work is their project's Work tab, so their old
 * addresses here go to its sections.
 */
export default async function MyWorkPage({ searchParams }: PageProps<"/work">) {
  const profile = await requireMember();
  const query = await searchParams;
  if (profile.role === "employee") redirect(employeeWorkAddress(query));
  const toDos = query.tab === "to-dos";
  const [work, askable] = await Promise.all([getMyWork(), getAskable()]);
  const items = myWorkItems(work);
  const unread = await getUnread("work_item", items.map(({ id }) => id));
  return (
    <>
      <PageHeader help="work" title="My work" actions={toDos ? <ToDoSharing employee={false} /> : askable.length > 0 && <NewWorkItem projects={askable} />} />
      <PageTip id="work" />
      <Tabs
        label="My work"
        tabs={[
          { href: "/work", label: `Work items (${items.length})`, current: !toDos },
          { href: "/work?tab=to-dos", label: "My to-dos", current: toDos },
        ]}
      />
      {toDos ? (
        <ToDoTab view={query.view === "shared" ? "shared" : "mine"} employee={false} base="/work?tab=to-dos" />
      ) : items.length > 0 ? (
        <section aria-label="Work items" className="space-y-3">
          <div className="flex justify-end empty:hidden">
            <MarkAllRead kind="work_item" ids={items.map(({ id }) => id).filter((id) => unread.has(id))} />
          </div>
          <ItemTable caption="Work items" items={items} show="both" unread={unread} me={profile.id} />
        </section>
      ) : (
        <EmptyState icon={ListChecks} text="No open work items. Press New work item to ask someone for something." />
      )}
    </>
  );
}
