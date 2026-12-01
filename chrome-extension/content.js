// Diğer eklentinin document üzerinden yaydığı KEYS olayını doğrudan dinler
document.addEventListener("__ext_response", (event) => {
  const detail = event && event.detail;
  if (!detail || detail.type !== "KEYS" || !detail.body) return;

  const keysList = detail.body.keys;
  if (!Array.isArray(keysList)) return;

  for (const item of keysList) {
    if (item && item.kid && item.k) {
      const pair = `${String(item.kid).trim()}:${String(item.k).trim()}`.toLowerCase();
      if (/^[a-f0-9]{32}:[a-f0-9]{32}$/.test(pair)) {
        chrome.runtime.sendMessage({
          type: "SAVE_KEY",
          key: pair
        }).catch(() => {});
      }
    }
  }
}, true);

// Sayfa başlığı ve (gerekirse) sayfa bağlamından manifest okuma desteği
if (window === window.top) {
  const GENERIC_TITLE_RE = /^(tivibu|tivibu\s*go|tv\+|tvplus|bein\s*connect|tod|tod\s*tv|disney\+|max|hbomax|d-smart\s*go|kablo\s*tv|filbox|ana\s*sayfa|home)$/i;

  function extractBetterTitle() {
    const rawDoc = (document.title || "").trim();
    const firstPart = rawDoc.split(/\s*[-|–]\s*/)[0].trim();
    if (firstPart && !GENERIC_TITLE_RE.test(firstPart)) {
      return rawDoc;
    }

    const og = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]');
    if (og && og.content && !GENERIC_TITLE_RE.test(og.content.trim())) {
      return og.content.trim();
    }

    const selectors = [
      ".player-title", ".video-title", ".movie-title", ".content-title",
      "[class*='player'][class*='title']", "[class*='detail'][class*='title']",
      "h1"
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const txt = (el.textContent || "").trim().replace(/\s+/g, " ");
        if (txt && txt.length >= 2 && txt.length <= 120 && !GENERIC_TITLE_RE.test(txt)) {
          return txt;
        }
      }
    }
    return rawDoc;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "GET_PAGE_TITLE") {
      try {
        sendResponse({ title: extractBetterTitle() });
      } catch (_) {
        sendResponse({ title: document.title || "" });
      }
      return true;
    }

    if (msg && msg.type === "FETCH_MANIFEST_TEXT" && msg.url) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      fetch(msg.url, { credentials: "include", signal: controller.signal })
        .then((res) => (res.ok ? res.text() : null))
        .then((text) => {
          clearTimeout(timer);
          sendResponse({ text: text ? text.slice(0, 524288) : null });
        })
        .catch(() => {
          clearTimeout(timer);
          sendResponse({ text: null });
        });
      return true;
    }
  });
}
