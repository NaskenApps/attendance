"use client";

import { CornerUpLeft, Ellipsis, ListPlus, Pencil, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PersonAvatar } from "@/components/person";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatMoment } from "@/lib/dates";
import { Markdown } from "@/lib/markdown";
import { EDIT_MINUTES, withNames, type Message } from "@/lib/messages";

type Shown = Pick<Message, "id" | "author" | "body" | "mentions" | "reply" | "at" | "edited">;

/** Who and when, the quoted message, the text, and whatever is under it. A message straight after another by the same person has no name of its own. */
export function MessageBody({ message, channel, me, compact, timeZone, onOpenReply, children, footer }: {
  message: Shown;
  /** Where it was sent, for a list with several channels. Its day is then with the time. */
  channel?: string;
  /** The viewer, whose own mention stands out. */
  me?: string;
  compact: boolean;
  timeZone: string;
  onOpenReply?: (id: string) => void;
  /** In place of the text, such as the box to change it. */
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const { author, body, reply, mentions, edited, at } = message;
  // "26 Dec 2026, 9:30 am": the day is above the messages of that day.
  const moment = formatMoment(at, timeZone);
  const time = channel ? moment : moment.split(", ").at(-1);
  return (
    <div className="flex min-w-0 flex-1 gap-2">
      <div className="w-7 shrink-0 pt-0.5">{!compact && <PersonAvatar name={author} />}</div>
      <div className="min-w-0 flex-1">
        <p className={compact ? "sr-only" : "flex flex-wrap items-baseline gap-x-2"}>
          <span className="font-medium break-words">{author}</span>
          {channel && <span className="text-xs break-words text-muted-foreground">in {channel}</span>}
          <time dateTime={at} className="text-xs text-muted-foreground">
            {time}
          </time>
        </p>
        {reply && (
          <button
            type="button"
            onClick={() => onOpenReply?.(reply.id)}
            className="my-0.5 block w-full cursor-pointer border-l-2 pl-2 text-left text-xs text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
          >
            <span className="sr-only">In answer to </span>
            <span className="font-medium">{reply.author}</span>
            <span className="line-clamp-2 break-words">{reply.text ?? "Message deleted"}</span>
          </button>
        )}
        {children ?? (body === null ? <p className="text-muted-foreground italic">Message deleted</p> : <Markdown source={body} mentions={mentions} me={me} />)}
        {edited && body !== null && !children && <span className="text-xs text-muted-foreground">edited</span>}
        {footer}
      </div>
    </div>
  );
}

/** Said beside every box that writes to a channel. */
export function WhoReads({ id }: { id: string }) {
  return (
    <p id={id} className="text-xs text-muted-foreground">
      Everyone in this channel can read this, including its managers and the Owner.
    </p>
  );
}

/** What can be done with a message. The database decides again on each. */
export function MessageMenu({ message, mine, archived, canModerate, onReply, onEdit, onDelete, onWorkItem }: {
  message: Message;
  mine: boolean;
  archived: boolean;
  canModerate: boolean;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** Left out where there is no project to make one in. */
  onWorkItem?: () => void;
}) {
  // Taken when the menu opens, because a message can be changed only for a while.
  const [openedAt, setOpenedAt] = useState(0);
  const canEdit = mine && !archived && openedAt - Date.parse(message.at) < EDIT_MINUTES * 60_000;
  const canDelete = mine || canModerate;
  if (message.body === null || (archived && !canDelete)) return null;
  return (
    <DropdownMenu onOpenChange={(open) => open && setOpenedAt(Date.now())}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="self-start opacity-60 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100" aria-label={`More for ${mine ? "your message" : `${message.author}'s message`}: ${withNames(message.body, message.mentions).slice(0, 40)}`}>
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      {/* Reply and Edit move to a text box, so the button must not take the focus back. */}
      <DropdownMenuContent align="end" className="min-w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
        {!archived && (
          <DropdownMenuItem onSelect={onReply}>
            <CornerUpLeft aria-hidden="true" />
            Reply
          </DropdownMenuItem>
        )}
        {onWorkItem && !archived && (
          <DropdownMenuItem onSelect={onWorkItem}>
            <ListPlus aria-hidden="true" />
            Make a work item
          </DropdownMenuItem>
        )}
        {canEdit && (
          <DropdownMenuItem onSelect={onEdit}>
            <Pencil aria-hidden="true" />
            Edit
          </DropdownMenuItem>
        )}
        {canDelete && (
          <DropdownMenuItem onSelect={onDelete}>
            <Trash2 aria-hidden="true" />
            Delete
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
