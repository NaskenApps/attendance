import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationPanel } from "@/app/messages/notification-panel";
import { getPush, pushKeys } from "@/lib/push";
import { makePushKeys } from "../helpers/push-keys";

const root = path.join(__dirname, "..", "..");

describe("the keys", () => {
  afterEach(() => vi.unstubAllEnvs());
  const set = (values: Record<string, string>) => Object.entries(values).forEach(([name, value]) => vi.stubEnv(name, value));

  it("count only when all three are there and look like keys, and without them there is no button", async () => {
    const keys = makePushKeys();
    set(keys);
    expect(pushKeys()).toEqual({ publicKey: keys.VAPID_PUBLIC_KEY, privateKey: keys.VAPID_PRIVATE_KEY, subject: keys.VAPID_SUBJECT });
    for (const name of Object.keys(keys)) {
      for (const bad of ["", "nonsense"]) {
        set({ ...keys, [name]: bad });
        expect(pushKeys(), `${name}=${bad}`).toBeNull();
        expect(await getPush()).toBeNull();
        expect(await NotificationPanel({})).toBeNull();
      }
    }
  });
});

it("asks for permission in one place, when the button is pressed", () => {
  const using = execFileSync("git", ["grep", "-n", "--untracked", "requestPermission", "--", "app", "components", "lib", "public"], { cwd: root, encoding: "utf8" }).trim().split("\n");
  expect(using).toHaveLength(1);
  const text = readFileSync(path.join(root, "app/messages/notifications.tsx"), "utf8");
  expect(text.slice(text.indexOf("async function turnOn()"), text.indexOf("async function turnOff()"))).toContain("Notification.requestPermission()");
  expect(text.match(/turnOn\b/g)).toHaveLength(2);
  expect(text).toContain("onClick={() => press(turnOn)}");
});

describe("the service worker", () => {
  type Page = { url: string; visibilityState: string; postMessage: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn>; navigate: ReturnType<typeof vi.fn> };
  const page = (address: string, visibilityState = "visible"): Page => ({
    url: `https://app.example${address}`, visibilityState, postMessage: vi.fn(), focus: vi.fn(), navigate: vi.fn(async () => ({})),
  });
  const news = { channel: "p1", title: "Priya in Project Alpha", body: "Hello", url: "/messages/p1?m=m1" };
  let handlers: Record<string, (event: object) => void>;
  let pages: Page[];
  let endpoint: string;
  let shown: { close: ReturnType<typeof vi.fn> };
  let registration: { showNotification: ReturnType<typeof vi.fn>; getNotifications: ReturnType<typeof vi.fn>; pushManager: object };
  let openWindow: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    handlers = {};
    pages = [];
    endpoint = "https://fcm.googleapis.com/fcm/send/x";
    shown = { close: vi.fn() };
    registration = { showNotification: vi.fn(), getNotifications: vi.fn(async () => [shown]), pushManager: { getSubscription: async () => ({ endpoint }) } };
    openWindow = vi.fn();
    const self = {
      addEventListener: (type: string, handler: (event: object) => void) => (handlers[type] = handler),
      clients: { matchAll: async () => pages, openWindow },
      registration,
    };
    vm.runInNewContext(readFileSync(path.join(root, "public/sw.js"), "utf8"), { self, URL });
  });
  async function fire(type: string, event: object) {
    let work: Promise<unknown> = Promise.resolve();
    handlers[type]({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  }
  const push = () => fire("push", { data: { json: () => news } });

  it("shows one notification for each channel, which the next one replaces", async () => {
    pages = [page("/messages/p1", "hidden"), page("/messages/p2"), page("/time")];
    await push();
    expect(registration.showNotification).toHaveBeenCalledExactlyOnceWith("Priya in Project Alpha", expect.objectContaining({ body: "Hello", tag: "p1", data: { url: news.url } }));
    for (const one of pages) expect(one.postMessage).not.toHaveBeenCalled();
  });

  it("tells an open conversation to ask at once instead", async () => {
    pages = [page("/messages/p1")];
    await push();
    expect(pages[0].postMessage).toHaveBeenCalledExactlyOnceWith({ type: "messages" });
    expect(registration.showNotification).not.toHaveBeenCalled();
  });

  it("in Safari also shows it and takes it away, or Safari would end the subscription", async () => {
    endpoint = "https://web.push.apple.com/x";
    pages = [page("/messages/p1")];
    await push();
    expect(pages[0].postMessage).toHaveBeenCalledOnce();
    expect(registration.showNotification).toHaveBeenCalledExactlyOnceWith(news.title, expect.objectContaining({ silent: true, renotify: false }));
    expect(shown.close).toHaveBeenCalledOnce();
  });

  it("opens the message, in a page of Messages when there is one", async () => {
    const click = () => fire("notificationclick", { notification: { close: vi.fn(), data: { url: news.url } } });
    pages = [page("/time"), page("/messages/p2")];
    await click();
    expect(pages[1].navigate).toHaveBeenCalledExactlyOnceWith(news.url);
    expect(pages[0].navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    // Something may be half written there, so it is left alone.
    pages = [page("/time")];
    await click();
    expect(pages[0].navigate).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledExactlyOnceWith(news.url);
  });
});
