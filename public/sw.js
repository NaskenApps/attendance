// Shows notifications for Messages. It keeps nothing and answers no requests: the app always comes from the network.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => event.waitUntil(arrived(event.data?.json())));

async function arrived(news) {
  if (!news) return;
  // One for each channel: a new one takes the place of the last.
  const options = { body: news.body, tag: news.channel, renotify: true, icon: "/icon-192.png", data: { url: news.url } };
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const reading = pages.filter((page) => page.visibilityState === "visible" && new URL(page.url).pathname === `/messages/${news.channel}`);
  if (reading.length === 0) return self.registration.showNotification(news.title, options);

  // Someone has the conversation in front of them: it asks at once, and no notification is needed.
  for (const page of reading) page.postMessage({ type: "messages" });
  // Safari ends a subscription after three pushes that showed nothing, even then. So there it is shown and taken away.
  const subscription = await self.registration.pushManager.getSubscription();
  if (!subscription || !new URL(subscription.endpoint).hostname.endsWith(".push.apple.com")) return;
  await self.registration.showNotification(news.title, { ...options, renotify: false, silent: true });
  for (const shown of await self.registration.getNotifications({ tag: news.channel })) shown.close();
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data.url));
});

async function open(url) {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // Only a page of Messages is reused. Another one may hold something half written.
  const page = pages.find((one) => /^\/messages(\/|$)/.test(new URL(one.url).pathname));
  if (page) {
    try {
      await page.focus();
      if (await page.navigate(url)) return;
    } catch {
      // Not under this worker's control yet: a new window does it.
    }
  }
  await self.clients.openWindow(url);
}
