// 📦 Keeps a copy of the app on the phone so it works without internet.
// It asks the website for the newest files first, and uses the copy if offline.

const CACHE = "sparkle-quiz";
const FILES = ["./", "style.css", "questions.js", "app.js", "manifest.json", "icon-180.png", "icon-192.png", "icon-512.png"];

// Only keep real app files. Free hosts sometimes send a "checking your browser"
// page instead, and we don't want to save that by mistake.
async function keep(request, response) {
  if (!response.ok) return;
  const type = response.headers.get("content-type") || "";
  if (type.includes("text/html")) {
    const text = await response.clone().text();
    if (!text.includes("sparkle-quiz-app")) return;
  }
  const cache = await caches.open(CACHE);
  await cache.put(request, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all(FILES.map(async (file) => keep(file, await fetch(file))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(self.location.origin)) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        event.waitUntil(keep(request, response.clone()));
        return response;
      })
      .catch(async () => {
        const saved = await caches.match(request, { ignoreSearch: true });
        return saved || Response.error();
      })
  );
});
