// İndirici Pro Chrome Eklentisi — Arka Plan Akış Yakalayıcı (Manifest V3)
const MAX_PER_TAB = 25;

// Sekme bazlı yakalanan yayınlar (session storage üzerinde saklanır, SW uyanınca kaybolmaz)
async function getTabStreams(tabId) {
  const key = `tab_${tabId}`;
  const res = await chrome.storage.session.get(key);
  return Array.isArray(res[key]) ? res[key] : [];
}

async function setTabStreams(tabId, items) {
  const key = `tab_${tabId}`;
  await chrome.storage.session.set({ [key]: items });
  updateBadge(tabId, items.length);
}

// Sekme bazlı yakalanan DRM anahtarları
async function getTabKeys(tabId) {
  const key = `keys_${tabId}`;
  const res = await chrome.storage.session.get(key);
  return Array.isArray(res[key]) ? res[key] : [];
}

async function addTabKey(tabId, newKey) {
  const key = `keys_${tabId}`;
  const list = await getTabKeys(tabId);
  if (!list.includes(newKey)) {
    list.push(newKey);
    await chrome.storage.session.set({ [key]: list });
  }
}

function updateBadge(tabId, count) {
  const text = count > 0 ? String(count) : "";
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#0a84ff" }).catch(() => {});
}

function detectPlatform(url) {
  const u = url.toLowerCase();
  if (/(dtvcdns|dt-vod|dt-live|bc-hd|pt_mul_dash|bein|todtv|digiturk)/.test(u)) return "BEIN";
  if (/(tvplus|turkcelltv)/.test(u)) return "TVPLUS";
  if (/(tivibu|ttnet)/.test(u)) return "TIVIBU";
  if (/filbox/.test(u)) return "FILBOX";
  if (/(disney|dssott|bamgrid)/.test(u)) return "DISNEY";
  if (/(dsmart|d-smart)/.test(u)) return "DSMART";
  if (/(tvheryerde|kablotv|turksat)/.test(u)) return "KABLOTV";
  if (/(apple\.com|itunes|mzstatic)/.test(u)) return "ITUNES";
  if (/(hbomax|hbo\.|\.hbo|max\.com|warnermediacdn)/.test(u)) return "HBOMAX";
  return "STREAM";
}

function cleanTitle(rawTitle) {
  if (!rawTitle) return "";
  let t = rawTitle.trim();
  const parts = t.split(/\s*[-|–]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 0) {
    t = parts[0];
  }
  t = t.replace(/\s+(?:full\s+hd\s+|hd\s+|full\s+|canl[ıi]\s+|t[üu]rk[çc]e\s+dublaj\s+|altyaz[ıi]l[ıi]\s+|tek\s+par[çc]a\s+)?[iİıI]zle\s*$/gi, "").trim();
  return t;
}

const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mkv|flv|3gp|3g2|mov|avi|wmv|ts|m2ts|ogv|mpeg|mpg|f4v|vob)$/i;
const SEGMENT_SKIP_RE = /(?:^|\/|_|-)(?:seg|segment|chunk|frag|part|init)[-_]?\d*\.(?:ts|m4s|mp4|webm)$/i;

function detectMediaInfo(url) {
  if (!url || !url.startsWith("http")) return null;
  const low = url.toLowerCase();
  if (low.includes("googlevideo.com/videoplayback")) return null;

  const clean = low.split("?")[0];
  if (clean.endsWith(".mpd") || clean.includes(".mpd/") || low.includes("playlist.mpd") || low.includes("manifest.mpd")) {
    return { kind: "DASH" };
  }
  if (clean.endsWith(".m3u8") || clean.includes(".m3u8/")) {
    return { kind: "HLS" };
  }
  const extMatch = clean.match(VIDEO_EXT_RE);
  if (extMatch) {
    if (SEGMENT_SKIP_RE.test(clean)) return null;
    return { kind: extMatch[1].toUpperCase() };
  }
  return null;
}

const DRM_PLATFORMS = new Set([
  "BEIN", "TVPLUS", "TIVIBU", "FILBOX", "DISNEY", "DSMART", "KABLOTV", "ITUNES", "HBOMAX",
]);

chrome.webRequest.onBeforeRequest.addListener(
  async (details) => {
    if (details.tabId < 0) return;
    const url = details.url;
    const media = detectMediaInfo(url);
    if (!media) return;

    const platform = detectPlatform(url);
    const isManifest = media.kind === "DASH" || media.kind === "HLS";

    if (!isManifest && (DRM_PLATFORMS.has(platform) || url.toLowerCase().includes("_dash_"))) {
      return;
    }

    let tabTitle = "";
    try {
      const tab = await chrome.tabs.get(details.tabId);
      tabTitle = (tab && tab.title) ? tab.title : "";
    } catch (_) {}

    const list = await getTabStreams(details.tabId);

    let host = "";
    try { host = new URL(url).hostname; } catch (_) {}
    if (!isManifest && host && list.some((x) => (x.kind === "DASH" || x.kind === "HLS") && x.url.includes(host))) {
      return;
    }

    let filtered = list.filter((item) => {
      if (item.url === url) return false;
      if (isManifest && host && item.kind !== "DASH" && item.kind !== "HLS" && item.url.includes(host)) {
        return false;
      }
      return true;
    });

    filtered.unshift({
      url,
      title: cleanTitle(tabTitle),
      platform,
      kind: media.kind,
      time: new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    });

    await setTabStreams(details.tabId, filtered.slice(0, MAX_PER_TAB));
  },
  { urls: ["<all_urls>"] }
);

// Sekme kapandığında yayınları ve anahtarları temizle
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove([`tab_${tabId}`, `keys_${tabId}`]).catch(() => {});
});

// Yeni sayfaya gidildiğinde önceki sayfanın linklerini ve anahtarlarını temizle
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    setTabStreams(tabId, []);
    chrome.storage.session.remove(`keys_${tabId}`).catch(() => {});
  }
});

// Content script ve Popup'tan gelen mesajlar
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "SAVE_KEY" && sender.tab && sender.tab.id != null) {
    addTabKey(sender.tab.id, msg.key).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "GET_KEYS") {
    getTabKeys(msg.tabId).then((keys) => sendResponse({ keys }));
    return true;
  }
  if (msg.type === "GET_STREAMS") {
    getTabStreams(msg.tabId).then((items) => sendResponse({ items }));
    return true;
  }
  if (msg.type === "CLEAR_STREAMS") {
    setTabStreams(msg.tabId, []).then(() => {
      chrome.storage.session.remove(`keys_${msg.tabId}`).catch(() => {});
      sendResponse({ ok: true });
    });
    return true;
  }
});