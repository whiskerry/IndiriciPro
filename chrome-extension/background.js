// İndirici Pro Chrome Eklentisi — Arka Plan Akış Yakalayıcı (Manifest V3)
const MAX_PER_TAB = 25;
const TRAILER_MAX_SECONDS = 300; // 5 dakikanın altındaki VOD yayınlar fragman/kısa video sayılır

// Sekme bazlı ardışık işlem kuyruğu (aynı milisaniyede gelen isteklerde yarış durumunu önler)
const tabOpQueues = new Map();
function enqueueTabOp(tabId, fn) {
  const prev = tabOpQueues.get(tabId) || Promise.resolve();
  const next = prev.then(fn, fn).finally(() => {
    if (tabOpQueues.get(tabId) === next) {
      tabOpQueues.delete(tabId);
    }
  });
  tabOpQueues.set(tabId, next);
  return next;
}

// Kendi yaptığımız manifest analiz isteklerini tekrar yakalamamak için koruma
const selfInspectingUrls = new Set();

// Sekme bazlı yakalanan yayınlar (session storage üzerinde saklanır, SW uyanınca kaybolmaz)
async function getTabStreams(tabId) {
  const key = `tab_${tabId}`;
  const res = await chrome.storage.session.get(key);
  return Array.isArray(res[key]) ? res[key] : [];
}

async function setTabStreams(tabId, items) {
  const key = `tab_${tabId}`;
  await chrome.storage.session.set({ [key]: items });
  const visibleCount = items.filter((x) => !isStreamTrailer(x)).length;
  updateBadge(tabId, visibleCount);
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
const TRAILER_URL_RE = /(?:^|[\/_\-.?&=])(trailer|fragman|teaser|preview|promo|preroll|midroll|postroll|adbreak|advert|bumper|tanitim|ozet)(?:$|[\/_\-.?&=0-9])/i;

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

// Aynı içeriğin farklı CDN sunucularından (örn. itv224188 vs itv224194) veya farklı token ile
// tekrar yakalanmasını tekilleştiren parmak izi üretir
const KEEP_QUERY_KEYS = new Set(["id", "v", "cid", "contentid", "assetid", "channel", "channelid", "stream", "streamid", "mediaid", "vid"]);

function computeStreamFingerprint(url, platform) {
  try {
    const u = new URL(url);
    const pathSegments = u.pathname.split("/").filter(Boolean);
    let host = u.hostname.toLowerCase();
    // Eğer yolda benzersiz içerik klasörü varsa (örn. /001/2/<hash>/manifest.mpd)
    // değişen kenar sunucu numarasını (itv224188 -> itv) normalize et
    const labels = host.split(".");
    if (labels.length >= 3 && pathSegments.length >= 2) {
      labels[0] = labels[0].replace(/\d+/g, "");
      host = labels.join(".");
    }
    const keptParams = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (KEEP_QUERY_KEYS.has(k.toLowerCase())) {
        keptParams.push(`${k.toLowerCase()}=${v}`);
      }
    }
    keptParams.sort();
    return `${platform}|${host}|${u.pathname}|${keptParams.join("&")}`;
  } catch (_) {
    return url.split("?")[0];
  }
}

function isStreamTrailer(item) {
  if (!item) return false;
  if (item.isLive) return false;
  if (item.urlHintTrailer) return true;
  if (typeof item.durationSec === "number" && item.durationSec > 0 && item.durationSec < TRAILER_MAX_SECONDS) {
    return true;
  }
  return false;
}

function parseIsoDuration(str) {
  if (!str) return null;
  const m = String(str).trim().match(
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i
  );
  if (!m) return null;
  const days = parseInt(m[4] || "0", 10) + parseInt(m[3] || "0", 10) * 7;
  const hours = parseInt(m[5] || "0", 10);
  const mins = parseInt(m[6] || "0", 10);
  const secs = parseFloat(m[7] || "0");
  const total = days * 86400 + hours * 3600 + mins * 60 + secs;
  return total > 0 ? Math.round(total) : null;
}

