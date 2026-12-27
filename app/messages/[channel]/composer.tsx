"use client";

import { SendHorizontal } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { matchPeople, MAX_MESSAGE, mentionBeing, messageLength, withIds, type ChannelPerson } from "@/lib/messages";

type Props = {
  id: string;
  label: string;
  people: ChannelPerson[];
  initial?: string;
  /** Given the text as it is stored, with ids for mentions. */
  onSubmit: (body: string) => void;
  /** Only when changing a message that was sent. */
  onCancel?: () => void;
  autoFocus?: boolean;
};

/** Where a message is written. Enter sends, Shift and Enter makes a new line, and @ offers the people in the channel. */
export function Composer({ id, label, people, initial = "", onSubmit, onCancel, autoFocus }: Props) {
  const [text, setText] = useState(initial);
  const [cursor, setCursor] = useState(initial.length);
  const [chosen, setChosen] = useState(0);
  // Where the "@" was for which Escape closed the list.
  const [closedAt, setClosedAt] = useState<number>();
  const field = useRef<HTMLTextAreaElement>(null);
  const listId = useId();

  const typing = mentionBeing(text, cursor);
  const offered = typing && typing.start !== closedAt ? matchPeople(people, typing.query) : [];
  const picked = offered[Math.min(chosen, offered.length - 1)];
  const body = withIds(text.trim(), people);
  const length = messageLength(body);
  const canSend = length > 0 && length <= MAX_MESSAGE;

  function submit() {
    if (!canSend) return;
    onSubmit(body);
    if (!onCancel) {
      setText("");
      setCursor(0);
      field.current?.focus();
    }
  }

  function mention(person: ChannelPerson) {
    if (!typing) return;
    const before = `${text.slice(0, typing.start)}@${person.name} `;
    // At once, so that whatever is typed next goes after the name and not where the cursor was.
    flushSync(() => {
      setText(before + text.slice(cursor));
      setCursor(before.length);
      setChosen(0);
    });
    field.current?.focus();
    field.current?.setSelectionRange(before.length, before.length);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // While a word is still being composed, such as in Hindi or Japanese, Enter chooses it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (picked) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : offered.length - 1;
        return setChosen((offered.indexOf(picked) + step) % offered.length);
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        return mention(picked);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        return setClosedAt(typing?.start);
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
    if (event.key === "Escape") onCancel?.();
  }

  return (
    <form
      className="relative"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {picked && (
        <ul id={listId} role="listbox" aria-label="People to mention" className="absolute bottom-full left-0 z-10 mb-1 w-72 max-w-full rounded-lg border bg-popover p-1">
          {offered.map((person) => (
            <li
              key={person.id}
              id={`${listId}-${person.id}`}
              role="option"
              aria-selected={person === picked}
              className="flex min-h-9 cursor-default items-center rounded-md px-2 break-words aria-selected:bg-accent pointer-coarse:min-h-11"
              // The field keeps its focus, so typing goes on after choosing.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => mention(person)}
            >
              {person.name}
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <Textarea
          ref={field}
          id={id}
          rows={1}
          autoFocus={autoFocus}
          value={text}
          className="field-sizing-content max-h-48 min-h-9 resize-none pointer-coarse:min-h-11"
          onChange={(event) => {
            setText(event.currentTarget.value);
            setCursor(event.currentTarget.selectionStart);
            setChosen(0);
            setClosedAt(undefined);
          }}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          aria-describedby={`message-box-help ${id}-count`}
          aria-autocomplete="list"
          aria-controls={picked && listId}
          aria-activedescendant={picked && `${listId}-${picked.id}`}
        />
        {onCancel ? (
          <>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSend}>
              Save
            </Button>
          </>
        ) : (
          <Button type="submit" size="icon" className="min-h-9" aria-label="Send" disabled={!canSend}>
            <SendHorizontal />
          </Button>
        )}
      </div>
      <p id={`${id}-count`} className={`text-xs empty:hidden ${length > MAX_MESSAGE ? "text-destructive" : "text-muted-foreground"}`}>
        {length > MAX_MESSAGE - 500 && `${length.toLocaleString("en")} of ${MAX_MESSAGE.toLocaleString("en")} characters`}
      </p>
    </form>
  );
}
