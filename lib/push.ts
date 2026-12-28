import "server-only";
import { sendNotification } from "web-push";
import { createClient } from "@/lib/database/server";
import { claimMessagePush, dropPushSubscription } from "@/lib/privileged";

/** The keys this site signs notifications with, or null when they are missing or not keys. Then there are none. */
export function pushKeys() {
  const { VAPID_PUBLIC_KEY: publicKey = "", VAPID_PRIVATE_KEY: privateKey = "", VAPID_SUBJECT: subject = "" } = process.env;
  const complete = /^[\w-]{87}$/.test(publicKey) && /^[\w-]{43}$/.test(privateKey) && /^(mailto:.+@.+|https:\/\/.+)$/.test(subject);
  return complete ? { publicKey, privateKey, subject } : null;
}

/** What the "Turn on notifications" button needs. Null hides it. */
export async function getPush() {
  const keys = pushKeys();
  if (!keys) return null;
  const { data } = await (await createClient()).rpc("has_push_subscription");
  return { publicKey: keys.publicKey, on: data === true };
}

/**
 * Notifies whoever should hear about a new message. Call it after the answer is sent: a slow push service must not
 * hold up the sender. It never throws, because the message is already sent.
 */
export async function pushMessage(messageId: string) {
  const vapidDetails = pushKeys();
  if (!vapidDetails) return;
  try {
    const push = await claimMessagePush(messageId);
    if (!push || push.to.length === 0) return;
    const channel = push.project_id ?? "everyone";
    const payload = JSON.stringify({
      channel,
      title: `${push.sender} in ${push.channel}`,
      body: push.text,
      url: `/messages/${channel}?m=${messageId}`,
    });
    // A device that was off gets only the last one of each channel, and nothing older than a day.
    const options = { vapidDetails, timeout: 10_000, TTL: 24 * 60 * 60, topic: channel.replaceAll("-", "") };
    await Promise.all(
      push.to.map(async ({ endpoint, p256dh, auth }) => {
        try {
          await sendNotification({ endpoint, keys: { p256dh, auth } }, payload, options);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) await dropPushSubscription(endpoint);
          // Never the address: whoever has it can reach that browser.
          else console.error("Notification not sent:", status ?? "no answer");
        }
      }),
    );
  } catch {
    console.error("Notifications not sent");
  }
}
