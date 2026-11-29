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