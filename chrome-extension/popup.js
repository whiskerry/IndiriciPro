const BRIDGE_URL = "http://127.0.0.1:45821";
const TRAILER_MAX_SECONDS = 300; // 5 dk altı VOD yayınlar fragman/kısa video sayılır

const statusBadge = document.getElementById("statusBadge");
const streamList = document.getElementById("streamList");
const countText = document.getElementById("countText");
const toggleHiddenBtn = document.getElementById("toggleHiddenBtn");
const clearBtn = document.getElementById("clearBtn");
const keyInput = document.getElementById("keyInput");
const toastEl = document.getElementById("toast");

let activeTabId = null;
let activeTabObj = null;
let bridgeOnline = false;
let showAllStreams = false; // Varsayılan: Fragmanları gizle, sadece ana yayını göster
let cachedStreams = [];

function cleanKeys(rawText) {
  if (!rawText) return "";
  const matches = rawText.match(/[a-fA-F0-9]{32}:[a-fA-F0-9]{32}/g);
  if (matches && matches.length > 0) {
    const unique = [...new Set(matches.map((k) => k.toLowerCase()))];
    return unique.join(" ");
  }
  return rawText
    .replace(/(?:^|\s)--?key\s+/gi, " ")
    .replace(/["']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getActiveKidSet() {
  const cleaned = cleanKeys(keyInput.value);
  if (!cleaned) return new Set();
  const kids = cleaned
    .split(/\s+/)
    .map((p) => p.split(":")[0].toLowerCase())
    .filter((k) => /^[a-f0-9]{32}$/.test(k));
  return new Set(kids);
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

function formatDuration(sec) {
  if (typeof sec !== "number" || sec <= 0) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}s ${String(m).padStart(2, "0")}dk`;
  }
  if (m >= 10) {
    return `${m}dk`;
  }
  if (m > 0) {
    return `${m}dk ${String(s).padStart(2, "0")}sn`;
  }
  return `${s}sn`;
}

keyInput.addEventListener("paste", () => {
  setTimeout(() => {
    const cleaned = cleanKeys(keyInput.value);
    if (cleaned !== keyInput.value) {
      keyInput.value = cleaned;
    }
    renderStreams(cachedStreams);
  }, 0);
});

keyInput.addEventListener("blur", () => {
  keyInput.value = cleanKeys(keyInput.value);
  renderStreams(cachedStreams);
});

function showToast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.className = "toast" + (isError ? " err" : "");
  setTimeout(() => {
    toastEl.className = "toast hidden";
  }, 2400);
}

async function checkBridge() {
  try {
    const res = await fetch(`${BRIDGE_URL}/ping`, { method: "GET" });
    if (res.ok) {
      const data = await res.json();
      bridgeOnline = true;
      statusBadge.textContent = `● Bağlı (v${data.version || "2.2"})`;
      statusBadge.className = "status online";
      return;
    }
  } catch (_) {}
  bridgeOnline = false;
  statusBadge.textContent = "● İndirici Pro Kapalı";
  statusBadge.className = "status offline";
}

async function sendToApp(item, mode) {
  if (!bridgeOnline) {
    await checkBridge();
    if (!bridgeOnline) {
      showToast("İndirici Pro açık değil! Önce programı başlatın.", true);
      return;
    }
  }
  try {
    const res = await fetch(`${BRIDGE_URL}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: item.url,
        name: item.title || "",
        key: cleanKeys(keyInput.value),
        mode,
      }),
    });
    if (res.ok) {
      showToast(mode === "queue" ? "✅ Kuyruğa eklendi!" : "✅ İndirici Pro'ya gönderildi!");
    } else {
      showToast("Gönderilemedi (HTTP " + res.status + ")", true);
    }
  } catch (e) {
    showToast("Bağlantı hatası: İndirici Pro açık mı?", true);
  }
}

