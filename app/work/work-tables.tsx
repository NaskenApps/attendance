import { DataTable, RowLink } from "@/components/data-table";
import { Status } from "@/components/status";
import { Unread } from "@/components/unread";
import { formatDay } from "@/lib/dates";
import { whoIn, workStatus, type WorkItem } from "@/lib/work";

type Props = {
  caption: string;
  items: WorkItem[];
  show: "assignee" | "creator" | "both";
  unread?: Set<string>;
  /** On My work, the viewer: they are "You", and a phone shows every column, since one list holds what they were asked and what they asked. */
  me?: string;
};

/** Items, each opening its own page. */
export function ItemTable({ caption, items, show, unread, me }: Props) {
  const phone = Boolean(me);
  return (
    <DataTable
      caption={caption}
      sorted={3}
      columns={[
        { label: "Work item", sort: "asc", wide: true },
        ...(show !== "assignee" ? [{ label: "Asked by", sort: "asc" as const, phone }] : []),
        ...(show !== "creator" ? [{ label: "Assigned to", sort: "asc" as const, phone }] : []),
        { label: "Due", sort: "asc", phone },
        { label: "State", phone },
      ]}
      rows={items.map((item) => {
        const status = workStatus(item);
        const { asker, doer } = whoIn(item, me);
        return {
          key: item.id,
          opens: true,
          values: [item.title, ...(show !== "assignee" ? [asker] : []), ...(show !== "creator" ? [doer] : []), item.due_on, null],
          cells: [
            <span key="title">
              <RowLink href={`/work/${item.id}`}>
                <Unread unread={Boolean(unread?.has(item.id))}>{item.title}</Unread>
              </RowLink>
              <span className="block text-xs text-muted-foreground">{item.project}</span>
            </span>,
            ...(show !== "assignee" ? [asker] : []),
            ...(show !== "creator" ? [doer] : []),
            formatDay(item.due_on),
            <Status key="state" tone={status.tone}>
              {status.label}
            </Status>,
          ],
        };
      })}
    />
  );
}
