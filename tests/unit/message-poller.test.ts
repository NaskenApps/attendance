import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPoller } from "@/lib/message-poller";

const second = 1000;
let check: ReturnType<typeof vi.fn<() => Promise<unknown>>>;
let poller: ReturnType<typeof createPoller>;
/** The seconds after the start at which it asked. */
let asked: number[];

beforeEach(() => {
  vi.useFakeTimers();
  const start = Date.now();
  asked = [];
  check = vi.fn(async () => void asked.push((Date.now() - start) / second));
  poller = createPoller(check);
  poller.start(true);
});
afterEach(() => {
  poller.stop();
  vi.useRealTimers();
});

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * second);

describe("how often an open conversation asks", () => {
  it("every 5 seconds for a minute, every 15 up to 3 minutes, then not at all", async () => {
    await pass(60);
    expect(asked).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
    await pass(120);
    expect(asked.slice(12)).toEqual([75, 90, 105, 120, 135, 150, 165, 180]);
    await pass(24 * 60 * 60);
    expect(asked).toHaveLength(20);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays at 5 seconds while someone is there", async () => {
    for (let half = 0; half < 20; half += 1) {
      await pass(30);
      poller.active();
    }
    expect(asked).toHaveLength(120);
  });

  it("asks at once when someone comes back after it slowed down or stopped", async () => {
    await pass(600);
    asked.length = 0;
    poller.active();
    await pass(0);
    expect(asked).toEqual([600]);
    await pass(10);
    expect(asked).toEqual([600, 605, 610]);

    await pass(84); // Slowed: the last one was at 690, so the next would be at 705.
    asked.length = 0;
    poller.active();
    await pass(1);
    expect(asked).toEqual([695]);
  });

  it("asks no more often than every 5 seconds, however much the mouse moves", async () => {
    for (let tenth = 0; tenth < 300; tenth += 1) {
      await vi.advanceTimersByTimeAsync(100);
      poller.active();
    }
    expect(asked).toEqual([5, 10, 15, 20, 25, 30]);
  });

  it("doesn't take an answer with new messages for someone being there", async () => {
    check.mockImplementation(async () => ({ messages: ["one more"] }));
    await pass(60 * 60);
    expect(check).toHaveBeenCalledTimes(20);
  });

  it("stops while the tab is hidden, and asks at once when it is shown again", async () => {
    await pass(5);
    poller.show(false);
    await pass(3600);
    expect(asked).toEqual([5]);
    poller.active(); // Nobody can be there in a hidden tab.
    await pass(60);
    expect(asked).toEqual([5]);
    poller.show(true);
    await pass(0);
    expect(asked).toEqual([5, 3665]);
    await pass(5);
    expect(asked).toEqual([5, 3665, 3670]);
  });

  it("waits for a slow answer before asking again, and goes on after a failure", async () => {
    let finish = () => {};
    check.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    await pass(20);
    expect(check).toHaveBeenCalledTimes(1);
    finish();
    await pass(5);
    expect(check).toHaveBeenCalledTimes(2);
    check.mockRejectedValueOnce(new Error("offline"));
    await pass(10);
    expect(check).toHaveBeenCalledTimes(4);
  });

  it("never starts again once the page is left, even if an answer arrives later", async () => {
    let finish = () => {};
    check.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    await pass(5);
    poller.stop();
    finish();
    poller.active();
    await pass(600);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("asks at once when what the page shows is old", async () => {
    poller.stop();
    const again = createPoller(check);
    again.start(true, false);
    await pass(0);
    expect(asked).toEqual([0]);
    again.stop();
  });
});
