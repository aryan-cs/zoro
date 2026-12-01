// Zoro's service worker, push part (imported by the generated one). The rest timer's notifications
// are Declarative Web Push messages marked mutable. iOS shows them itself: it hands this worker the
// proposed notification as event.notification and shows it once the event is done, stamped with when
// it arrived, so the app can close it once it's 30 seconds old (without that, iOS counts from when
// the app lists it: src/ui/restPush.ts). Browsers without Declarative Web Push send the JSON, shown
// here. Tapping one opens the app.
self.addEventListener('push', (event) => {
  if (event.notification) return; // iOS shows the proposed one as it is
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

