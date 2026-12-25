// Push nese jen obecný titulek, podrobnosti si aplikace stáhne po otevření.
self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification(event.data?.text() || 'MSANITA', {
      body: 'Otevřete aplikaci pro podrobnosti.',
      icon: 'icon-192.png',
      lang: 'cs',
    }),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.startsWith(self.registration.scope));
      return open ? open.focus() : clients.openWindow(self.registration.scope);
    }),
  );
});
