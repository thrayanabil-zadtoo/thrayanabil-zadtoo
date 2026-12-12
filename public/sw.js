self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Receive Web Push background notifications even when the phone screen is locked or browser is closed
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {
      title: 'ZAD FX | إشعار تداول',
      body: event.data ? event.data.text() : 'لديك تحديث جديد في قناة الإشارات'
    };
  }

  const title = data.title || 'ZAD FX | إشعار تداول';
  const isUrgentSignal = data.type === 'new_signal' || data.type === 'incoming_call';
  const options = {
    body: data.body || 'إشارة تداول جديدة متاحة الآن',
    icon: data.senderPhoto || '/assets/aistudio/IMG_________________f20fed62.png',
    badge: '/assets/aistudio/IMG_________________f20fed62.png',
    tag: data.messageId || data.eventId || ('zadfx_push_' + Date.now()),
    renotify: true,
    requireInteraction: isUrgentSignal,
    vibrate: isUrgentSignal ? [260, 100, 260, 100, 260] : [180, 80, 180],
    data: { url: data.url || '/' }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