function renderStreams(allItems) {
  cachedStreams = Array.isArray(allItems) ? allItems : [];
  const activeKids = getActiveKidSet();

  const trailers = cachedStreams.filter((x) => isStreamTrailer(x));
  const mains = cachedStreams.filter((x) => !isStreamTrailer(x));
  const hiddenCount = trailers.length;

  const visibleItems = showAllStreams ? cachedStreams : mains;

  countText.textContent = `Yakalanan Yayınlar (${visibleItems.length})`;

  if (hiddenCount > 0) {
    toggleHiddenBtn.classList.remove("hidden");
    if (showAllStreams) {
      toggleHiddenBtn.textContent = `🎬 Fragmanları Gizle`;
      toggleHiddenBtn.classList.add("active");
    } else {
      toggleHiddenBtn.textContent = `🎞️ ${hiddenCount} Gizli · Göster`;
      toggleHiddenBtn.classList.remove("active");
    }
  } else {
    toggleHiddenBtn.classList.add("hidden");
    toggleHiddenBtn.classList.remove("active");
  }

  if (!visibleItems.length) {
    if (hiddenCount > 0 && !showAllStreams) {
      streamList.innerHTML = `
        <div class="empty">
          🎬 Ana film / uzun yayın henüz başlamadı.<br />
          <strong>${hiddenCount} adet</strong> fragman veya kısa video otomatik gizlendi.<br />
          <button id="inlineShowBtn" class="btn-inline-show">🎞️ Gizlenenleri Göster (${hiddenCount})</button>
        </div>`;
      const inlineBtn = document.getElementById("inlineShowBtn");
      if (inlineBtn) {
        inlineBtn.addEventListener("click", () => {
          showAllStreams = true;
          renderStreams(cachedStreams);
        });
      }
      return;
    }

    streamList.innerHTML = `
      <div class="empty">
        Bu sekmede henüz MPD veya M3U8 yayını yakalanmadı.<br />
        Videoyu oynattığınızda yayınlar burada otomatik görünecektir.
      </div>`;
    return;
  }

  streamList.innerHTML = "";
  for (const item of visibleItems) {
    const trailer = isStreamTrailer(item);
    const itemKids = Array.isArray(item.kids) ? item.kids : [];
    const keyMatched = activeKids.size > 0 && itemKids.some((k) => activeKids.has(k));
    const isConfirmedMain = !trailer && (item.isLive || keyMatched || (typeof item.durationSec === "number" && item.durationSec >= TRAILER_MAX_SECONDS));

    const card = document.createElement("div");
    card.className = "card" + (trailer ? " trailer-stream" : (isConfirmedMain ? " main-stream" : ""));

    const top = document.createElement("div");
    top.className = "card-top";

    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = item.title || "İsimsiz Yayın";
    title.title = item.title || "";

    const badges = document.createElement("div");
    badges.className = "badges";
    badges.innerHTML = `<span class="badge">${item.platform}</span><span class="badge kind">${item.kind}</span>`;

    top.appendChild(title);
    top.appendChild(badges);

    // Süre, çözünürlük, Ana Yayın / Fragman / Key Eşleşti etiketleri
    const metaBadges = [];
    if (item.isLive) {
      metaBadges.push(`<span class="badge live">🔴 CANLI</span>`);
    } else if (trailer) {
      metaBadges.push(`<span class="badge trailer">🎞️ FRAGMAN / KISA</span>`);
    } else if (isConfirmedMain) {
      metaBadges.push(`<span class="badge main">🎬 ANA YAYIN</span>`);
    }

    const durText = formatDuration(item.durationSec);
    if (durText) {
      metaBadges.push(`<span class="badge dur">⏱ ${durText}</span>`);
    }
    if (item.maxHeight) {
      metaBadges.push(`<span class="badge res">${item.maxHeight}p</span>`);
    }
    if (keyMatched) {
      metaBadges.push(`<span class="badge keymatch">🔑 KEY EŞLEŞTİ</span>`);
    }

    const urlDiv = document.createElement("div");
    urlDiv.className = "card-url";
    urlDiv.textContent = item.url;
    urlDiv.title = item.url;

    const actions = document.createElement("div");
    actions.className = "actions";

    const btnFill = document.createElement("button");
    btnFill.className = "btn btn-primary";
    btnFill.textContent = "📥 Forma Gönder";
    btnFill.addEventListener("click", () => sendToApp(item, "fill"));

    const btnQueue = document.createElement("button");
    btnQueue.className = "btn btn-queue";
    btnQueue.textContent = "➕ Kuyruğa Ekle";
    btnQueue.addEventListener("click", () => sendToApp(item, "queue"));

    const btnCopy = document.createElement("button");
    btnCopy.className = "btn btn-copy";
    btnCopy.textContent = "📋";
    btnCopy.title = "Linki Kopyala";
    btnCopy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(item.url);
      showToast("📋 Link panoya kopyalandı!");
    });

    actions.appendChild(btnFill);
    actions.appendChild(btnQueue);
    actions.appendChild(btnCopy);

    card.appendChild(top);
    if (metaBadges.length > 0) {
      const metaRow = document.createElement("div");
      metaRow.className = "meta-row";
      metaRow.innerHTML = metaBadges.join("");
      card.appendChild(metaRow);
    }
    card.appendChild(urlDiv);
    card.appendChild(actions);
    streamList.appendChild(card);
  }
}

