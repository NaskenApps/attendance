"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { channelPath, whyNotSent, type ChannelPerson, type Mention, type Message } from "@/lib/messages";
import { ReplyError, send } from "@/lib/send";
import { Composer } from "../[channel]/composer";
import { MessageBody, WhoReads } from "../[channel]/message-row";

type Props = {
  mention: Mention;
  me: string;
  timeZone: string;
  /** Done, or back to Waiting. */
  onFinish: () => Promise<void>;
  onWriting: (open: boolean) => void;
  onAnswered: () => void;
};

const states = { waiting: "", answered: "You answered this.", done: "You marked this as done.", archived: "This project is archived, so nobody can answer there." };
const problems: Record<number, string> = { ...whyNotSent, 400: "The message may have been deleted.", 403: "You can't read this channel any more." };

/** One mention, with what can be done about it. */
export function MentionRow({ mention, me, timeZone, onFinish, onWriting, onAnswered }: Props) {
  const { id, author, channel, project_id, archived, state } = mention;
  const router = useRouter();
  const path = channelPath(project_id);
  const [busy, setBusy] = useState(false);
  /** The answer's id, made when it is started and kept until it is sent, so trying again can't send it twice. */
  const [reply, setReply] = useState<string>();
  const [people, setPeople] = useState<ChannelPerson[] | null>(null);
  const [noPeople, setNoPeople] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function loadPeople() {
    setNoPeople(false);
    try {
      setPeople((await send<{ data: ChannelPerson[] }>(`${path}/people`)).data);
    } catch {
      setNoPeople(true);
    }
  }

  function open() {
    setReply(crypto.randomUUID());
    setProblem(undefined);
    onWriting(true);
    if (!people) void loadPeople();
  }

  function close() {
    setReply(undefined);
    onWriting(false);
    document.querySelector<HTMLElement>(`[data-mention="${id}"]`)?.focus();
  }

  async function submit(body: string) {
    setBusy(true);
    setProblem(undefined);
    try {
      const { data } = await send<{ data: Message }>(`${path}/messages`, { id: reply, body, reply_to: id });
      // An earlier try was saved, its answer got lost, and the text was changed since.
      if (data.body !== body) await send(`${path}/messages/${reply}`, { body });
      onAnswered();
    } catch (error) {
      setProblem((error instanceof ReplyError && problems[error.status]) || "Your text is still here.");
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    await onFinish();
    setBusy(false);
  }

  return (
    <li data-mention={id} tabIndex={-1} className="space-y-2 p-3 focus-visible:-outline-offset-2">
      <MessageBody message={mention} channel={channel} me={me} compact={false} timeZone={timeZone} onOpenReply={(quoted) => router.push(`${path}?m=${quoted}`)} />
      <div className="space-y-2 sm:pl-9">
        {state !== "waiting" && <p className="text-xs text-muted-foreground">{states[state]}</p>}
        {reply && (
          <div className="space-y-1">
            <WhoReads id={`reply-${id}-help`} />
            <Composer
              id={`reply-${id}`}
              label={`Reply to ${author} in ${channel}`}
              helpFor={`reply-${id}`}
              people={people}
              autoFocus
              busy={busy}
              submitLabel={busy ? "Sending…" : problem === undefined ? "Send" : "Try again"}
              onCancel={close}
              onSubmit={submit}
            />
            {problem !== undefined && (
              <p role="alert" className="text-destructive">
                Not sent. {problem}
              </p>
            )}
            {!people && !noPeople && <p className="text-xs text-muted-foreground">Loading the people in this channel. Then you can send.</p>}
            {noPeople && (
              <p role="alert" className="flex flex-wrap items-center gap-x-3 text-destructive">
                Could not load the people in this channel.
                <button type="button" className="link min-h-9 cursor-pointer pointer-coarse:min-h-11" onClick={loadPeople}>
                  Try again
                </button>
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {/* Not while an answer is being written, which either of them would throw away. */}
          {state === "waiting" && !reply && (
            <>
              <Button variant="outline" disabled={busy} onClick={open}>
                Reply<span className="sr-only"> to {author}</span>
              </Button>
              <Button variant="outline" disabled={busy} onClick={finish}>
                Done
              </Button>
            </>
          )}
          {state !== "waiting" && !archived && (
            <Button variant="outline" disabled={busy} onClick={finish}>
              Move back to Waiting
            </Button>
          )}
          <Link href={`${path}?m=${id}`} prefetch={false} className={buttonVariants({ variant: "ghost" })}>
            Open in channel
          </Link>
        </div>
      </div>
    </li>
  );
}
