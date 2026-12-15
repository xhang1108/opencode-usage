import { test } from "node:test";
import assert from "node:assert/strict";

import { platformOptions, spendTableRows, spendSummary } from "../../extension/dashboard/settings/spend-model.js";

// MEC-G03: the spend settings helpers had no test coverage (12-month cutoff
// and platform ordering were unguarded).

test("platformOptions orders known platforms first, dedupes, and always ends with other", () => {
  const opts = platformOptions([
    { source: "mimo", label: "MiMo" },
    { source: "opencode", label: "OpenCode" },
    { source: "mimo", label: "duplicate ignored" },
    { source: "custom-vendor" },
    null,
    { label: "no source" },
    { source: "other", label: "Custom other" },
  ]);
  // "other" sits at its PLATFORM_ORDER slot; unknown sources append after all
  // known platforms (and a registry-provided "other" is not duplicated).
  assert.deepEqual(opts, [
    { value: "opencode", label: "OpenCode" },
    { value: "mimo", label: "MiMo" },
    { value: "other", label: "Custom other" },
    { value: "custom-vendor", label: "custom-vendor" },
  ]);
  assert.deepEqual(platformOptions([]), [{ value: "other", label: "Other" }]);
  assert.deepEqual(platformOptions(null), [{ value: "other", label: "Other" }]);
});

test("spendTableRows sorts by date desc by default without mutating the input", () => {
  const entries = [
    { date: "2026-01-01", amountUSD: 5 },
    { date: "2026-03-01", amountUSD: 1 },
    { date: "2026-02-01", amountUSD: 9 },
  ];
  const desc = spendTableRows(entries);
  assert.deepEqual(desc.map((e) => e.date), ["2026-03-01", "2026-02-01", "2026-01-01"]);
  const byAmountAsc = spendTableRows(entries, { sortBy: "amountUSD", sortDir: 1 });
  assert.deepEqual(byAmountAsc.map((e) => e.amountUSD), [1, 5, 9]);
  assert.deepEqual(entries.map((e) => e.date), ["2026-01-01", "2026-03-01", "2026-02-01"], "input order untouched");
});

test("spendSummary totals valid entries and applies the 12-month cutoff inclusively", () => {
  const now = () => new Date(2026, 8, 12); // local 2026-09-12 -> cutoff 2025-09-12
  const entries = [
    { date: "2025-09-12", amountUSD: 10 }, // exactly on the cutoff: inside last12
    { date: "2025-09-11", amountUSD: 20 }, // one day before: total only
    { date: "2026-09-01", amountUSD: "5" }, // string amounts coerce
    { date: "bogus", amountUSD: 999 }, // invalid date: excluded everywhere
    null,
  ];
  const summary = spendSummary(entries, { now });
  assert.deepEqual(summary, { total: 35, last12: 15, count: 3 });
  assert.deepEqual(spendSummary([], { now }), { total: 0, last12: 0, count: 0 });
  assert.deepEqual(spendSummary(null, { now }), { total: 0, last12: 0, count: 0 });
});