toggleHiddenBtn.addEventListener("click", () => {
  showAllStreams = !showAllStreams;
  renderStreams(cachedStreams);
});

clearBtn.addEventListener("click", async () => {
  if (activeTabId == null) return;
  showAllStreams = false;
  await chrome.runtime.sendMessage({ type: "CLEAR_STREAMS", tabId: activeTabId });
  keyInput.value = "";
  renderStreams([]);
});

function detectVideoPage(tab) {
  if (!tab || !tab.url) return null;
  const u = tab.url;
  const low = u.toLowerCase();
  let platform = null;
  if (low.includes("youtube.com/watch") || low.includes("youtube.com/shorts/") || low.includes("youtu.be/")) {
    platform = "YOUTUBE";
  } else if (low.includes("vimeo.com/")) {
    platform = "VIMEO";
  } else if (low.includes("dailymotion.com/video/")) {
    platform = "DAILYMOTION";
  } else if (low.includes("tiktok.com/") && low.includes("/video/")) {
    platform = "TIKTOK";
  } else if ((low.includes("x.com/") || low.includes("twitter.com/")) && low.includes("/status/")) {
    platform = "X/TWITTER";
  } else if (low.includes("instagram.com/reel/") || low.includes("instagram.com/p/")) {
    platform = "INSTAGRAM";
  } else if (low.includes("twitch.tv/videos/")) {
    platform = "TWITCH";
  }
  if (!platform) return null;

  let clean = (tab.title || "").replace(/^\(\d+\)\s*/, "").trim();
  const parts = clean.split(/\s*[-|–]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 0) clean = parts[0];
  return {
    url: u,
    title: clean || platform + " Video",
    platform,
    kind: "yt-dlp",
  };
}

function mergePageVideo(items) {
  const list = Array.isArray(items) ? [...items] : [];
  const pageVideo = detectVideoPage(activeTabObj);
  if (pageVideo && !list.some((x) => x.url === pageVideo.url)) {
    list.unshift(pageVideo);
  }
  return list;
}

// Popup açıkken yeni anahtar veya yeni yayın/analiz sonucu gelirse anında güncelle
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "session" && activeTabId != null) {
    const keyName = `keys_${activeTabId}`;
    let needsRender = false;
    if (changes[keyName] && Array.isArray(changes[keyName].newValue)) {
      keyInput.value = cleanKeys(changes[keyName].newValue.join(" "));
      needsRender = true;
    }
    const tabKey = `tab_${activeTabId}`;
    if (changes[tabKey] && Array.isArray(changes[tabKey].newValue)) {
      renderStreams(mergePageVideo(changes[tabKey].newValue));
      needsRender = false;
    }
    if (needsRender) {
      renderStreams(cachedStreams);
    }
  }
});

async function init() {
  checkBridge();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id != null) {
    activeTabId = tab.id;
    activeTabObj = tab;

    const keyRes = await chrome.runtime.sendMessage({ type: "GET_KEYS", tabId: activeTabId });
    if (keyRes && Array.isArray(keyRes.keys) && keyRes.keys.length > 0) {
      keyInput.value = cleanKeys(keyRes.keys.join(" "));
    }

    const res = await chrome.runtime.sendMessage({ type: "GET_STREAMS", tabId: activeTabId });
    const items = (res && res.items) ? [...res.items] : [];
    renderStreams(mergePageVideo(items));
  }
}

init();
