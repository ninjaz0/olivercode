const validId = (value) => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
const messages = ["有任务做完了", "有方案等你看", "有任务等你处理", "有任务需要查看"];
const shares = new Map();
self.addEventListener("install", (event) =>
  event.waitUntil(caches.open(version).then((cache) => cache.addAll(shell))),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("oc-shell-") && name !== version) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === "POST" && url.pathname === "/share" && req.mode === "navigate") {
    event.respondWith(
      (async () => {
        const data = await req.formData();
        const id = crypto.randomUUID();
        shares.clear();
        shares.set(id, {
          photos: data
            .getAll("photos")
            .filter((f) => f instanceof File)
            .slice(0, 9),
          text: data.get("text"),
        });
        setTimeout(() => shares.delete(id), 60000);
        return Response.redirect(new URL(`/#share=${id}`, self.location.origin), 303);
      })(),
    );
    return;
  }
  if (req.method !== "GET" || url.search || !shell.includes(url.pathname)) return;
  event.respondWith(
    caches.open(version).then(async (cache) => (await cache.match(url.pathname)) ?? fetch(req)),
  );
});
self.addEventListener("message", (event) => {
  if (event.data?.type === "clear") {
    shares.clear();
    return;
  }
  const id = event.data?.share;
  if (validId(id) && shares.has(id)) {
    event.source.postMessage({ type: "share", ...shares.get(id) });
    shares.delete(id);
  }
});
self.addEventListener("push", (event) => {
  const m = event.data?.json();
  if (!validId(m?.locator) || !messages.includes(m.body)) return;
  event.waitUntil(
    self.registration.showNotification("OliverCode", {
      body: m.body,
      tag: m.event,
      icon: "/icon192.png",
      data: m.locator,
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = event.notification.data;
  if (!validId(id)) return;
  event.waitUntil(
    (async () => {
      const [client] = await self.clients.matchAll({ type: "window" });
      if (client) {
        client.postMessage({ type: "notice", locator: id });
        await client.focus().catch(() => {});
      } else await self.clients.openWindow(`/#notice=${id}`);
    })(),
  );
});
