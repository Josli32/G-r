'use strict';
// Service worker: tar emot notiser (Web Push) och visar dem, även när appen är stängd.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Gör', {
    body: d.body || '',
    icon: '/icon-192.png',
    tag: d.tag || 'gor',
    renotify: true,
    data: { url: d.url || '/#idag' },
  }));
});

// Tryck på notisen: öppna appen (eller visa den om den redan är öppen)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue;
      try { await w.focus(); if ('navigate' in w) await w.navigate(url); return; } catch {}
    }
    await self.clients.openWindow(url);
  })());
});
