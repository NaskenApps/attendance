"use client";

import { useEffect, useState } from "react";
import { SelectField } from "@/components/field";
import { Button } from "@/components/ui/button";
import { notifyProblem } from "@/components/ui/sonner";
import type { Channel, Choice } from "@/lib/messages";
import { chooseNotifications, turnOffNotifications, turnOnNotifications } from "./notification-actions";

type State = "checking" | "unsupported" | "blocked" | "off" | "on";

const canNotify = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** Whether this browser gets notifications: the server knows it, and the browser still allows it. */
async function look(on: boolean): Promise<State> {
  if (!canNotify()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (!on || Notification.permission !== "granted") return "off";
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ? "on" : "off";
}

/** Asks for permission only when it is pressed. Each browser is turned on by itself. */
export function NotificationSwitch({ publicKey, on }: { publicKey: string; on: boolean }) {
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let left = false;
    look(on).then(
      (found) => !left && setState(found),
      () => !left && setState("off"),
    );
    return () => {
      left = true;
    };
  }, [on]);

  async function turnOn() {
    // First, while the press still counts: Safari asks for nothing else.
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return setState(permission === "denied" ? "blocked" : "off");
    await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    const { pushManager } = await navigator.serviceWorker.ready;
    // A new address each time, so that one from an earlier sign-in here reaches nobody.
    await (await pushManager.getSubscription())?.unsubscribe();
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    const { error } = await turnOnNotifications(subscription.toJSON());
    if (error) {
      await subscription.unsubscribe();
      return notifyProblem(error);
    }
    setState("on");
  }

  async function turnOff() {
    const { error } = await turnOffNotifications();
    if (error) return notifyProblem(error);
    setState("off");
    const registration = await navigator.serviceWorker.getRegistration("/");
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
  }

  async function press(change: () => Promise<unknown>) {
    setBusy(true);
    try {
      await change();
    } catch {
      notifyProblem("Could not change notifications in this browser. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking") return <div className="min-h-9 pointer-coarse:min-h-11" />;
  if (state === "unsupported")
    return (
      <p className="text-xs text-muted-foreground">
        This browser can&apos;t show notifications. On an iPhone or iPad, add the app to the Home Screen first and open it from there.
      </p>
    );
  if (state === "blocked") return <p className="text-xs text-muted-foreground">Notifications are blocked in this browser. Allow them in its settings for this site, then reload the page.</p>;
  return state === "on" ? (
    <Button variant="outline" disabled={busy} onClick={() => press(turnOff)}>
      Turn off notifications
    </Button>
  ) : (
    <Button variant="outline" disabled={busy} onClick={() => press(turnOn)}>
      Turn on notifications
    </Button>
  );
}

const options: { value: Choice; label: string }[] = [
  { value: "all", label: "All messages" },
  { value: "mentions", label: "Mentions and replies" },
  { value: "off", label: "Off" },
];

/** What to hear about in one channel, on every browser the person turned on. Saved as soon as it is chosen. */
export function ChannelChoice({ channel, label }: { channel: Pick<Channel, "project_id" | "choice">; label: string }) {
  const [choice, setChoice] = useState<string>(channel.choice ?? "mentions");
  return (
    <SelectField
      id={`notify-${channel.project_id ?? "everyone"}`}
      label={label}
      options={options}
      value={choice}
      onValueChange={async (next) => {
        setChoice(next);
        const { error } = await chooseNotifications(channel.project_id, next).catch(() => ({ error: "Could not save your choice. Try again." }));
        if (!error) return;
        setChoice(choice);
        notifyProblem(error);
      }}
    />
  );
}
