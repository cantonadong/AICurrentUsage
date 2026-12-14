// Holds the service worker awake for as long as this popup stays open,
// instead of letting Chrome terminate it after ~30s idle and having to
// respawn it on the next click (that respawn is what was making the
// toolbar icon visibly redraw/flicker on open).
chrome.runtime.connect({ name: "popup" });

function applyI18n() {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = chrome.i18n.getMessage(el.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = chrome.i18n.getMessage(el.getAttribute("data-i18n-title"));
  });
}
applyI18n();

const refreshBtn = document.getElementById("refresh-btn");
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const usageTitle = document.getElementById("usage-title");
const statusLine = document.getElementById("status-line");
const lastUpdatedEl = document.getElementById("last-updated");
const debugDetails = document.getElementById("debug-details");
const debugText = document.getElementById("debug-text");
const allModelsCard = document.getElementById("all-models-card");
const creditsCard = document.getElementById("credits-card");
const creditsValue = document.getElementById("credits-value");
const agyEnableBtn = document.getElementById("agy-enable-btn");
const agyGate = document.getElementById("agy-gate");
let activeProvider = "claude";

// Per-provider display settings (i18n message keys).
const PROVIDER_UI = {
  claude: {
    label: "Claude",
    title: "claudeUsageTitle",
    sessionTitle: "sessionCardTitle",
    weeklyTitle: "allModelsCardTitle",
    querying: "queryingStatus"
  },
  codex: {
    label: "Codex",
    title: "codexUsageTitle",
    sessionTitle: "codexSessionCardTitle",
    weeklyTitle: "allModelsCardTitle",
    querying: "queryingCodexStatus"
  },
  gemini: {
    label: "Gemini",
    title: "geminiUsageTitle",
    sessionTitle: "geminiSessionCardTitle",
    weeklyTitle: "geminiWeeklyCardTitle",
    querying: "queryingGeminiStatus"
  }
};

function normalizeProvider(provider) {
  return Object.prototype.hasOwnProperty.call(PROVIDER_UI, provider) ? provider : "claude";
}

const sessionBlock = {
  fillEl: document.getElementById("session-fill"),
  percentEl: document.getElementById("session-percent"),
  resetEl: document.getElementById("session-reset-time"),
  remainingEl: document.getElementById("session-remaining-time"),
  tickHandle: null
};

const weeklyBlock = {
  fillEl: document.getElementById("weekly-fill"),
  percentEl: document.getElementById("weekly-percent"),
  resetEl: document.getElementById("weekly-reset-time"),
  remainingEl: document.getElementById("weekly-remaining-time"),
  tickHandle: null
};

function pad(n) {
  return String(n).padStart(2, "0");
}

function isSameCalendarDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// "周三" (this week) / "下周三" (next week) relative to whatever week `now`
// falls in, falling back to "MM-DD" for anything further out than that
// (shouldn't happen for a 7-day rolling window, but keeps this safe if it
// ever does). Each label is a fully pre-composed i18n message (rather than
// concatenating a prefix + weekday name) since that composition doesn't
// translate cleanly across languages.
function weekLabel(d, now) {
  const mondayOffset = (now.getDay() + 6) % 7; // days since the most recent Monday
  const thisMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
  const nextMonday = new Date(thisMonday);
  nextMonday.setDate(thisMonday.getDate() + 7);
  const weekAfterNext = new Date(thisMonday);
  weekAfterNext.setDate(thisMonday.getDate() + 14);

  if (d >= thisMonday && d < nextMonday) return chrome.i18n.getMessage(`thisWeekday${d.getDay()}`);
  if (d >= nextMonday && d < weekAfterNext) return chrome.i18n.getMessage(`nextWeekday${d.getDay()}`);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// "HH:MM" for a same-day reset (the 5-hour session limit always is);
// "Tomorrow HH:MM" for tomorrow; otherwise "Wed HH:MM" / "Next Wed HH:MM"
// (always one of these last two for the 7-day "all models" limit).
function formatResetClock(timestamp) {
  const d = new Date(timestamp);
  const now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  if (isSameCalendarDay(d, now)) return hm;

  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (isSameCalendarDay(d, tomorrow)) return `${chrome.i18n.getMessage("tomorrow")} ${hm}`;

  return `${weekLabel(d, now)} ${hm}`;
}

// Same-day reset -> "X hr X min", or just "X min" once under an hour.
// Reset on another day -> "X d X hr", or just "X hr" once under a day.
function formatRemaining(resetTimestamp) {
  const ms = resetTimestamp - Date.now();
  if (ms <= 0) return chrome.i18n.getMessage("alreadyReset");

  if (isSameCalendarDay(new Date(resetTimestamp), new Date())) {
    const totalMinutes = Math.round(ms / 60000);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    if (h === 0) return chrome.i18n.getMessage("remainingMinutesOnly", [String(m)]);
    return chrome.i18n.getMessage("remainingSameDay", [String(h), String(m)]);
  }

  const totalHours = Math.floor(ms / 3600000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days === 0) return chrome.i18n.getMessage("remainingHoursOnly", [String(hours)]);
  return chrome.i18n.getMessage("remainingOtherDay", [String(days), String(hours)]);
}

function setBusy(busy) {
  refreshBtn.disabled = busy;
  tabButtons.forEach((btn) => {
    btn.disabled = busy;
  });
}

function clearBlock(block) {
  block.percentEl.textContent = "--%";
  block.fillEl.style.width = "0%";
  block.resetEl.textContent = "--:--";
  block.remainingEl.textContent = "--:--";
  if (block.tickHandle) {
    clearInterval(block.tickHandle);
    block.tickHandle = null;
  }
}

function tickBlock(block, info) {
  if (info.resetTimestamp == null) {
    block.resetEl.textContent = "--:--";
    block.remainingEl.textContent = chrome.i18n.getMessage("noActiveSession");
    return;
  }
  block.resetEl.textContent = formatResetClock(info.resetTimestamp);
  block.remainingEl.textContent = formatRemaining(info.resetTimestamp);
}

function renderBlock(block, info) {
  const pct = Math.min(100, Math.max(0, info.percent));
  block.percentEl.textContent = `${info.percent}%`;
  block.fillEl.style.width = `${pct}%`;

  tickBlock(block, info);
  if (block.tickHandle) clearInterval(block.tickHandle);
  block.tickHandle = info.resetTimestamp == null ? null : setInterval(() => tickBlock(block, info), 30 * 1000);
}

function renderError(message, debug) {
  statusLine.textContent = message || chrome.i18n.getMessage("noDataYet");
  clearBlock(sessionBlock);
  clearBlock(weeklyBlock);
  creditsCard.hidden = true;
  // Deliberately doesn't touch allModelsCard.hidden here: whether a plan has
  // the "all models" limit is only known after a successful fetch, so an
  // error/placeholder state leaves the card in whatever state it was already
  // in (visible by default) instead of forcing a hide/show that would resize
  // the popup.
  if (debug) {
    debugDetails.hidden = false;
    debugText.textContent = debug;
  } else {
    debugDetails.hidden = true;
  }
}

function storageKeyForProvider(provider) {
  return `${normalizeProvider(provider)}Usage`;
}

function applyProviderTheme(provider) {
  const ui = PROVIDER_UI[normalizeProvider(provider)];
  document.body.dataset.provider = normalizeProvider(provider);
  tabButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.provider === provider);
  });
  usageTitle.textContent = chrome.i18n.getMessage(ui.title) || `${ui.label} Usage`;
  document.getElementById("session-card-title").textContent = chrome.i18n.getMessage(ui.sessionTitle);
  document.getElementById("weekly-card-title").textContent = chrome.i18n.getMessage(ui.weeklyTitle);
  creditsCard.hidden = true;
  agyEnableBtn.hidden = true;
  agyGate.hidden = true;
}

async function setActiveProvider(provider) {
  activeProvider = normalizeProvider(provider);
  applyProviderTheme(activeProvider);
  await chrome.storage.local.set({ activeProvider });
  chrome.runtime.sendMessage({ type: "set-provider", provider: activeProvider }).catch(() => {});
  await loadCached();
}

