"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { notifyProblem } from "@/components/ui/sonner";
import { isAfter, MENTIONS, type Mention, type MentionPage } from "@/lib/messages";
import { ReplyError, send } from "@/lib/send";
import { MentionRow } from "./mention-row";
import { useWaiting } from "./waiting-count";

/** What was just done, said where the row was. */
type Notice = { text: string; undo?: string; before?: string };

/** How long coming back to the tab doesn't ask again. There is no timer here: any query keeps the database awake. */
const FRESH_MS = 30_000;
const clock = () => Date.now();
const heading = () => document.querySelector<HTMLElement>("main h1");
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-mention="${id}"]`);

/** The viewer's mentions, waiting or done. It loads when opened, after each action, and on coming back to the tab. */
export function MentionList({ initial, done, timeZone }: { initial: MentionPage; done: boolean; timeZone: string }) {
  const { setCount } = useWaiting();
  const [list, setList] = useState(initial.mentions);
  const [hasMore, setHasMore] = useState(initial.has_more);
  const [notice, setNotice] = useState<Notice>();
  const [loadingMore, setLoadingMore] = useState(false);
  /** What is on the page now, for work that finishes later. */
  const shown = useRef(list);
  /** Rows with an answer being written. They stay, whatever happened to the mention, so that no text is lost. */
  const writing = useRef(new Set<string>());
  /** Only the latest load counts: an earlier one can still have what was just done. */
  const turn = useRef(0);
  const loadedAt = useRef(Date.parse(initial.now));
  /** Where the focus goes after the next change: to a row, or to the heading. */
  const focusOn = useRef<string | "heading">(undefined);

  function show(next: Mention[]) {
    shown.current = next;
    setList(next);
  }

  useLayoutEffect(() => {
    const target = focusOn.current;
    if (!target) return;
    focusOn.current = undefined;
    const element = (target !== "heading" && rowOf(target)) || heading();
    if (!element) return;
    element.tabIndex = -1;
    element.focus();
  }, [list]);

  async function fetchPage(last?: Mention) {
    const after = last ? `&at=${encodeURIComponent(last.at)}&after=${last.id}` : "";
    return (await send<{ data: MentionPage }>(`${MENTIONS}/list?view=${done ? "done" : "waiting"}${after}`)).data;
  }

  /** As many as are on the page, from the first. */
  async function load() {
    const mine = ++turn.current;
    loadedAt.current = clock();
    const size = shown.current.length;
    const found: Mention[] = [];
    let page: MentionPage;
    do {
      page = await fetchPage(found.at(-1));
      found.push(...page.mentions);
    } while (page.has_more && found.length < size && mine === turn.current);
    if (mine !== turn.current) return;
    const ids = new Set(found.map(({ id }) => id));
    const kept = shown.current.filter(({ id }) => writing.current.has(id) && !ids.has(id));
    show([...found, ...kept].sort((a, b) => (isAfter(a, b) === done ? -1 : 1)));
    setHasMore(page.has_more);
    setCount(page.waiting);
  }
  const loadOrSay = () => load().catch(() => notifyProblem("Could not load your mentions. Reload the page to see them."));

  async function showMore() {
    const last = shown.current.at(-1);
    if (loadingMore || !last) return;
    setLoadingMore(true);
    const mine = ++turn.current;
    try {
      const page = await fetchPage(last);
      if (mine !== turn.current) return;
      const known = new Set(shown.current.map(({ id }) => id));
      const more = page.mentions.filter(({ id }) => !known.has(id));
      if (!page.has_more) focusOn.current = more[0]?.id;
      show([...shown.current, ...more]);
      setHasMore(page.has_more);
      setCount(page.waiting);
    } catch {
      notifyProblem("Could not load more mentions. Try again.");
    } finally {
      setLoadingMore(false);
    }
  }

  /** Takes a row away, says why, and goes to the next one, unless the person is somewhere else by now. */
  function left(id: string, text: string, undo = false) {
    const at = shown.current.findIndex((one) => one.id === id);
    const next = shown.current[at + 1]?.id;
    writing.current.delete(id);
    const focused = document.activeElement;
    if (!focused || focused === document.body || rowOf(id)?.contains(focused)) focusOn.current = next ?? "heading";
    setNotice({ text, undo: undo ? id : undefined, before: next });
    setCount((count) => Math.max(0, count + (done ? 1 : -1)));
    show(shown.current.filter((one) => one.id !== id));
    void loadOrSay();
  }

  /** Answers whether it worked. */
  async function mark(id: string, asDone: boolean) {
    try {
      await send(`${MENTIONS}/${id}`, { done: asDone });
      return true;
    } catch (error) {
      const status = error instanceof ReplyError ? error.status : 0;
      if (status === 404) {
        notifyProblem("This message was deleted or changed, or you can't read its channel any more.");
        void loadOrSay();
      } else notifyProblem(status === 409 ? "This project is archived, so nobody can answer there." : "Not saved. Try again.");
      return false;
    }
  }

  async function finish(id: string) {
    if (!(await mark(id, !done))) return;
    if (done) left(id, "Moved back to Waiting.");
    else left(id, "Marked as done.", true);
  }

  async function undo(id: string) {
    if (!(await mark(id, false))) return;
    setNotice({ text: "Back in Waiting.", before: id });
    focusOn.current = id;
    void loadOrSay();
  }

  const onShown = useEffectEvent((fresh: number, quiet: boolean) => {
    if (document.visibilityState !== "visible" || clock() - loadedAt.current < fresh) return;
    void (quiet ? load().catch(() => {}) : loadOrSay());
  });
  useEffect(() => {
    // Going back can show the page as it was, so then it asks at once.
    onShown(5000, false);
    const back = () => onShown(FRESH_MS, true);
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);

  const said = notice && (
    <li key="notice" className="flex min-h-9 flex-wrap items-center gap-x-3 px-3 py-1 text-muted-foreground">
      {/* Read out by the line below, which is there before its text is. */}
      <span aria-hidden="true">{notice.text}</span>
      {notice.undo && (
        <Button variant="outline" onClick={() => undo(notice.undo!)}>
          Undo
        </Button>
      )}
    </li>
  );
  return (
    <section aria-label={done ? "Done" : "Waiting"} className="space-y-4">
      <p role="status" className="sr-only">
        {notice?.text}
      </p>
      {(list.length > 0 || notice) && (
        <ul className="divide-y rounded-lg border bg-card">
          {list.flatMap((mention) => [
            notice?.before === mention.id && said,
            <MentionRow
              key={mention.id}
              mention={mention}
              me={initial.me}
              timeZone={timeZone}
              onFinish={() => finish(mention.id)}
              onWriting={(open) => (open ? writing.current.add(mention.id) : writing.current.delete(mention.id))}
              onAnswered={() => left(mention.id, "Reply sent.")}
            />,
          ])}
          {notice && !list.some(({ id }) => id === notice.before) && said}
        </ul>
      )}
      {list.length === 0 && <p className="text-muted-foreground">{done ? "Nothing here yet." : "No mentions waiting for you."}</p>}
      {hasMore && (
        <Button variant="outline" disabled={loadingMore} onClick={showMore}>
          Show more
        </Button>
      )}
    </section>
  );
}
