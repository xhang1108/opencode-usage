import { test } from "node:test";
import assert from "node:assert/strict";

import {
  RELEASES_URL,
  crawlButtonText,
  crawlStatusText,
  crawlableVendors,
  defaultCrawlLabel,
  formatDateTime,
  pickUsageWorkspace,
  safeReleaseUrl,
  usageUrl,
} from "../../extension/popup/view-model.js";

test("formatDateTime renders local date+time, falls back to date, then '-'", () => {
  // Build the instant from local parts so the expected string is timezone-free.
  const local = new Date(2026, 8, 16, 7, 5);
  assert.equal(formatDateTime({ time: local.toISOString() }), "2026-09-16 07:05");
  assert.equal(formatDateTime({ time: "not-a-date", date: "2026-07-14" }), "2026-07-14");
  assert.equal(formatDateTime({ date: "2026-07-14" }), "2026-07-14");
  assert.equal(formatDateTime({}), "-");
  assert.equal(formatDateTime(null), "-");
});

test("defaultCrawlLabel prefers the registry label then title-cases the source", () => {
  const stored = {
    defaultCrawl: "deepseek-official",
    vendorRegistry: { vendors: [{ source: "deepseek-official", label: "DeepSeek" }] },
  };
  assert.equal(defaultCrawlLabel(stored), "DeepSeek");
  assert.equal(defaultCrawlLabel({ defaultCrawl: "mimo", vendorRegistry: { vendors: [] } }), "Mimo");
  assert.equal(defaultCrawlLabel({}), "Opencode");
  assert.equal(defaultCrawlLabel(null), "Opencode");
});

test("crawlButtonText flips to a full sync while Shift is held", () => {
  const idle = crawlButtonText({ shiftHeld: false, label: "OpenCode" });
  assert.equal(idle.text, "Sync OpenCode");
  assert.match(idle.title, /hold Shift for a full sync/);
  const held = crawlButtonText({ shiftHeld: true, label: "OpenCode" });
  assert.equal(held.text, "Full Sync OpenCode");
  assert.match(held.title, /re-sync ALL OpenCode/);
});

test("pickUsageWorkspace ranks last-visited, last-sync, last record, in-flight crawl", () => {
  assert.equal(pickUsageWorkspace({ lastVisitedWorkspace: "wrk_a", lastSyncWorkspace: "wrk_b" }), "wrk_a");
  assert.equal(pickUsageWorkspace({ lastSyncWorkspace: "wrk_b" }), "wrk_b");
  assert.equal(pickUsageWorkspace({ cachedMeta: { lastRecord: { workspaceID: "wrk_c" } } }), "wrk_c");
  assert.equal(pickUsageWorkspace({ crawlState: { workspace: "wrk_d" } }), "wrk_d");
  assert.equal(pickUsageWorkspace({}), "");
  assert.equal(pickUsageWorkspace(null), "");
});

test("MEC-A18: pickUsageWorkspace validates every candidate source the same way", () => {
  assert.equal(pickUsageWorkspace({ lastVisitedWorkspace: "abc", cachedMeta: { lastRecord: { workspaceID: "wrk_c" } } }), "wrk_c");
  assert.equal(pickUsageWorkspace({ lastVisitedWorkspace: "org_a" }), "org_a");
  // An invalid cached id must not shadow a valid crawl-state id behind it.
  assert.equal(
    pickUsageWorkspace({ cachedMeta: { lastRecord: { workspaceID: "proj-1" } }, crawlState: { workspace: "wrk_d" } }),
    "wrk_d"
  );
  assert.equal(pickUsageWorkspace({ crawlState: { workspace: "not-a-wrk" } }), "");
});

