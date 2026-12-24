// extension/dashboard/views/time-reminder.js
// Peak/off-peak reminder card. Peak-window math lives in shared/time-reminder.js
// (imported module); this module owns the DOM + 1s ticker.

import {
  TIME_RATES_KEY,
  collectPeakWindowsForModel,
  formatLocalTime,
  formatUtcTime,
  listPeakModels,
  loadTimeModel,
  saveTimeModel,
  loadTimeEnabled,
  saveTimeEnabled,
} from "../../shared/time-reminder.js";
import { renderTimeReminderCard } from "../../shared/time-reminder-view.js";
import { initCustomSelect } from "./filters.js";
import { escHTML } from "./format.js";

// `getRateModels()` -> [{ model, rates }] derived from the live pricing config.
export function createTimeReminder({ getRateModels }) {
  const timeStatusEl = document.getElementById("time-status");
  const timeCountdownEl = document.getElementById("time-countdown");
  const timeLocalEl = document.getElementById("time-local");
  const timeUtcEl = document.getElementById("time-utc");
  const timeTimelineEl = document.getElementById("time-timeline");
  const timeToggleEl = document.getElementById("time-toggle");
  const timeModelEl = document.getElementById("time-model");

  // Styled dropdown shared with the filter bar; the hidden native <select> stays
  // the source of truth so the change handling below is unchanged.
  let timeSelect = null;
  function ensureTimeSelect() {
    if (!timeSelect) {
      timeSelect = initCustomSelect("time-model", "time-model-trigger", "time-model-label", "time-model-panel", "time-model-options");
    }
    return timeSelect;
  }

  let timeSelectedModel = "";
  let timePeakWindows = [];

  // Mirror the live rate config into chrome.storage so the popup/background can
  // read the peak windows (they can't see the dashboard's config object).
  function mirrorRates() {
    try {
      chrome.storage.local.set({ [TIME_RATES_KEY]: getRateModels() });
    } catch (e) {}
  }

  function refreshTimePeakWindows() {
    timePeakWindows = collectPeakWindowsForModel(getRateModels(), timeSelectedModel);
  }

  function renderTimeReminder() {
    const now = new Date();
    timeLocalEl.textContent = formatLocalTime(now);
    timeUtcEl.textContent = formatUtcTime(now);
    renderTimeReminderCard(
      { statusEl: timeStatusEl, countdownEl: timeCountdownEl, timelineEl: timeTimelineEl },
      timePeakWindows,
      now
    );
  }

  function populateTimeModels() {
    const models = listPeakModels(getRateModels());
    timeModelEl.innerHTML =
      '<option value="">Select model</option>' +
      models.map((m) => `<option value="${escHTML(m)}">${escHTML(m)}</option>`).join("");
    return models;
  }
  // (Re)build the model picker from the live rate config and reconcile the
  // stored selection. Called after settings load and whenever the config
  // changes; the dashboard calls it directly instead of relying on the
  // storage change event (an identical rewrite does not always fire one).
  async function reloadModels() {
    if (!timeModelEl) return [];
    const names = populateTimeModels();
    const stored = await loadTimeModel();
    const storedValid = stored === "" || names.includes(stored);
    // An empty model list can mean the rate config has not finished loading
    // yet (dashboard init runs beside loadFromExtension). Keep the stored pick
    // in that case instead of overwriting it with "" — the reload that follows
    // the config load reconciles it against the real list.
    const selected = names.length === 0 ? stored || "" : storedValid ? stored || "" : names[0] || "";
    timeModelEl.value = selected;
    timeSelectedModel = selected;
    ensureTimeSelect().refresh();
    if (stored !== selected) await saveTimeModel(selected).catch(() => {});
    refreshTimePeakWindows();
    renderTimeReminder();
    return names;
  }

  async function init() {
    timeToggleEl.checked = await loadTimeEnabled();
    timeToggleEl.addEventListener("change", () => saveTimeEnabled(timeToggleEl.checked));

    await reloadModels();

    timeModelEl.addEventListener("change", async () => {
      timeSelectedModel = timeModelEl.value;
      await saveTimeModel(timeModelEl.value).catch(() => {});
      refreshTimePeakWindows();
      renderTimeReminder();
    });

    // Rebuild the cached windows whenever the mirrored rate config changes
    // (after settings saves/resets/imports).
    chrome.storage.onChanged.addListener(async (changes, area) => {
      if (area === "local" && changes[TIME_RATES_KEY]) {
        await reloadModels();
      }
    });

    renderTimeReminder();
    setInterval(renderTimeReminder, 1000);
  }

  return { init, mirrorRates, reloadModels, refreshTimePeakWindows, renderTimeReminder };
}
