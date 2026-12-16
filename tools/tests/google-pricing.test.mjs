import { test } from "node:test";
import assert from "node:assert/strict";

import { parseStandardTable, snapshotFromPage } from "../../extension/vendors/google-official/pricing-page.js";
import { versionsFromSnapshots, presetFromVersions } from "../../extension/shared/price-history.js";
import { VENDORS } from "../price-watch-lib.mjs";

const ROW = (feature, paid) => `<tr><td>${feature}</td><td>Not available</td><td>${paid}</td></tr>`;
const TABLE = (rows) => `<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
</table>`;

// Compact but structurally faithful slice of
// https://ai.google.dev/gemini-api/docs/pricing (Standard table of each
// remaining Gemini 4 model), including a Batch table whose discounted rates
// must never be picked up.
function makePage(carbonRows) {
  return `
## Gemini 4 Carbon {#gemini-4-carbon}
Standard

${TABLE(carbonRows)}

Batch

${TABLE([ROW("Input price", "$1.00"), ROW("Output price (including thinking tokens)", "$5.00"), ROW("Context caching price", "$0.05")])}

## Gemini 4 Neon {#gemini-4-neon}
Standard

${TABLE([
    ROW("Input price", "$3.00"),
    ROW("Output price (including thinking tokens)", "$15.00"),
    ROW("Context caching price", "$0.15 Implicit caching only (explicit caching is not supported)."),
  ])}

## Gemini 4 Hydrogen {#gemini-4-hydrogen}
Standard

${TABLE([
    ROW("Input price", "$1.50"),
    ROW("Output price (including thinking tokens)", "$7.50"),
    ROW("Context caching price", "$0.075 Implicit caching only (explicit caching is not supported)."),
  ])}

## Pricing for tools {#pricing-for-tools}
not a pricing table
`;
}

const PAGE = makePage([
  ROW("Input price", "$4.00"),
  ROW("Output price (including thinking tokens)", "$20.00"),
  ROW("Context caching price", "$0.20 Implicit caching only (explicit caching is not supported)."),
]);

const SCHEDULED_PAGE = makePage([
  ROW("Input price", "$2.00 through November 30, 2026.<br>$4.00 starting December 1, 2026."),
  ROW("Output price (including thinking tokens)", "$10.00 through November 30, 2026.<br>$20.00 starting December 1, 2026."),
  ROW("Context caching price", "$0.10 through November 30, 2026.<br>$0.20 starting December 1, 2026."),
]);

test("google-official is wired as a price-only source", () => {
  const cfg = VENDORS["google-official"];
  assert.ok(cfg, "missing from VENDORS");
  assert.equal(cfg.url, "https://ai.google.dev/gemini-api/docs/pricing");
  assert.equal(cfg.parser, "extension/vendors/google-official/pricing-page.js");
});

test("parses all three Gemini 4 Standard rates, Standard only", () => {
  const models = parseStandardTable(PAGE);
  assert.deepEqual(Object.keys(models).sort(), [
    "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon",
  ]);

  assert.deepEqual(models["gemini-4-carbon"].versions, [
    { from: null, pricing: { flat: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 } } },
  ]);
  assert.deepEqual(models["gemini-4-neon"].versions, [
    { from: null, pricing: { flat: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 } } },
  ]);
  assert.deepEqual(models["gemini-4-hydrogen"].versions, [
    { from: null, pricing: { flat: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 } } },
  ]);
});

test("snapshot replay keeps the scheduled rate without a second scrape", () => {
  const snap = snapshotFromPage(SCHEDULED_PAGE, "2026-11-22T05:17:00.000Z");
  assert.equal(snap.source, "google-official");
  assert.deepEqual(snap.models["gemini-4-carbon"].entry, {
    pricing: { flat: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0 } },
  });
  const state = versionsFromSnapshots([snap]);
  const preset = presetFromVersions(state, { source: "google-official" });
  const target = preset.targets[preset.modelMap["google-official:gemini-4-carbon"]];
  assert.deepEqual(target.rates, state["gemini-4-carbon"].versions);
  assert.equal(target.rates.length, 2);
});

test("fails closed when the page loses a Gemini 4 model", () => {
  assert.throws(() => parseStandardTable(PAGE.replace(/## Gemini 4 Neon[\s\S]*?(?=## Gemini 4 Hydrogen)/, "")), /gemini-4-neon section missing/);
});
