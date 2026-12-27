"use client";

import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

const Waiting = createContext<{ count: number; setCount: Dispatch<SetStateAction<number>> } | null>(null);

/** Around the Mentions page, so that the number in the list on the left follows what is done on the right. */
export function WaitingProvider({ initial, children }: { initial: number; children: ReactNode }) {
  const [count, setCount] = useState(initial);
  return <Waiting value={{ count, setCount }}>{children}</Waiting>;
}

export function useWaiting() {
  const waiting = useContext(Waiting);
  if (!waiting) throw new Error("useWaiting needs a WaitingProvider");
  return waiting;
}

/** How many mentions wait: the page's own number where it has one, else what the server counted. */
export function WaitingCount({ initial }: { initial: number }) {
  const count = useContext(Waiting)?.count ?? initial;
  if (count === 0) return null;
  return (
    <span className="ml-auto text-xs font-medium text-foreground">
      {count}
      <span className="sr-only"> waiting</span>
    </span>
  );
}
