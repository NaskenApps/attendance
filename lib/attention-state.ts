/** What kinds of item have read markers. The database's check also has blockers, which the app no longer shows. */
export const readKinds = ["work_item", "review_request", "feedback", "knowledge_page", "knowledge_draft", "weekly_report", "email_conversation"] as const;
export type ReadKind = (typeof readKinds)[number];

export type TodoEntry = {
  key: string;
  kind: string;
  title: string;
  detail: string;
  href: string;
  at: string | null;
  overdue: boolean;
  days?: number;
  hideable: boolean;
};
/** A message has no read marker of its own: reading its channel is enough. */
export type NewsEntry = { key: string; kind: ReadKind | "message"; id: string; title: string; detail: string; by: string | null; href: string; at: string };

export type Attention = {
  todo: TodoEntry[];
  news: NewsEntry[];
  total: number;
  counts: { reviews: number; work: number; feedback: number; inbox: number; knowledge: number; reports: number; email: number; messages: number; mentions: number };
  open_panel: boolean;
  show_tips: boolean;
  morning_email: boolean;
  dismissed: string[];
};

export const noAttention: Attention = {
  todo: [],
  news: [],
  total: 0,
  counts: { reviews: 0, work: 0, feedback: 0, inbox: 0, knowledge: 0, reports: 0, email: 0, messages: 0, mentions: 0 },
  open_panel: false,
  show_tips: true,
  morning_email: false,
  dismissed: [],
};

/** The database still keeps blockers and lists them; the app doesn't show them. */
export const withoutBlockers = <T extends { kind: string }>(entries: T[]) => entries.filter(({ kind }) => !kind.startsWith("blocker"));

/** Two or more overdue items in the viewer's projects become one line. Those assigned to the viewer are another kind, and keep their own. */
function groupEscalated(todo: TodoEntry[]): TodoEntry[] {
  const late = todo.filter(({ kind }) => kind === "escalated");
  if (late.length < 2) return todo;
  const oldest = late.reduce((a, b) => ((b.days ?? 0) > (a.days ?? 0) ? b : a));
  const days = oldest.days ?? 0;
  const line = { ...oldest, key: "escalated", title: `${late.length} overdue work items`, detail: `The oldest by ${days} ${days === 1 ? "day" : "days"}`, href: "/work" };
  return todo.flatMap((entry) => (entry === late[0] ? [line] : entry.kind === "escalated" ? [] : [entry]));
}

/** What the app shows of the database's answer. The total goes down with the rows, so the bell and the tab title match the list. */
export function shownAttention(attention: Attention): Attention {
  const todo = groupEscalated(withoutBlockers(attention.todo));
  const news = withoutBlockers(attention.news);
  const total = attention.total - (attention.todo.length - todo.length) - (attention.news.length - news.length);
  return { ...attention, todo, news, total, open_panel: attention.open_panel && total > 0 };
}

/** The browser tab's title with the number of things that need the viewer, e.g. "(3) Attendance". */
export function titleWithCount(title: string, total: number) {
  const plain = title.replace(/^\(\d+\) /, "");
  return total > 0 ? `(${total}) ${plain}` : plain;
}

/** Which sidebar addresses show which unread count. */
export function unreadFor(href: string, counts: Attention["counts"], role: string) {
  // An employee's work, reviews, team reports and (for a tech lead) team email are all tabs of their project.
  if (href === "/my/project") return counts.work + counts.reviews + counts.reports + counts.email;
  if (href === "/work") return counts.work;
  if (href === "/knowledge") return counts.knowledge;
  if (href === "/messages") return counts.messages;
  if (href === "/feedback/inbox") return counts.inbox;
  // Team email lives under the project, so under Projects.
  if (href === "/projects" && role !== "employee") return counts.email;
  return 0;
}