test("MEC-C20: safeReleaseUrl only follows this repo's https release links", () => {
  const repo = "https://github.com/xhang1108/opencode-usage/releases/tag/v1.2.3";
  assert.equal(safeReleaseUrl(repo), repo);
  assert.equal(safeReleaseUrl("https://www.github.com/xhang1108/opencode-usage/releases"), "https://www.github.com/xhang1108/opencode-usage/releases");
  for (const bad of [
    "https://github.com/x/y/releases/tag/v1",
    "https://github.com/xhang1108/opencode-usage",
    "https://github.com/xhang1108/opencode-usage/issues/1",
    "http://github.com/xhang1108/opencode-usage/releases/tag/v1",
    "https://evil.example/xhang1108/opencode-usage/releases/tag/v1",
    "javascript:alert(1)",
    "",
    null,
  ]) {
    assert.equal(safeReleaseUrl(bad), RELEASES_URL, String(bad));
  }
});

test("usageUrl builds the console usage link and refuses non-workspace ids", () => {
  assert.equal(usageUrl("wrk_x"), "https://opencode.ai/console/wrk_x/usage");
  assert.equal(usageUrl("org_x"), "https://opencode.ai/console/org_x/usage");
  assert.equal(usageUrl("proj-1"), "");
  assert.equal(usageUrl(""), "");
  assert.equal(usageUrl(null), "");
});

test("crawlableVendors keeps only enabled vendors that can crawl", () => {
  const vendors = [
    { source: "opencode", crawl: true },
    { source: "openrouter", crawl: true },
    { source: "mimo", crawl: false },
  ];
  assert.deepEqual(crawlableVendors(vendors, {}).map((v) => v.source), ["opencode"]);
  assert.deepEqual(crawlableVendors(vendors, { openrouter: true }).map((v) => v.source), ["opencode", "openrouter"]);
  assert.deepEqual(crawlableVendors(vendors, { opencode: false }).map((v) => v.source), []);
  assert.deepEqual(crawlableVendors(null, {}), []);
});

test("crawlStatusText maps a start-crawl reply", () => {
  assert.deepEqual(crawlStatusText({ type: "start-crawl" }, { ok: true, started: true }), {
    text: "Sync started - watch the icon badge",
    ok: true,
  });
  assert.deepEqual(crawlStatusText({ type: "start-crawl", rescan: true }, { ok: true, started: true }), {
    text: "Rescan started - watch the icon badge",
    ok: true,
  });
  assert.deepEqual(crawlStatusText({ type: "start-crawl" }, { ok: true, reason: "busy" }), {
    text: "Sync already in progress",
    ok: true,
  });
  assert.equal(crawlStatusText({ type: "start-crawl" }, { ok: true }).text, "Sync requested");
  assert.equal(crawlStatusText({ type: "start-crawl" }, { ok: true, openedUsage: true, started: true }).text, "Opened Usage page & sync started");
  assert.equal(crawlStatusText({ type: "start-crawl" }, { ok: true, openedUsage: true }).text, "Opened Usage page - syncing...");
});

test("crawlStatusText maps open-dashboard and errors", () => {
  assert.equal(crawlStatusText({ type: "open-dashboard" }, { ok: true, count: 12 }).text, "Dashboard opened (12 records)");
  assert.equal(crawlStatusText({ type: "open-dashboard" }, { ok: true, count: 3 }).text, "Dashboard opened (3 records)");
  // fromCache is retired (§5.3.1): the text must not vary on it even if a stale
  // response still carries the field.
  assert.equal(crawlStatusText({ type: "open-dashboard" }, { ok: true, fromCache: true, count: 12 }).text, "Dashboard opened (12 records)");
  assert.deepEqual(crawlStatusText({ type: "start-crawl" }, { ok: false, error: "boom" }), { text: "Error: boom", ok: false });
  assert.deepEqual(crawlStatusText({ type: "start-crawl" }, null), { text: "Error: unknown error", ok: false });
});

test("crawlStatusText has nothing to say for an unrelated message", () => {
  assert.equal(crawlStatusText({ type: "get-status" }, { ok: true }), null);
});
