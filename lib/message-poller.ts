/**
 * When an open conversation asks for new messages. Every request keeps the database awake, and its free hours are
 * limited, so it asks often only while someone is there, then less, then not at all.
 */
const SECOND = 1000;
export const FAST_MS = 5 * SECOND;
export const SLOW_MS = 15 * SECOND;
/** How long after the last key, tap, scroll or mouse movement each pace lasts. */
export const FAST_FOR_MS = 60 * SECOND;
export const SLOW_FOR_MS = 180 * SECOND;

export function createPoller(check: () => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastActive = Date.now();
  let lastCheck = Date.now();
  let visible = false;
  let running = false;
  let stopped = false;

  const isActive = () => visible && Date.now() - lastActive <= FAST_FOR_MS;

  /** The wait before the next check, or null when nobody has been there for too long by then. */
  function wait() {
    const idle = Date.now() - lastActive;
    if (idle + FAST_MS <= FAST_FOR_MS) return FAST_MS;
    return idle + SLOW_MS <= SLOW_FOR_MS ? SLOW_MS : null;
  }

  function schedule(delay = wait()) {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || !visible || running || delay === null) return;
    timer = setTimeout(run, delay);
  }

  async function run() {
    clearTimeout(timer);
    timer = undefined;
    if (running || stopped || !visible) return;
    running = true;
    lastCheck = Date.now();
    try {
      await check();
    } catch {
      // The next one tries again.
    }
    running = false;
    schedule();
  }

  return {
    isActive,
    /** Someone typed, tapped, scrolled or moved the mouse. After a slow or stopped spell, it asks at once. */
    active() {
      const wasAway = !isActive();
      lastActive = Date.now();
      if (wasAway) schedule(Math.max(0, lastCheck + FAST_MS - Date.now()));
    },
    /** The tab was shown or hidden. Showing it counts as someone being there. */
    show(next: boolean) {
      if (next === visible) return;
      visible = next;
      lastActive = Date.now();
      schedule(0);
    },
    /** Starts with what the page has. `fresh` is false when that is old, as after pressing Back. */
    start(shown: boolean, fresh = true) {
      stopped = false;
      visible = shown;
      lastActive = Date.now();
      lastCheck = Date.now();
      schedule(fresh ? undefined : 0);
    },
    /** Asks now, for the page's own reasons, such as a notification that arrived. */
    now: () => run(),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
export type Poller = ReturnType<typeof createPoller>;
