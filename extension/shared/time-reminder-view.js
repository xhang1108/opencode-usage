// time-reminder-view.js - Shared DOM renderer for the peak/off-peak reminder
// card. The card is rendered by both the popup (compact) and the dashboard
// (full); the markup, state text and timeline must stay identical, so both
// pages render it through here. Peak-window math lives in time-reminder.js.
//
// Callers own the actual elements (ids differ per page) and any page-specific
// extras (the dashboard also shows local/UTC clocks and a model picker).

import { isPeakAt, buildTimeline, nextPeakBoundary, formatCountdownClock } from "./time-reminder.js";

// One <div class="seg"> per local hour; the current hour is outlined.
export function timelineSegmentsHTML(peakWindows, now = new Date()) {
  const nowHour = now.getHours();
  return buildTimeline(Array.isArray(peakWindows) ? peakWindows : [], now)
    .map(
      (seg) =>
        `<div class="seg ${seg.peak ? "peak" : ""} ${seg.hour === nowHour ? "now" : ""}" title="${String(seg.hour).padStart(2, "0")}:00"></div>`
    )
    .join("");
}

// Render the status badge, countdown and 24h timeline. Elements are optional so
// a caller that shows only part of the card can pass just those.
let lastTimelineEl = null;
let lastTimelineKey = "";
export function renderTimeReminderCard({ statusEl, countdownEl, timelineEl }, peakWindows, now = new Date()) {
  // MEC-C19: a null/undefined window list renders as NO RATES, never a crash.
  const windows = Array.isArray(peakWindows) ? peakWindows : [];
  const peak = isPeakAt(now, windows);
  const hasWindows = windows.length > 0;

  if (statusEl) {
    statusEl.className = "time-status " + (hasWindows ? (peak ? "peak" : "offpeak") : "flat");
    statusEl.textContent = hasWindows ? (peak ? "PEAK" : "OFF-PEAK") : "NO RATES";
  }

  if (timelineEl) {
    // MEC-R20: segments only change when the local hour rolls over (the
    // "now" outline + peak classification are hour-granular) or when the peak
    // windows themselves change, so the 1s ticker only rebuilds the 24-segment
    // HTML on those events. The window signature is part of the key: the
    // dashboard's first render can happen before its rate config loads (empty
    // windows), and the later populated windows must repaint the timeline in
    // the same hour instead of leaving every segment grey.
    const key = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}T${now.getHours()}|${JSON.stringify(windows)}`;
    if (timelineEl !== lastTimelineEl || key !== lastTimelineKey) {
      timelineEl.innerHTML = timelineSegmentsHTML(windows, now);
      lastTimelineEl = timelineEl;
      lastTimelineKey = key;
    }
  }

  if (countdownEl) {
    if (hasWindows) {
      countdownEl.className = "time-countdown " + (peak ? "peak" : "offpeak");
      const boundary = nextPeakBoundary(now, windows);
      countdownEl.textContent = boundary ? formatCountdownClock(boundary.time - now) : "--:--:--";
    } else {
      countdownEl.className = "time-countdown flat";
      countdownEl.textContent = "NO RATES";
    }
  }
}
