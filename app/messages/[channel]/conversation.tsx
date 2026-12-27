"use client";

import { ArrowDown, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { WorkItemDialog, type Askable } from "@/app/work/forms";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { notifyProblem } from "@/components/ui/sonner";
import { formatWeekday, todayIn } from "@/lib/dates";
import { createPoller, type Poller } from "@/lib/message-poller";
import { channelPath, isAfter, merge, withNames, workItemFrom, type Changes, type ChannelPerson, type Conversation, type Message } from "@/lib/messages";
import { ReplyError, send } from "@/lib/send";
import { Composer } from "./composer";
import { MessageBody, MessageMenu } from "./message-row";

/** Mine, shown before the server has it. Its id is made here, so trying again can't send it twice. */
type Unsent = { id: string; body: string; reply: Message["reply"]; at: string; problem?: string };

type Props = {
  initial: Conversation;
  people: ChannelPerson[];
  /** The project to make work items in, or none. */
  askable: Askable;
  timeZone: string;
  /** The message a link opened. */
  target?: string;
};

const READ_AFTER_MS = 700;
const GROUP_MS = 5 * 60_000;
const refused = (error: unknown) => error instanceof ReplyError && (error.status === 403 || error.status === 404);

/** One channel. It asks for what changed while someone is there: see lib/message-poller.ts. */
export function ConversationView({ initial, people, askable, timeZone, target }: Props) {
  const { me, can_moderate, name, project_id } = initial;
  const url = `${channelPath(project_id)}/messages`;
  const [messages, setMessages] = useState(initial.messages);
  const [more, setMore] = useState({ older: initial.has_older, newer: initial.has_newer });
  const [unsent, setUnsent] = useState<Unsent[]>([]);
  const [archived, setArchived] = useState(initial.archived);
  const [lost, setLost] = useState(false);
  const [below, setBelow] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Message | null>(null);
  const [asking, setAsking] = useState<Message | null>(null);
  const [marked, setMarked] = useState(target);

  const box = useRef<HTMLDivElement>(null);
  const poller = useRef<Poller>(undefined);
  /** What is on the page now, for work that finishes later. */
  const shown = useRef({ messages, more });
  const since = useRef(initial.now);
  /** The last message read. Everything before the first unread one is. */
  const seen = useRef(firstSeen(initial));
  const readTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sending = useRef(Promise.resolve());
  const loading = useRef(false);
  /** Where to be after the next change: at a message, at the end, or the same distance from the end as before. */
  const place = useRef<{ at: string } | "end" | { fromEnd: number } | null>(
    target ? { at: target } : initial.first_unread ? { at: initial.first_unread } : "end",
  );

  const atEnd = () => {
    const el = box.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  useLayoutEffect(() => {
    shown.current = { messages, more };
    const el = box.current;
    const where = place.current;
    if (!el || !where) return;
    place.current = null;
    if (where === "end") el.scrollTop = el.scrollHeight;
    else if ("fromEnd" in where) el.scrollTop = el.scrollHeight - where.fromEnd;
    else {
      const row = el.querySelector<HTMLElement>(`[data-message="${where.at}"]`);
      el.scrollTop = row ? Math.max(0, row.offsetTop - el.clientHeight / 4) : el.scrollHeight;
    }
  }, [messages, more, unsent]);

  /** Tells the server how far someone has read, once they have stopped scrolling, and only when it changes something. */
  function readSoon() {
    clearTimeout(readTimer.current);
    readTimer.current = setTimeout(() => {
      const el = box.current;
      if (!el || !poller.current?.isActive()) return;
      const bottom = el.scrollTop + el.clientHeight + 8;
      const last = shown.current.messages.findLast(({ id }) => {
        const row = el.querySelector<HTMLElement>(`[data-message="${id}"]`);
        return row !== null && row.offsetTop + row.offsetHeight <= bottom;
      });
      const before = seen.current;
      if (!last || (before && !isAfter(last, before))) return;
      seen.current = last;
      const unread = shown.current.messages.some((one) => one.author_id !== me && one.body !== null && (!before || isAfter(one, before)) && !isAfter(one, last));
      if (!unread) return;
      send(`${channelPath(project_id)}/read`, { id: last.id }).catch(() => {
        // The next one read tries again.
        if (seen.current === last) seen.current = before;
      });
    }, READ_AFTER_MS);
  }

  /** What the server sent: new messages, changed ones, and mine arriving. */
  function arrived(fresh: Message[]) {
    if (fresh.length === 0) return;
    const { messages: old, more: rest } = shown.current;
    const next = merge(old, fresh, { append: !rest.newer });
    const last = old.at(-1);
    const isNew = next.some((message) => message.author_id !== me && (!last || isAfter(message, last)));
    if (atEnd() && !rest.newer) place.current ??= "end";
    else if (isNew) setBelow(true);
    shown.current = { messages: next, more: rest };
    setMessages(next);
    const ids = new Set(fresh.map(({ id }) => id));
    setUnsent((list) => (list.some(({ id }) => ids.has(id)) ? list.filter(({ id }) => !ids.has(id)) : list));
    readSoon();
  }

  /** Shows another part of the conversation in place of this one. */
  async function openAt(query: string, where: NonNullable<typeof place.current>) {
    const { data } = await send<{ data: Conversation }>(`${url}${query}`);
    since.current = data.now;
    place.current = where;
    shown.current = { messages: data.messages, more: { older: data.has_older, newer: data.has_newer } };
    setMessages(data.messages);
    setMore(shown.current.more);
    setArchived(data.archived);
    setBelow(false);
    readSoon();
  }

  async function check() {
    try {
      const { data } = await send<{ data: Changes }>(`${url}?since=${encodeURIComponent(since.current)}`);
      setArchived(data.archived);
      if (data.reset) return await openAt("", "end");
      since.current = data.now;
      arrived(data.messages);
    } catch (error) {
      if (refused(error)) leave();
    }
  }

  function leave() {
    poller.current?.stop();
    setLost(true);
    setMessages([]);
  }

  async function loadMore(which: "older" | "newer") {
    const edge = which === "older" ? shown.current.messages[0] : shown.current.messages.at(-1);
    if (loading.current || !edge) return;
    loading.current = true;
    try {
      const { data } = await send<{ data: Conversation }>(`${url}?${which === "older" ? "before" : "after"}=${edge.id}`);
      const el = box.current;
      if (el && which === "older") place.current = { fromEnd: el.scrollHeight - el.scrollTop };
      const next = merge(shown.current.messages, data.messages);
      const rest = { ...shown.current.more, [which]: which === "older" ? data.has_older : data.has_newer };
      shown.current = { messages: next, more: rest };
      setMessages(next);
      setMore(rest);
      readSoon();
    } catch (error) {
      if (refused(error)) leave();
      else notifyProblem("Could not load more messages. Try again.");
    } finally {
      loading.current = false;
    }
  }

  function goTo(id: string) {
    setMarked(id);
    if (shown.current.messages.some((message) => message.id === id)) {
      box.current?.querySelector(`[data-message="${id}"]`)?.scrollIntoView({ block: "nearest" });
    } else openAt(`?around=${id}`, { at: id }).catch(() => notifyProblem("Could not open that message. Try again."));
  }

  const goToEnd = () => {
    setBelow(false);
    if (shown.current.more.newer) openAt("?latest=1", "end").catch(() => notifyProblem("Could not load the latest messages. Try again."));
    else if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };

  /** One at a time, so that they arrive in the order they were written. */
  function post(message: Unsent) {
    sending.current = sending.current.then(async () => {
      try {
        // Mine goes at the end, so the end has to be on the page.
        if (shown.current.more.newer) await openAt("?latest=1", "end");
        const { data } = await send<{ data: Message }>(url, { id: message.id, body: message.body, reply_to: message.reply?.id ?? null });
        arrived([data]);
      } catch (error) {
        if (error instanceof ReplyError && error.status === 403) return leave();
        const status = error instanceof ReplyError ? error.status : 0;
        if (status === 409) setArchived(true);
        const problem = status === 429 ? "You sent 20 messages in a minute. Wait a little." : status === 409 ? "This project is archived." : "";
        setUnsent((list) => list.map((one) => (one.id === message.id ? { ...one, problem } : one)));
      }
    });
  }

  function write(body: string) {
    const quoted = replyTo && { id: replyTo.id, author: replyTo.author, text: replyTo.body && withNames(replyTo.body, replyTo.mentions).slice(0, 200) };
    const message = { id: crypto.randomUUID(), body, reply: quoted, at: new Date().toISOString() };
    place.current = "end";
    setUnsent((list) => [...list, message]);
    setReplyTo(null);
    post(message);
  }

  function tryAgain(message: Unsent) {
    setUnsent((list) => list.map((one) => (one.id === message.id ? { ...one, problem: undefined } : one)));
    post(message);
  }

  /** A new text, or null to delete it. */
  async function change(message: Message, body: string | null): Promise<{ error?: string }> {
    try {
      const { data } = await send<{ data: Message }>(`${url}/${message.id}`, { body });
      arrived([data]);
      return {};
    } catch (error) {
      if (body === null) return { error: "Not deleted. Try again." };
      return { error: error instanceof ReplyError && error.status === 409 ? `A message can be changed for 15 minutes, and not once it's deleted.` : "Not saved. Try again." };
    }
  }

  const onCheck = useEffectEvent(check);
  const onSeen = useEffectEvent(readSoon);
  useEffect(() => {
    const mine = createPoller(() => onCheck());
    poller.current = mine;
    // Going back can show the page as it was, so then it asks at once.
    mine.start(document.visibilityState === "visible", Date.now() - Date.parse(since.current) < 5000);
    onSeen();
    let mouse = "";
    const active = (event: Event) => {
      if (event.type === "pointermove") {
        // The browser can report a mouse that didn't move, when the page moves under it.
        const at = `${(event as PointerEvent).screenX},${(event as PointerEvent).screenY}`;
        if (at === mouse) return;
        mouse = at;
      }
      const wasAway = !mine.isActive();
      mine.active();
      if (wasAway) onSeen();
    };
    const show = () => {
      mine.show(document.visibilityState === "visible");
      onSeen();
    };
    // Not "scroll": the page scrolls by itself when a message arrives, and that is nobody being there.
    const events = ["keydown", "pointerdown", "pointermove", "wheel", "touchmove"];
    for (const event of events) window.addEventListener(event, active, { passive: true });
    document.addEventListener("visibilitychange", show);
    // A notification arrived while this is open: the service worker hands it over. Nobody being there, so not activity.
    const pushed = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "messages") void mine.now();
    };
    navigator.serviceWorker?.addEventListener("message", pushed);
    return () => {
      mine.stop();
      clearTimeout(readTimer.current);
      for (const event of events) window.removeEventListener(event, active);
      document.removeEventListener("visibilitychange", show);
      navigator.serviceWorker?.removeEventListener("message", pushed);
    };
  }, []);

  useEffect(() => {
    if (unsent.length === 0) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent.length]);

  if (lost) return <p role="alert">You can&apos;t read this channel any more. If you should, ask a manager of the project.</p>;

  const today = todayIn(timeZone);
  const mentioned = (message: Message) => [...people, ...Object.entries(message.mentions).flatMap(([id, name]) => (people.some((one) => one.id === id) ? [] : [{ id, name }]))];

  return (
    <section aria-label={name} className="flex h-[calc(100dvh-10rem)] min-h-80 flex-col rounded-lg border bg-card">
      <div className="relative min-h-0 flex-1">
        <div
          ref={box}
          role="log"
          aria-label={`Messages in ${name}`}
          tabIndex={0}
          className="relative h-full overflow-y-auto overscroll-contain px-3 py-2 [overflow-anchor:none]"
          onScroll={(event) => {
            const el = event.currentTarget;
            if (atEnd() && !more.newer) setBelow(false);
            if (more.older && el.scrollTop < 200) void loadMore("older");
            if (more.newer && el.scrollHeight - el.scrollTop - el.clientHeight < 200) void loadMore("newer");
            readSoon();
          }}
        >
          {more.older && (
            <Button variant="ghost" className="mx-auto flex" onClick={() => loadMore("older")}>
              Show earlier messages
            </Button>
          )}
          {messages.length + unsent.length === 0 && <p className="text-muted-foreground">No messages yet.</p>}
          <ol>
            {messages.map((message, index) => {
              const before = messages[index - 1];
              const day = todayIn(timeZone, new Date(message.at));
              const newDay = !before || todayIn(timeZone, new Date(before.at)) !== day;
              const isFirstUnread = message.id === initial.first_unread;
              const compact = !newDay && !isFirstUnread && !message.reply && before.author_id === message.author_id && Date.parse(message.at) - Date.parse(before.at) < GROUP_MS;
              return (
                <li key={message.id}>
                  {newDay && <Line>{day === today ? "Today" : formatWeekday(day)}</Line>}
                  {isFirstUnread && <Line className="text-primary">New</Line>}
                  <div
                    data-message={message.id}
                    className={`group flex gap-1 rounded-md px-1 ${compact ? "" : "mt-2"} ${message.id === marked ? "bg-accent outline outline-border" : ""}`}
                  >
                    <MessageBody message={message} compact={compact} timeZone={timeZone} onOpenReply={goTo}>
                      {editing === message.id && message.body !== null ? (
                        <Composer
                          id="change-message"
                          label="Change your message"
                          autoFocus
                          people={mentioned(message)}
                          initial={withNames(message.body, Object.fromEntries(mentioned(message).map((person) => [person.id, person.name])))}
                          onCancel={() => setEditing(null)}
                          onSubmit={async (body) => {
                            const { error } = await change(message, body);
                            if (error) notifyProblem(error);
                            else setEditing(null);
                          }}
                        />
                      ) : undefined}
                    </MessageBody>
                    <MessageMenu
                      message={message}
                      mine={message.author_id === me}
                      archived={archived}
                      canModerate={can_moderate}
                      onReply={() => {
                        setReplyTo(message);
                        document.getElementById("message-box")?.focus();
                      }}
                      onEdit={() => setEditing(message.id)}
                      onDelete={() => setDeleting(message)}
                      onWorkItem={askable.length > 0 ? () => setAsking(message) : undefined}
                    />
                  </div>
                </li>
              );
            })}
            {unsent.map((message) => (
              <li key={message.id} className="mt-2 flex px-1">
                <MessageBody
                  message={{ ...message, author: "You", mentions: Object.fromEntries(people.map(({ id, name }) => [id, name])), edited: false }}
                  compact={false}
                  timeZone={timeZone}
                  footer={
                    message.problem === undefined ? (
                      <p className="text-xs text-muted-foreground">Sending…</p>
                    ) : (
                      <p role="alert" className="flex flex-wrap items-center gap-x-3 text-destructive">
                        Not sent. {message.problem}
                        <button type="button" className="link min-h-9 cursor-pointer pointer-coarse:min-h-11" onClick={() => tryAgain(message)}>
                          Try again
                        </button>
                        <button type="button" className="link min-h-9 cursor-pointer pointer-coarse:min-h-11" onClick={() => setUnsent((list) => list.filter(({ id }) => id !== message.id))}>
                          Discard
                        </button>
                      </p>
                    )
                  }
                />
              </li>
            ))}
          </ol>
        </div>
        {(below || more.newer) && (
          <Button variant="outline" className="absolute bottom-2 left-1/2 -translate-x-1/2" onClick={goToEnd}>
            <ArrowDown aria-hidden="true" />
            {below ? "New messages" : "Latest messages"}
          </Button>
        )}
      </div>
      <div className="space-y-1 border-t px-3 py-2">
        {archived ? (
          <p className="text-muted-foreground">This project is archived. You can read its messages, but not write new ones.</p>
        ) : (
          <>
            {replyTo && (
              <div className="flex items-center gap-2 border-l-2 pl-2 text-xs text-muted-foreground">
                <p className="min-w-0 flex-1 truncate">
                  Answering <span className="font-medium">{replyTo.author}</span>: {withNames(replyTo.body ?? "", replyTo.mentions)}
                </p>
                <IconButton icon={X} label="Don't answer this message" onClick={() => setReplyTo(null)} />
              </div>
            )}
            <p id="message-box-help" className="text-xs text-muted-foreground">
              Everyone in this channel can read this, including its managers and the Owner.
            </p>
            <Composer id="message-box" label={`Message to ${name}`} people={people} onSubmit={write} />
          </>
        )}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this message?"
        description="Its text is removed for everyone, for good. The others see that a message was deleted."
        confirmLabel="Delete"
        pendingLabel="Deleting…"
        destructive
        action={() => (deleting ? change(deleting, null) : undefined)}
      />
      {asking && (
        <WorkItemDialog
          projects={askable}
          open
          onOpenChange={(open) => !open && setAsking(null)}
          initial={workItemFrom(asking, `${window.location.origin}${channelPath(project_id)}?m=${asking.id}`)}
        />
      )}
    </section>
  );
}

/** The last message of the ones shown that was read before, or none. */
function firstSeen({ messages, first_unread }: Conversation) {
  if (!first_unread) return messages.at(-1);
  const at = messages.findIndex(({ id }) => id === first_unread);
  return at > 0 ? messages[at - 1] : undefined;
}

/** A day, or where the new messages start. */
function Line({ children, className = "text-muted-foreground" }: { children: string; className?: string }) {
  return (
    <p className={`mt-3 mb-1 flex items-center gap-2 text-xs font-medium before:h-px before:flex-1 before:bg-row-line after:h-px after:flex-1 after:bg-row-line ${className}`}>{children}</p>
  );
}
