"use client";

import { SendHorizontal } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { answerKey, keepChosen, knownNames, matchPeople, MAX_MESSAGE, mentionBeing, messageLength, readMentions, toTyped, type ChannelPerson } from "@/lib/messages";

type Props = {
  id: string;
  label: string;
  /** Null while they are still loading: until then a typed name can't be worked out, so nothing is sent. */
  people: ChannelPerson[] | null;
  /** A message to change, as it is stored. */
  initial?: string;
  /** Given the text as it is stored, with ids for mentions. */
  onSubmit: (body: string) => void;
  /** For a box that opens and closes. It keeps its text until it is closed, and has its buttons in words. */
  onCancel?: () => void;
  submitLabel?: string;
  /** While the text is being sent. */
  busy?: boolean;
  autoFocus?: boolean;
  /** Whose "-help" line says who can read it. */
  helpFor?: string;
};

const nobody: ChannelPerson[] = [];

/** Where a message is written. Enter sends, Shift and Enter makes a new line, and @ offers the people in the channel. */
export function Composer({ id, label, people: loaded, initial = "", onSubmit, onCancel, submitLabel = "Save", busy = false, autoFocus, helpFor = "message-box" }: Props) {
  const people = loaded ?? nobody;
  const [start] = useState(() => toTyped(initial, Object.fromEntries(people.map((person) => [person.id, person.name]))));
  const [text, setText] = useState(start.text);
  const [names, setNames] = useState(start.chosen);
  const [cursor, setCursor] = useState(start.text.length);
  // Who was meant by a name that fits several people, once someone tried to send it.
  const [asking, setAsking] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string | null>>({});
  const [chosen, setChosen] = useState(0);
  // Where the "@" was for which Escape closed the list.
  const [closedAt, setClosedAt] = useState<number>();
  const field = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const known = useMemo(() => knownNames(people), [people]);

  const typing = mentionBeing(text, cursor);
  const offered = typing && typing.start !== closedAt ? matchPeople(people, typing.query) : [];
  const picked = offered[Math.min(chosen, offered.length - 1)];
  const { body, unclear } = readMentions(text, known, names, answers);
  const question = asking ? unclear[0] : undefined;
  const length = messageLength(body);
  const canSend = loaded !== null && !busy && length > 0 && length <= MAX_MESSAGE;

  function change(next: string) {
    setNames(keepChosen(text, next, names));
    setText(next);
    setChosen(0);
    // A changed text may mean someone else.
    setAsking(false);
    setAnswers({});
  }

  function submit(given = answers) {
    if (!canSend) return;
    const read = readMentions(text, known, names, given);
    if (read.unclear.length > 0) return setAsking(true);
    setAsking(false);
    onSubmit(read.body);
    if (!onCancel) {
      change("");
      setCursor(0);
    }
    field.current?.focus();
  }

  function answer(id: string | null) {
    if (!question) return;
    const given = { ...answers, [answerKey(question)]: id };
    setAnswers(given);
    submit(given);
  }

  function mention(person: ChannelPerson) {
    if (!typing) return;
    const before = `${text.slice(0, typing.start)}@${person.name} `;
    const next = before + text.slice(cursor);
    const name = { start: typing.start, end: before.length - 1, id: person.id };
    // At once, so that whatever is typed next goes after the name and not where the cursor was.
    flushSync(() => {
      change(next);
      setNames([...keepChosen(text, next, names).filter(({ start, end }) => end <= name.start || start >= name.end), name]);
      setCursor(before.length);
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
      {question && (
        <div
          key={answerKey(question)}
          role="group"
          aria-labelledby={`${id}-question`}
          className="mb-2 rounded-lg border bg-popover p-2"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setAsking(false);
            field.current?.focus();
          }}
        >
          <p id={`${id}-question`} className="font-medium break-words">
            Who do you mean by @{question.typed}?
          </p>
          <ul className="mt-1 max-h-48 overflow-y-auto">
            {[...question.people, { id: null, name: "Nobody, send it as text" }].map((person, index) => (
              <li key={person.id}>
                <Button
                  variant="ghost"
                  // Straight to the first answer, so that it takes no more than Tab and Enter.
                  autoFocus={index === 0}
                  aria-describedby={index === 0 ? `${id}-question` : undefined}
                  className={`w-full justify-start text-left break-words whitespace-normal focus-visible:-outline-offset-2 ${person.id ? "text-foreground" : ""}`}
                  onClick={() => answer(person.id)}
                >
                  {person.name}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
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
          readOnly={busy}
          value={text}
          className="field-sizing-content max-h-48 min-h-9 resize-none pointer-coarse:min-h-11"
          onChange={(event) => {
            change(event.currentTarget.value);
            setCursor(event.currentTarget.selectionStart);
            setClosedAt(undefined);
          }}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          aria-describedby={`${helpFor}-help ${id}-count`}
          aria-autocomplete="list"
          aria-controls={picked && listId}
          aria-activedescendant={picked && `${listId}-${picked.id}`}
        />
        {onCancel ? (
          <>
            <Button variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSend}>
              {submitLabel}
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
