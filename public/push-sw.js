// Zoro's service worker, push part (imported by the generated one). The rest timer's notifications
// are Declarative Web Push messages marked mutable: iOS hands them here to show (and shows them by
// itself if this can't), so they're ones this worker made, which it can clear away again once the
// next set starts. Tapping one opens the app.
self.addEventListener('push', (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { notification: { title: 'Zoro', body: event.data ? event.data.text() : '' } };
  }
  const n = msg.notification || {};
  event.waitUntil(self.registration.showNotification(n.title || 'Zoro', { body: n.body || undefined, tag: n.tag, data: { url: n.navigate }, icon: 'icon-192.png' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
      const open = all.find((c) => c.url.startsWith(self.registration.scope));
      if (!open) return self.clients.openWindow(url);
      // Already open: it goes where the link says (a rest's workout) without reloading.
      open.postMessage({ open: url });
      return open.focus();
    }),
  );
});

// The rest is over or gone (the next set started, or it was skipped): the app says so, and its
// notifications are cleared away (the page clears them too; iOS lists them more reliably here).
const isRest = (n) => (n.tag || '').startsWith('rest') || /^Your rest/.test(n.title || '');
self.addEventListener('message', (event) => {
  if (!event.data || !event.data.clearRest) return;
  event.waitUntil(self.registration.getNotifications().then((shown) => shown.forEach((n) => isRest(n) && n.close())));
});