function parseDashManifest(xmlText) {
  const info = {
    durationSec: null,
    isLive: false,
    maxHeight: null,
    hasDrm: false,
    kids: [],
  };
  if (!xmlText || !xmlText.includes("<MPD")) return info;

  // Canlı yayın kontrolü
  if (/\btype\s*=\s*["']dynamic["']/i.test(xmlText)) {
    info.isLive = true;
  }

  // 1) Ana MPD mediaPresentationDuration
  const mpdDur = xmlText.match(/mediaPresentationDuration\s*=\s*["']([^"']+)["']/i);
  if (mpdDur) {
    info.durationSec = parseIsoDuration(mpdDur[1]);
  }

  // 2) Yedek: <Period duration="PT..."> toplamı
  if (!info.durationSec && !info.isLive) {
    let periodSum = 0;
    const periodRe = /<Period\b[^>]*\bduration\s*=\s*["']([^"']+)["']/gi;
    let pm;
    while ((pm = periodRe.exec(xmlText)) !== null) {
      const s = parseIsoDuration(pm[1]);
      if (s) periodSum += s;
    }
    if (periodSum > 0) info.durationSec = periodSum;
  }

  // 3) Yedek: SegmentTimeline üzerinden süre hesabı (static MPD)
  if (!info.durationSec && !info.isLive) {
    const tsMatch = xmlText.match(/<SegmentTemplate\b[^>]*\btimescale\s*=\s*["'](\d+)["']/i);
    const tlMatch = xmlText.match(/<SegmentTimeline>([\s\S]*?)<\/SegmentTimeline>/i);
    if (tsMatch && tlMatch) {
      const timescale = parseInt(tsMatch[1], 10);
      if (timescale > 0) {
        let ticks = 0;
        const sRe = /<S\b([^>]*)\/?>/gi;
        let sm;
        while ((sm = sRe.exec(tlMatch[1])) !== null) {
          const attrs = sm[1];
          const dM = attrs.match(/\bd\s*=\s*["'](\d+)["']/i);
          if (!dM) continue;
          const dVal = parseInt(dM[1], 10);
          const rM = attrs.match(/\br\s*=\s*["'](-?\d+)["']/i);
          const rVal = rM ? Math.max(0, parseInt(rM[1], 10)) : 0;
          ticks += dVal * (rVal + 1);
        }
        const secs = Math.round(ticks / timescale);
        if (secs > 0) info.durationSec = secs;
      }
    }
  }

  // DRM ve default_KID tespiti
  if (/<ContentProtection\b/i.test(xmlText)) {
    info.hasDrm = true;
  }
  const kidSet = new Set();
  const kidRe = /default_KID\s*=\s*["']([a-f0-9-]{32,36})["']/gi;
  let km;
  while ((km = kidRe.exec(xmlText)) !== null) {
    const cleanKid = km[1].replace(/-/g, "").toLowerCase();
    if (/^[a-f0-9]{32}$/.test(cleanKid)) {
      kidSet.add(cleanKid);
    }
  }
  info.kids = [...kidSet];

  // Maksimum çözünürlük (height)
  let maxH = 0;
  const hRe = /\bheight\s*=\s*["'](\d{3,4})["']/gi;
  let hm;
  while ((hm = hRe.exec(xmlText)) !== null) {
    const h = parseInt(hm[1], 10);
    if (h >= 144 && h <= 4320 && h > maxH) {
      maxH = h;
    }
  }
  if (maxH > 0) info.maxHeight = maxH;

  return info;
}

function parseHlsMediaPlaylist(text) {
  const info = {
    durationSec: null,
    isLive: false,
    hasDrm: false,
  };
  if (!text || !text.includes("#EXTM3U")) return info;

  if (/#EXT-X-KEY:[^\n]*METHOD=(?!NONE)/i.test(text)) {
    info.hasDrm = true;
  }

  let total = 0;
  let segCount = 0;
  const infRe = /#EXTINF:\s*([0-9.]+)/gi;
  let im;
  while ((im = infRe.exec(text)) !== null) {
    total += parseFloat(im[1]);
    segCount++;
  }
  const hasEndList = /#EXT-X-ENDLIST/i.test(text);
  const isVodTag = /#EXT-X-PLAYLIST-TYPE:\s*VOD/i.test(text);

  if (segCount > 0 && !hasEndList && !isVodTag) {
    info.isLive = true;
  }
  if (total > 0 && !info.isLive) {
    info.durationSec = Math.round(total);
  }
  return info;
}

async function fetchManifestText(tabId, url) {
  // 1) Önce arka plan Service Worker'dan çek (CORS engeline takılmaz, tabId=-1 olduğu için döngüye girmez)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(url, { credentials: "include", signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const text = await res.text();
      if (text) return text.slice(0, 524288);
    }
  } catch (_) {}

  // 2) Yedek: Bazı sunucular sayfa Referer/Origin isteyebilir -> content.js üzerinden çek
  if (tabId >= 0) {
    selfInspectingUrls.add(url);
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { type: "FETCH_MANIFEST_TEXT", url });
      if (resp && resp.text) return resp.text;
    } catch (_) {
    } finally {
      setTimeout(() => selfInspectingUrls.delete(url), 500);
    }
  }
  return null;
}

async function inspectManifest(tabId, url, kind) {
  const text = await fetchManifestText(tabId, url);
  if (!text) return null;

  if (kind === "DASH") {
    return parseDashManifest(text);
  }

  if (kind === "HLS") {
    const info = {
      durationSec: null,
      isLive: false,
      maxHeight: null,
      hasDrm: false,
      kids: [],
    };
    if (!text.includes("#EXTM3U")) return null;

    if (/#EXT-X-STREAM-INF/i.test(text)) {
      // Master HLS playlist: çözünürlüğü al ve ilk alt oynatma listesine bakarak süreyi bul
      let maxH = 0;
      const resRe = /RESOLUTION=\d+x(\d{3,4})/gi;
      let rm;
      while ((rm = resRe.exec(text)) !== null) {
        const h = parseInt(rm[1], 10);
        if (h >= 144 && h <= 4320 && h > maxH) maxH = h;
      }
      if (maxH > 0) info.maxHeight = maxH;

      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let firstVariant = null;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith("#EXT-X-STREAM-INF") && i + 1 < lines.length && !lines[i + 1].startsWith("#")) {
          firstVariant = lines[i + 1];
          break;
        }
      }
      if (firstVariant) {
        try {
          const variantUrl = new URL(firstVariant, url).href;
          const variantText = await fetchManifestText(tabId, variantUrl);
          if (variantText) {
            const sub = parseHlsMediaPlaylist(variantText);
            info.durationSec = sub.durationSec;
            info.isLive = sub.isLive;
            info.hasDrm = sub.hasDrm;
          }
        } catch (_) {}
      }
      return info;
    }

    const media = parseHlsMediaPlaylist(text);
    info.durationSec = media.durationSec;
    info.isLive = media.isLive;
    info.hasDrm = media.hasDrm;
    return info;
  }

  return null;
}

function scoreStream(item, keyKidSet) {
  // Yüksek puan üstte görünür: Ana film / Canlı yayın / Key eşleşenler en üste, fragmanlar en alta
  if (isStreamTrailer(item)) return -1000;
  let score = 0;
  const kids = Array.isArray(item.kids) ? item.kids : [];
  if (keyKidSet && kids.some((k) => keyKidSet.has(k))) {
    score += 500;
  }
  if (item.isLive) {
    score += 300;
  }
  if (typeof item.durationSec === "number" && item.durationSec >= TRAILER_MAX_SECONDS) {
    score += 250 + Math.min(200, Math.floor(item.durationSec / 60));
  }
  if (item.kind === "DASH" || item.kind === "HLS") {
    score += 50;
  }
  if (item.hasDrm) {
    score += 30;
  }
  return score;
}

function sortStreams(list, tabKeys) {
  const keyKidSet = new Set(
    (tabKeys || [])
      .map((k) => String(k).split(":")[0].toLowerCase())
      .filter((k) => /^[a-f0-9]{32}$/.test(k))
  );
  return [...list].sort((a, b) => {
    const diff = scoreStream(b, keyKidSet) - scoreStream(a, keyKidSet);
    if (diff !== 0) return diff;
    return (b.capturedAt || 0) - (a.capturedAt || 0);
  });
}

const DRM_PLATFORMS = new Set([
  "BEIN", "TVPLUS", "TIVIBU", "FILBOX", "DISNEY", "DSMART", "KABLOTV", "ITUNES", "HBOMAX",
]);

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const url = details.url;
    if (selfInspectingUrls.has(url)) return;

    const media = detectMediaInfo(url);
    if (!media) return;

    const platform = detectPlatform(url);
    const isManifest = media.kind === "DASH" || media.kind === "HLS";

    if (!isManifest && (DRM_PLATFORMS.has(platform) || url.toLowerCase().includes("_dash_"))) {
      return;
    }

    const tabId = details.tabId;
    const fingerprint = computeStreamFingerprint(url, platform);
    const urlHintTrailer = TRAILER_URL_RE.test(url);

    enqueueTabOp(tabId, async () => {
      let tabTitle = "";
      try {
        const resp = await chrome.tabs.sendMessage(tabId, { type: "GET_PAGE_TITLE" });
        if (resp && resp.title) tabTitle = resp.title;
      } catch (_) {}
      if (!tabTitle) {
        try {
          const tab = await chrome.tabs.get(tabId);
          tabTitle = (tab && tab.title) ? tab.title : "";
        } catch (_) {}
      }

      const list = await getTabStreams(tabId);
      const tabKeys = await getTabKeys(tabId);

      let host = "";
      try { host = new URL(url).hostname; } catch (_) {}
      if (!isManifest && host && list.some((x) => (x.kind === "DASH" || x.kind === "HLS") && x.url.includes(host))) {
        return;
      }

      // Aynı parmak izine (aynı içerik, farklı CDN/AuthInfo) sahip eski kaydı bul ve bilgilerini koru
      const existing = list.find((item) => item.fingerprint === fingerprint || item.url === url);

      const filtered = list.filter((item) => {
        if (item.url === url) return false;
        if (item.fingerprint && item.fingerprint === fingerprint) return false;
        if (isManifest && host && item.kind !== "DASH" && item.kind !== "HLS" && item.url.includes(host)) {
          return false;
        }
        return true;
      });

      const entry = {
        url,
        fingerprint,
        title: cleanTitle(tabTitle) || (existing && existing.title) || "",
        platform,
        kind: media.kind,
        time: new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        capturedAt: Date.now(),
        urlHintTrailer,
        durationSec: existing ? existing.durationSec : null,
        isLive: existing ? existing.isLive : false,
        maxHeight: existing ? existing.maxHeight : null,
        hasDrm: existing ? existing.hasDrm : false,
        kids: existing ? existing.kids : [],
        inspected: existing ? existing.inspected : false,
      };

      filtered.unshift(entry);
      const sorted = sortStreams(filtered.slice(0, MAX_PER_TAB), tabKeys);
      await setTabStreams(tabId, sorted);

      // Eğer manifest henüz analiz edilmediyse (veya süresi bilinmiyorsa) arka planda analiz et
      if (isManifest && (!entry.inspected || (entry.durationSec == null && !entry.isLive))) {
        inspectManifest(tabId, url, media.kind).then((meta) => {
          if (!meta) return;
          enqueueTabOp(tabId, async () => {
            const current = await getTabStreams(tabId);
            const keysNow = await getTabKeys(tabId);
            let changed = false;
            const updated = current.map((item) => {
              if (item.fingerprint === fingerprint || item.url === url) {
                changed = true;
                return {
                  ...item,
                  durationSec: meta.durationSec ?? item.durationSec,
                  isLive: Boolean(meta.isLive || item.isLive),
                  maxHeight: meta.maxHeight ?? item.maxHeight,
                  hasDrm: Boolean(meta.hasDrm || item.hasDrm),
                  kids: (meta.kids && meta.kids.length > 0) ? meta.kids : (item.kids || []),
                  inspected: true,
                };
              }
              return item;
            });
            if (changed) {
              await setTabStreams(tabId, sortStreams(updated, keysNow));
            }
          });
        }).catch(() => {});
      }
    });
  },
  { urls: ["<all_urls>"] }
);

// Sekme kapandığında yayınları ve anahtarları temizle
chrome.tabs.onRemoved.addListener((tabId) => {
  tabOpQueues.delete(tabId);
  chrome.storage.session.remove([`tab_${tabId}`, `keys_${tabId}`]).catch(() => {});
});

// Yeni sayfaya gidildiğinde önceki sayfanın linklerini ve anahtarlarını temizle
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    enqueueTabOp(tabId, async () => {
      await setTabStreams(tabId, []);
      await chrome.storage.session.remove(`keys_${tabId}`).catch(() => {});
    });
  }
});

// Content script ve Popup'tan gelen mesajlar
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "SAVE_KEY" && sender.tab && sender.tab.id != null) {
    const tabId = sender.tab.id;
    enqueueTabOp(tabId, async () => {
      await addTabKey(tabId, msg.key);
      // Yeni anahtar gelince listeyi yeniden sırala (KEY eşleşen ana film en üste çıksın)
      const list = await getTabStreams(tabId);
      if (list.length > 1) {
        const keys = await getTabKeys(tabId);
        await setTabStreams(tabId, sortStreams(list, keys));
      }
    }).then(() => sendResponse({ ok: true }));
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
    enqueueTabOp(msg.tabId, async () => {
      await setTabStreams(msg.tabId, []);
      await chrome.storage.session.remove(`keys_${msg.tabId}`).catch(() => {});
    }).then(() => sendResponse({ ok: true }));
    return true;
  }
});