function renderSuccess(data) {
  statusLine.textContent = "";
  renderBlock(sessionBlock, data.session);
  if (data.sessionTitle) document.getElementById("session-card-title").textContent = data.sessionTitle;

  if (data.allModels) {
    allModelsCard.hidden = false;
    renderBlock(weeklyBlock, data.allModels);
  } else {
    allModelsCard.hidden = true;
    clearBlock(weeklyBlock);
  }

  // Remaining AI credits (Gemini "OVERAGE_CREDITS" pool), only when reported.
  if (typeof data.credits === "number") {
    creditsCard.hidden = false;
    creditsValue.textContent = data.credits.toLocaleString();
  } else {
    creditsCard.hidden = true;
  }

  lastUpdatedEl.textContent = chrome.i18n.getMessage("lastUpdatedPrefix", [formatResetClock(data.updatedAt)]);
  debugDetails.hidden = true;
}

function render(data) {
  // Gemini tab: offer the optional Antigravity helper until it is allowed.
  agyEnableBtn.hidden = true;
  agyGate.hidden = true;
  if (activeProvider === "gemini") {
    Promise.all([
      chrome.permissions.contains({ permissions: ["nativeMessaging"] }),
      chrome.storage.local.get("agyGateSkipped")
    ]).then(([granted, { agyGateSkipped }]) => {
      const offer = !granted && activeProvider === "gemini" && !!(data && data.workspace);
      agyGate.hidden = !offer || !!agyGateSkipped;
      agyEnableBtn.hidden = !offer || !agyGateSkipped;
    });
  }
  if (!data || !data.ok) {
    renderError(data && data.error, data && data.debugText);
    return;
  }
  renderSuccess(data);
}

async function loadCached() {
  const key = storageKeyForProvider(activeProvider);
  const cached = await chrome.storage.local.get(key);
  if (cached[key]) {
    render(cached[key]);
  } else {
    renderError(chrome.i18n.getMessage("noDataYet"));
    lastUpdatedEl.textContent = chrome.i18n.getMessage("notQueriedYet");
  }
}

// Actual fetching happens in background.js (a direct fetch() to claude.ai's
// own usage API, using the browser's existing session cookies) so the popup
// never has to show or wait on any extra browser UI, and so the 5-minute
// auto-refresh alarm keeps working while the popup is closed.
refreshBtn.addEventListener("click", async () => {
  setBusy(true);
  statusLine.textContent = chrome.i18n.getMessage(PROVIDER_UI[activeProvider].querying);
  debugDetails.hidden = true;
  try {
    const resp = await chrome.runtime.sendMessage({ type: "refresh-provider", provider: activeProvider });
    if (resp && resp.ok) {
      render(resp.data);
    } else {
      const message = resp && resp.error
        ? chrome.i18n.getMessage("errorPrefix", [resp.error])
        : chrome.i18n.getMessage("refreshFailed");
      renderError(message);
    }
  } catch (e) {
    renderError(chrome.i18n.getMessage("errorPrefix", [e.message]));
  } finally {
    setBusy(false);
  }
});

// Must run straight from the click: permission prompts need a user gesture.
async function requestAgyPermission() {
  if (await chrome.permissions.request({ permissions: ["nativeMessaging"] })) {
    agyGate.hidden = true;
    refreshBtn.click();
  }
}
agyEnableBtn.addEventListener("click", requestAgyPermission);
document.getElementById("agy-gate-btn").addEventListener("click", requestAgyPermission);
document.getElementById("agy-gate-skip").addEventListener("click", async () => {
  agyGate.hidden = true;
  agyEnableBtn.hidden = false;
  await chrome.storage.local.set({ agyGateSkipped: true });
});

// Keeps the popup in sync if the background alarm refreshes data while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[storageKeyForProvider(activeProvider)]) {
    render(changes[storageKeyForProvider(activeProvider)].newValue);
  }
});

// Stop the 30s tick timers the instant the popup starts closing, instead of
// letting Chrome garbage-collect them whenever it gets around to it. This
// guarantees no DOM mutation is in flight in this popup's last moments.
window.addEventListener("pagehide", () => {
  if (sessionBlock.tickHandle) clearInterval(sessionBlock.tickHandle);
  if (weeklyBlock.tickHandle) clearInterval(weeklyBlock.tickHandle);
});

tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    setActiveProvider(btn.dataset.provider);
  });
});

chrome.storage.local.get("activeProvider").then(({ activeProvider: cachedProvider }) => {
  activeProvider = normalizeProvider(cachedProvider);
  applyProviderTheme(activeProvider);
  loadCached();
});
