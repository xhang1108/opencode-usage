import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { VENDORS, ROOT, mergeSnapshots } from "../price-watch-lib.mjs";
import { parseStandardTable as parseOpenAI, snapshotFromPage as snapOpenAI } from "../../extension/vendors/openai-official/pricing-page.js";
import { parsePricingModels as parseXai, snapshotFromPage as snapXai } from "../../extension/vendors/xai-official/pricing-page.js";
import { parsePricingModels as parseQwen, snapshotFromPage as snapQwen } from "../../extension/vendors/qwen-official/pricing-page.js";
import { parsePricingModels as parseTencent, snapshotFromPage as snapTencent } from "../../extension/vendors/tencent-official/pricing-page.js";
import { parsePricingModels as parseTypesafe, snapshotFromPage as snapTypesafe } from "../../extension/vendors/typesafe-official/pricing-page.js";
import { parsePricingModels as parseMinimax, snapshotFromPage as snapMinimax } from "../../extension/vendors/minimax-official/pricing-page.js";
import { parsePricingModels as parseZai, snapshotFromPage as snapZai } from "../../extension/vendors/zai-official/pricing-page.js";
import { parsePricingModels as parseLongcat, snapshotFromPage as snapLongcat } from "../../extension/vendors/longcat-official/pricing-page.js";
import { parsePricingModels as parseSubq, snapshotFromPage as snapSubq } from "../../extension/vendors/subq-official/pricing-page.js";
import { parsePricingModels as parseMeta, snapshotFromPage as snapMeta } from "../../extension/vendors/meta-official/pricing-page.js";

// ---------------------------------------------------------------------------
// VENDORS wiring
// ---------------------------------------------------------------------------

test("ten official sources are wired with existing parser files", () => {
  assert.ok(
    VENDORS["deepseek-official"].url.endsWith("/quick_start/pricing/"),
    "deepseek-official url needs the trailing slash (the slash-less Docusaurus path serves the docs home page with no price table)",
  );
  for (const source of ["google-official", "xai-official", "openai-official", "qwen-official", "tencent-official", "typesafe-official", "minimax-official", "zai-official", "longcat-official", "subq-official", "meta-official"]) {
    const cfg = VENDORS[source];
    assert.ok(cfg, `${source} missing from VENDORS`);
    assert.match(cfg.url, /^https:\/\//);
    if (cfg.pages) {
      assert.ok(Array.isArray(cfg.pages) && cfg.pages.length > 0, `${source} pages must be a non-empty array`);
      for (const url of cfg.pages) assert.match(url, /^https:\/\//);
    }
    assert.ok(existsSync(resolve(ROOT, cfg.parser)), `${source} parser not found: ${cfg.parser}`);
    assert.ok(existsSync(resolve(ROOT, cfg.dir)), `${source} vendor dir not found: ${cfg.dir}`);
    assert.ok(!existsSync(resolve(ROOT, cfg.dir, "vendor.json")), `${source} is price-only and must not ship vendor.json`);
  }
});

// ---------------------------------------------------------------------------
// OpenAI — markdown Standard-pricing section
// ---------------------------------------------------------------------------

// Short+long context table, then the plain Input/Output table for models
// without long-context pricing — the two shapes the page publishes in one
// section. Column order is read from the header, never assumed.
const OPENAI_TIERED_ROWS = `| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-6-astra | $10.00 | $50.00 | $1.00 | $12.50 | $25.00 | $20.00 | $75.00 | $2.00 | $25.00 | $50.00 |
| gpt-6-luna | $0.10 | $0.50 | $0.01 | $0.125 | $0.25 | $0.20 | $0.75 | $0.02 | $0.25 | $0.50 |
| gpt-5.5 (<272K context length) | $5.00 | $30.00 | $0.50 | - | - | $10.00 | $45.00 | $1.00 | - | - |`;

// pad past MIN_MODELS (20) the way the real table does
const OPENAI_FILLERS = Array.from(
  { length: 16 },
  (_, i) => `| gpt-filler-${i} | $1.00 | $2.00 | $0.10 |`,
).join("\n");

const OPENAI_FLAT_ROWS = `| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5.4-mini | $0.75 | $4.50 | $0.075 |
| gpt-3.5-turbo | $0.50 | $1.50 | - |
${OPENAI_FILLERS}`;

const OPENAI_MD = `# Pricing

### Standard pricing data

${OPENAI_TIERED_ROWS}

${OPENAI_FLAT_ROWS}

### Batch pricing data

| Model | Input | Cached input | Cache writes | Output |
| --- | --- | --- | --- | --- |
| gpt-6-luna | $0.05 | $0.005 | $0.0625 | $0.25 |
`;

test("openai parser reads only the Standard section into tier/flat entries", () => {
  const models = parseOpenAI(OPENAI_MD);
  assert.equal(Object.keys(models).length, 21);
  for (const id of ["gpt-6-astra", "gpt-6-luna", "gpt-5.5", "gpt-5.4-mini", "gpt-3.5-turbo"]) {
    assert.ok(models[id], `${id} missing`);
  }

  // tiered at 272K, short/long legs mapped low/high; the 30m write column is
  // the cacheWrite, so the 12h one ($0.25 low) must not win
  assert.deepEqual(models["gpt-6-luna"].entry.pricing.flat.tier, {
    limit: 272000,
    low: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    high: { input: 0.2, output: 0.75, cacheRead: 0.02, cacheWrite: 0.25 },
  });

  // "-" cells -> 0 ; parenthetical stripped from the id
  assert.deepEqual(models["gpt-5.4-mini"].entry.pricing.flat, {
    input: 0.75,
    output: 4.5,
    cacheRead: 0.075,
    cacheWrite: 0,
  });

  // Batch section must not leak (it would overwrite standard with $0.05)
  assert.equal(models["gpt-6-luna"].entry.pricing.flat.tier.low.input, 0.1);
});

test("openai parser reads the plain input/output table as flat entries", () => {
  const models = parseOpenAI(OPENAI_MD);
  assert.deepEqual(models["gpt-3.5-turbo"].entry.pricing.flat, {
    input: 0.5,
    output: 1.5,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.equal(models["gpt-3.5-turbo"].entry.pricing.flat.tier, undefined);
});

test("openai parser fails closed on missing anchor / missing section", () => {
  assert.throws(() => parseOpenAI(OPENAI_MD.replace("gpt-6-luna", "gpt-9-sunset")), /anchor model gpt-6-luna missing/);
  assert.throws(() => parseOpenAI("# no pricing here"), /Standard pricing data/);
  assert.throws(() => parseOpenAI("### Standard pricing data\n\nempty"), /no model rows/);
});

test("openai snapshot carries source and capturedAt", () => {
  const snap = snapOpenAI(OPENAI_MD, "2026-09-24T05:17:00.000Z");
  assert.equal(snap.source, "openai-official");
  assert.equal(snap.capturedAt, "2026-09-24T05:17:00.000Z");
  assert.ok(snap.models["gpt-6-luna"]);
});

// ---------------------------------------------------------------------------
// xAI — markdown export (/developers/pricing.md), paired <200k / ≥200k rows.
// The HTML page hides legacy models behind a "Show hidden models" toggle
// (2026-12: server-rendered table dropped 7 -> 4 rows incl. the whole
// grok-4.20 family, tripping MIN_MODELS), while the official markdown export
// still lists every model — so the markdown is the source now.
// ---------------------------------------------------------------------------

const XAI_MD = `# Pricing

All prices are in USD.

| Model | Context | Input / 1M tokens | Cached input / 1M tokens | Output / 1M tokens |
| --- | --- | --- | --- | --- |
| grok-4.7 (< 200k prompt tokens) | 500k | $2.00 | $0.50 | $6.00 |
| grok-4.7 (≥ 200k prompt tokens) | 500k | $4.00 | $1.00 | $12.00 |
| grok-4.6 (< 200k prompt tokens) | 500k | $2.00 | $0.50 | $6.00 |
| grok-4.6 (≥ 200k prompt tokens) | 500k | $4.00 | $1.00 | $12.00 |
| grok-4.3 (< 200k prompt tokens) | 1M | $1.25 | $0.20 | $2.50 |
| grok-4.3 (≥ 200k prompt tokens) | 1M | $2.50 | $0.40 | $5.00 |
| grok-4.5 (< 200k prompt tokens) | 500k | $2.00 | $0.30 | $6.00 |
| grok-4.5 (≥ 200k prompt tokens) | 500k | $4.00 | $0.60 | $12.00 |
| grok-4.20-0309-reasoning (< 200k prompt tokens) | 1M | $1.25 | $0.20 | $2.50 |
| grok-4.20-0309-reasoning (≥ 200k prompt tokens) | 1M | $2.50 | $0.40 | $5.00 |
| grok-build-0.1 | 256k | $1.00 | $0.20 | $2.00 |
`;

test("xai parser builds 200k-tier entries from paired markdown rows", () => {
  const models = parseXai(XAI_MD);
  assert.equal(Object.keys(models).length, 6);
  assert.ok(models["grok-4.7"]);
  assert.deepEqual(models["grok-4.7"].entry.pricing.flat.tier, {
    limit: 200000,
    low: { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
    high: { input: 4, output: 12, cacheRead: 1, cacheWrite: 0 },
  });
  assert.deepEqual(models["grok-4.3"].entry.pricing.flat.tier, {
    limit: 200000,
    low: { input: 1.25, output: 2.5, cacheRead: 0.2, cacheWrite: 0 },
    high: { input: 2.5, output: 5, cacheRead: 0.4, cacheWrite: 0 },
  });
  // hidden on the HTML page behind "Show hidden models", listed in markdown
  assert.deepEqual(models["grok-4.20-0309-reasoning"].entry.pricing.flat.tier, {
    limit: 200000,
    low: { input: 1.25, output: 2.5, cacheRead: 0.2, cacheWrite: 0 },
    high: { input: 2.5, output: 5, cacheRead: 0.4, cacheWrite: 0 },
  });
  // single-row model (no long-context pair) -> flat entry
  assert.deepEqual(models["grok-build-0.1"].entry.pricing.flat, { input: 1, output: 2, cacheRead: 0.2, cacheWrite: 0 });
});

test("xai parser: flat when low==high, fails closed on missing anchor/threshold/pairing", () => {
  // collapse grok-4.7's high row onto its low row -> flat entry
  const flatRow = XAI_MD.replace(
    "grok-4.7 (≥ 200k prompt tokens) | 500k | $4.00 | $1.00 | $12.00 |",
    "grok-4.7 (≥ 200k prompt tokens) | 500k | $2.00 | $0.50 | $6.00 |",
  );
  assert.notEqual(flatRow, XAI_MD, "fixture replacement must have matched");
  const models = parseXai(flatRow);
  assert.deepEqual(models["grok-4.7"].entry.pricing.flat, { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 });

  assert.throws(() => parseXai(XAI_MD.replaceAll("grok-4.7", "grok-9")), /anchor model grok-4.7 missing/);
  const noThreshold = XAI_MD.replaceAll("≥ 200k", "≥ tokens");
  assert.throws(() => parseXai(noThreshold), /no long-context threshold/);
  const unpaired = XAI_MD.replace("| grok-4.6 (< 200k prompt tokens) | 500k | $2.00 | $0.50 | $6.00 |\n", "");
  assert.notEqual(unpaired, XAI_MD, "fixture replacement must have matched");
  assert.throws(() => parseXai(unpaired), /without its short-context row/);
  assert.throws(() => parseXai("# moved\n"), /table not found/);
});

test("xai snapshot carries source and capturedAt", () => {
  const snap = snapXai(XAI_MD, "2026-09-24T05:17:00.000Z");
  assert.equal(snap.source, "xai-official");
  assert.equal(snap.capturedAt, "2026-09-24T05:17:00.000Z");
});

// ---------------------------------------------------------------------------
// Qwen — International chat tables (3 live layouts), output columns, derived cache
// ---------------------------------------------------------------------------

// exact cont row for qwen3.5-plus, reused by the >2-tier test
const QWEN_35_CONT = `<tr><td><p>256K&lt;Token&le;1M</p></td><td><p>$0.5</p></td><td><p>$3</p></td><td><p>$3</p></td></tr>`;

// Layout A: tier column + quota (the main chat table)
const QWEN_MAIN = `<table>
<tr>
  <th rowspan="2">Model ID</th><th rowspan="2">Deployment scope</th>
  <th rowspan="2">Input tokens per request</th><th rowspan="2">Input price (per 1 million tokens)</th>
  <th colspan="2">Output price (per 1 million tokens)</th><th rowspan="2">Free quota</th>
</tr>
<tr><th>Non-Thinking mode</th><th>Thinking mode (chain of thought + answer)</th></tr>
<tr>
  <td rowspan="2"><p>qwen3.5-plus</p><blockquote><p>Currently equivalent to qwen3.5-plus-2026-02-15</p></blockquote></td>
  <td rowspan="2"><p>International</p></td>
  <td><p>0&lt;Token&le;256K</p></td><td><p>$0.4</p></td><td><p>$2.4</p></td><td><p>$2.4</p></td>
  <td rowspan="2"><p>1 million tokens</p></td>
</tr>
${QWEN_35_CONT}
<tr>
  <td rowspan="2"><p>qwen3.7-plus</p></td><td rowspan="2"><p>International</p></td>
  <td><p>0&lt;Token&le;256K</p></td>
  <td><p>List price $0.4 (Limited-time 20% off)</p></td>
  <td><p>List price $1.6 (Limited-time 20% off)</p></td>
  <td><p>List price $1.6 (Limited-time 20% off)</p></td>
  <td rowspan="2"><p>1 million tokens</p></td>
</tr>
<tr><td><p>256K&lt;Token&le;1M</p></td><td><p>$1.2</p></td><td><p>$4.8</p></td><td><p>$4.8</p></td></tr>
<tr>
  <td><p>qwen-plus</p></td><td><p>International</p></td>
  <td><p>0&lt;Token&le;256K</p></td><td><p>$0.4</p></td><td><p>$1.2</p></td><td><p>$4</p></td><td><p>1 million tokens</p></td>
</tr>
<tr><td><p>qwen-plus</p></td><td><p>Global</p></td><td><p>0&lt;Token&le;256K</p></td><td><p>$0.5</p></td><td><p>$2</p></td><td><p>$5</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>deepseek-v4-pro</p></td><td><p>International</p></td><td><p>0&lt;Token&le;256K</p></td><td><p>$1</p></td><td><p>$3</p></td><td><p>$3</p></td><td><p>1 million tokens</p></td></tr>
<tr>
  <td rowspan="2"><p>qwq-plus</p></td><td rowspan="2"><p>International</p></td>
  <td><p>0&lt;Token&le;256K</p></td><td><p>$0.6</p></td><td><p>$2.4</p></td><td><p>$2.4</p></td>
  <td rowspan="2"><p>1 million tokens</p></td>
</tr>
<tr><td><p>256K&lt;Token&le;1M</p></td><td><p>$0.9</p></td><td><p>$3.6</p></td><td><p>$3.6</p></td></tr>
<tr><td><p>qwen-max</p></td><td><p>International</p></td><td><p>0&lt;Token&le;1M</p></td><td><p>$1.4</p></td><td><p>$5.6</p></td><td><p>$5.6</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen-plus-2025-01-25</p></td><td><p>International</p></td><td><p>No tiered pricing</p></td><td><p>$0.4</p></td><td><p>$1.2</p></td><td><ul>
<li></li>
</ul></td><td><p>1 million tokens</p></td></tr>
</table>`;

// Layout C: Mode column, no tier — thinking-only rows carry "-" as non-thinking output
const QWEN_MODE = `<table>
<tr><th>Model ID</th><th>Deployment scope</th><th>Mode</th><th>Input price (per 1 million tokens)</th><th>Output price (per 1 million tokens)</th><th>Free quota</th></tr>
<tr><th>Non-Thinking mode</th><th>Thinking mode</th></tr>
<tr><td><p>qwen3-next-80b-a3b-thinking</p></td><td><p>International</p></td><td><p>Thinking mode only</p></td><td><p>$0.15</p></td><td><p>-</p></td><td><p>$1.2</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen3-next-80b-a3b-instruct</p></td><td><p>International</p></td><td><p>Non-Thinking mode only</p></td><td><p>$0.15</p></td><td><p>$1.2</p></td><td><p>-</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen3-235b-a22b-thinking-2507</p></td><td><p>International</p></td><td><p>Thinking mode only</p></td><td><p>$0.23</p></td><td><p>-</p></td><td><p>$2.3</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen3-235b-a22b-instruct-2507</p></td><td><p>International</p></td><td><p>Non-Thinking mode only</p></td><td><p>$0.23</p></td><td><p>$0.92</p></td><td><p>-</p></td><td><p>1 million tokens</p></td></tr>
</table>`;

// Layout B: no tier column (6 data cells) — input sits at index 2
const QWEN_FLAT = `<table>
<tr><th>Model ID</th><th>Deployment scope</th><th>Input price (per 1 million tokens)</th><th>Output price (per 1 million tokens)</th><th>Free quota</th></tr>
<tr><th>Non-Thinking mode</th><th>Thinking mode (chain of thought + answer)</th></tr>
<tr><td><p>qwen-turbo 50% batch inference discount</p></td><td><p>International</p></td><td><p>$0.05</p></td><td><p>$0.2</p></td><td><p>$0.5</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen-long</p></td><td><p>Global</p></td><td><p>$0.07</p></td><td><p>$0.28</p></td><td><p>$0.7</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen-vl-max</p></td><td><p>International</p></td><td><p>$0.8</p></td><td><p>$4</p></td><td><p>$4</p></td><td><p>1 million tokens</p></td></tr>
</table>`;

// Layout D: SINGLE header row (max/flash families), ONE output column —
// quota text sits at col+2 and is never validated; continuation rows are 3
// cells [tier, in, out]; rows[1] carries money, which is what tells the
// parser there is no second header row.
const QWEN_D_MAX = `<table>
<tr><th>Model ID</th><th>Deployment scope</th><th>Mode</th><th>Input tokens per request</th><th>Input price (per 1 million tokens)</th><th>Output price (per 1 million tokens) Chain of thought + answer</th><th>Free quota</th></tr>
<tr><td><p>qwen3.8-max</p></td><td><p>International</p></td><td><p>Non-Thinking and Thinking modes</p></td><td><p>0&lt;Token&le;1M</p></td><td><p>$2</p></td><td><p>$6</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen3.7-max context caching discount</p></td><td><p>International</p></td><td><p>Non-Thinking and Thinking modes</p></td><td><p>0&lt;Token&le;1M</p></td><td><p>$2.5</p></td><td><p>$7.5</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen3.6-max-preview</p></td><td><p>International</p></td><td><p>Non-Thinking and Thinking modes</p></td><td><p>0&lt;Token&le;32K</p></td><td><p>$1.3</p></td><td><p>$7.8</p></td><td rowspan="2"><p>1 million tokens</p></td></tr>
<tr><td><p>32K&lt;Token&le;128K</p></td><td><p>$2</p></td><td><p>$12</p></td></tr>
<tr><td><p>qwen3-max</p></td><td><p>International</p></td><td><p>Non-Thinking and Thinking modes</p></td><td><p>0&lt;Token&le;32K</p></td><td><p>$1.2</p></td><td><p>$6</p></td><td rowspan="3"><p>1 million tokens</p></td></tr>
<tr><td><p>32K&lt;Token&le;128K</p></td><td><p>$2.4</p></td><td><p>$12</p></td></tr>
<tr><td><p>128K&lt;Token&le;256K</p></td><td><p>$3</p></td><td><p>$15</p></td></tr>
<tr><td><p>qwen3.8-max</p></td><td><p>Global</p></td><td><p>Non-Thinking and Thinking modes</p></td><td><p>0&lt;Token&le;1M</p></td><td><p>$2.2</p></td><td><p>$6.6</p></td><td><p>1 million tokens</p></td></tr>
</table>`;

// Layout D, no Mode column: 6 header cells, col = 3
const QWEN_D_FLASH = `<table>
<tr><th>Model ID</th><th>Deployment scope</th><th>Input tokens per request</th><th>Input price (per 1 million tokens)</th><th>Output price (per 1 million tokens) Chain of thought + answer</th><th>Free quota</th></tr>
<tr><td><p>qwen3.8-flash</p></td><td><p>International</p></td><td><p>0&lt;Token&le;32K</p></td><td><p>$0.15</p></td><td><p>$0.47</p></td><td><p>1 million tokens</p></td></tr>
<tr><td><p>qwen3.6-flash</p></td><td><p>International</p></td><td><p>0&lt;Token&le;32K</p></td><td><p>$0.05</p></td><td><p>$0.25</p></td><td rowspan="2"><p>1 million tokens</p></td></tr>
<tr><td><p>32K&lt;Token&le;256K</p></td><td><p>$0.4</p></td><td><p>$1.6</p></td></tr>
<tr><td><p>qwen3.7-flash</p></td><td><p>International</p></td><td><p>0&lt;Token&le;32K</p></td><td><p>$0.1</p></td><td><p>$0.4</p></td><td rowspan="3"><p>1 million tokens</p></td></tr>
<tr><td><p>32K&lt;Token&le;128K</p></td><td><p>$0.4</p></td><td><p>$1.6</p></td></tr>
<tr><td><p>128K&lt;Token&le;256K</p></td><td><p>$0.8</p></td><td><p>$3.2</p></td></tr>
</table>`;

// Layout D, no tier column either (live table 84: captioner, output < input)
const QWEN_D_NOTIER = `<table>
<tr><th>Model ID</th><th>Deployment scope</th><th>Input price (per 1 million tokens)</th><th>Output price (per 1 million tokens)</th><th>Free quota</th></tr>
<tr><td><p>qwen3-omni-30b-a3b-captioner</p></td><td><p>International</p></td><td><p>$3.81</p></td><td><p>$3.06</p></td><td><p>1 million tokens</p></td></tr>
</table>`;

const QWEN_HTML = QWEN_MAIN + QWEN_MODE + QWEN_FLAT;
const QWEN_HTML_D = QWEN_HTML + QWEN_D_MAX + QWEN_D_FLASH + QWEN_D_NOTIER;

// 2026-11 live layout: "Service Deployment Scope" / "Input unit price (per
// million tokens)" headers and a new "Pattern" column between scope and tier.
// Same column order as layout A once Pattern is skipped.
const QWEN_PATTERN = `<table>
<tr><th rowspan="2">Model ID</th><th rowspan="2">Service Deployment Scope</th><th rowspan="2">Pattern</th><th rowspan="2">Input token range per request</th><th rowspan="2">Input unit price (per million tokens)</th><th colspan="2">Output unit price (per million tokens)</th><th rowspan="2">Free quota</th></tr>
<tr><th>Non-thinking mode</th><th>Thinking mode (chain-of-thought + response)</th></tr>
${[
  "qwen3.5-plus",
  "qwen3.5-flash",
  "qwen3.6-plus",
  "qwen3.6-flash",
  "qwen3.7-plus",
  "qwen3.7-flash",
  "qwen3.8-max",
  "qwen3.8-flash",
  "qwen-plus",
  "qwen-max",
  "qwen-turbo",
  "qwq-plus",
]
  .map(
    (id, i) =>
      `<tr><td><p>${id}</p></td><td><p>International</p></td><td><p>Non-thinking and thinking modes</p></td><td><p>0&lt;Token≤1M</p></td><td><p>$${(0.1 + i / 10).toFixed(1)}</p></td><td><p>$${(0.5 + i / 10).toFixed(1)}</p></td><td><p>$${(0.5 + i / 10).toFixed(1)}</p></td><td><p>1 million Tokens</p></td></tr>`,
  )
  .join("\n")}
</table>`;

test("qwen parser: 2026-11 headers (Service Deployment Scope / Input unit price) + Pattern column", () => {
  const models = parseQwen(QWEN_PATTERN);
  assert.equal(Object.keys(models).length, 12);
  assert.deepEqual(models["qwen3.5-plus"].entry.pricing.flat, {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
  });
  // A Global-scope row still cannot leak into the USD snapshot: dropping the
  // anchor fails closed instead of writing a gutted snapshot.
  const global = QWEN_PATTERN.replace("<p>International</p>", "<p>Global</p>");
  assert.throws(() => parseQwen(global), /anchor model qwen3.5-plus missing/);
});

// 2026-12 live layout (Qwen-Audio-ASR-Message table): same single-header /
// no-tier shape as QWEN_D_NOTIER, but prices render as "USD 0.93" instead of
// "$0.93". The row must parse — not silently drop (that drop tripped the
// price-watch shrink guard: 48 -> 47 models, CI red).
const QWEN_USD = `<table>
<tr><th>Model ID</th><th>Service Deployment Scope</th><th>Input unit price (per million tokens)</th><th>Output unit price (per million tokens)</th><th>Free quota</th></tr>
<tr><td>qwen-audio-3.1-asr-flash-message</td><td>International</td><td>USD 0.93</td><td>USD 0.70</td><td>1 million tokens</td></tr>
</table>`;

test("qwen parser: USD-prefixed prices (not just $) parse like dollar prices", () => {
  const models = parseQwen(QWEN_HTML + QWEN_USD);
  assert.equal(Object.keys(models).length, 13);
  assert.deepEqual(models["qwen-audio-3.1-asr-flash-message"].entry.pricing.flat, {
    input: 0.93,
    output: 0.7,
    cacheRead: 0.093,
    cacheWrite: 1.1625,
  });
});

test("qwen parser: layout D single-header tables, one output column, 3-cell tiers", () => {
  const models = parseQwen(QWEN_HTML_D);
  // 12 + qwen3.8-max + qwen3.7-max + qwen3.6-max-preview + qwen3.8-flash +
  // qwen3.6-flash + captioner; qwen3-max / qwen3.7-flash have 3 tiers ->
  // skipped, the Global row -> skipped
  assert.equal(Object.keys(models).length, 18);

  // output MAY be below input on the official page (captioner) — accepted
  assert.deepEqual(models["qwen3-omni-30b-a3b-captioner"].entry.pricing.flat, {
    input: 3.81,
    output: 3.06,
    cacheRead: 0.381,
    cacheWrite: 4.7625,
  });

  // ONE output column: quota text at col+2 must never be read as a price
  assert.deepEqual(models["qwen3.8-max"].entry.pricing.flat, {
    input: 2,
    output: 6,
    cacheRead: 0.2,
    cacheWrite: 2.5,
  });
  // model id survives a trailing note ("... context caching discount")
  assert.deepEqual(models["qwen3.7-max"].entry.pricing.flat, {
    input: 2.5,
    output: 7.5,
    cacheRead: 0.25,
    cacheWrite: 3.125,
  });
  // a Global-scope repeat on the same table never overwrites the USD price
  assert.equal(models["qwen3.8-max"].entry.pricing.flat.input, 2);

  // 3-cell continuation row builds the second tier (limit = its lower bound)
  assert.deepEqual(models["qwen3.6-max-preview"].entry.pricing.flat.tier, {
    limit: 32000,
    low: { input: 1.3, output: 7.8, cacheRead: 0.13, cacheWrite: 1.625 },
    high: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 },
  });

  // no-Mode variant: input at col 3 (never the quota/output columns)
  assert.deepEqual(models["qwen3.8-flash"].entry.pricing.flat, {
    input: 0.15,
    output: 0.47,
    cacheRead: 0.015,
    cacheWrite: 0.1875,
  });
  assert.deepEqual(models["qwen3.6-flash"].entry.pricing.flat.tier, {
    limit: 32000,
    low: { input: 0.05, output: 0.25, cacheRead: 0.005, cacheWrite: 0.0625 },
    high: { input: 0.4, output: 1.6, cacheRead: 0.04, cacheWrite: 0.5 },
  });

  // >2 tiers: that model drops out of the snapshot instead of failing it
  assert.ok(!("qwen3-max" in models));
  assert.ok(!("qwen3.7-flash" in models));
});

test("qwen parser: derives columns per layout, International-only, canonical output", () => {
  const models = parseQwen(QWEN_HTML);
  const ids = Object.keys(models);
  assert.equal(ids.length, 12);
  for (const id of [
    "qwen3.5-plus",
    "qwen3.7-plus",
    "qwen-plus",
    "qwen-max",
    "qwq-plus",
    "qwen3-next-80b-a3b-thinking",
    "qwen3-next-80b-a3b-instruct",
    "qwen3-235b-a22b-thinking-2507",
    "qwen3-235b-a22b-instruct-2507",
    "qwen-turbo",
    "qwen-vl-max",
    "qwen-plus-2025-01-25",
  ]) {
    assert.ok(models[id], `${id} missing`);
  }

  // EMPTY thinking-output cell (<ul><li></li></ul>) + "No tiered pricing" tier
  // cell — both live quirks — fall back to the Non-Thinking price, flat entry
  assert.deepEqual(models["qwen-plus-2025-01-25"].entry.pricing.flat, {
    input: 0.4,
    output: 1.2,
    cacheRead: 0.04,
    cacheWrite: 0.5,
  });

  // tier + cache ratios from the page note (10% read / 125% write)
  assert.deepEqual(models["qwen3.5-plus"].entry.pricing.flat.tier, {
    limit: 256000,
    low: { input: 0.4, output: 2.4, cacheRead: 0.04, cacheWrite: 0.5 },
    high: { input: 0.5, output: 3, cacheRead: 0.05, cacheWrite: 0.625 },
  });

  // "List price $X (Limited-time …)" -> list price
  assert.deepEqual(models["qwen3.7-plus"].entry.pricing.flat.tier.low, {
    input: 0.4,
    output: 1.6,
    cacheRead: 0.04,
    cacheWrite: 0.5,
  });

  // single-tier model -> flat, canonical output = Non-Thinking column ($1.2, not $4)
  assert.deepEqual(models["qwen-plus"].entry.pricing.flat, {
    input: 0.4,
    output: 1.2,
    cacheRead: 0.04,
    cacheWrite: 0.5,
  });
  assert.deepEqual(models["qwen-max"].entry.pricing.flat, {
    input: 1.4,
    output: 5.6,
    cacheRead: 0.14,
    cacheWrite: 1.75,
  });

  // Mode-column table: thinking-only rows fall back to the Thinking column
  assert.deepEqual(models["qwen3-next-80b-a3b-thinking"].entry.pricing.flat, {
    input: 0.15,
    output: 1.2,
    cacheRead: 0.015,
    cacheWrite: 0.1875,
  });
  assert.deepEqual(models["qwen3-235b-a22b-instruct-2507"].entry.pricing.flat, {
    input: 0.23,
    output: 0.92,
    cacheRead: 0.023,
    cacheWrite: 0.2875,
  });

  // No-tier table: input sits at column 2 — $0.05, never the output price
  assert.deepEqual(models["qwen-turbo"].entry.pricing.flat, {
    input: 0.05,
    output: 0.2,
    cacheRead: 0.005,
    cacheWrite: 0.0625,
  });

  // Global-scope row and the third-party deepseek row on the same page are skipped
  assert.equal(models["qwen-plus"].entry.pricing.flat.input, 0.4);
  assert.ok(!Object.keys(models).some((k) => k.startsWith("deepseek")));
  assert.ok(!("qwen-long" in models), "Global-scope qwen-long must be skipped");
});

test("qwen parser fails closed: signature / anchor / min count / dashes / >2 tiers", () => {
  // signature / anchor / count assertions unchanged — see below; the >2-tier
  // case is now a per-model skip, so it is asserted after the dashes case.
  assert.throws(() => parseQwen("<table><tr><td>nothing here</td></tr></table>"), /signature not found/);
  assert.throws(() => parseQwen(QWEN_HTML.replace("qwen3.5-plus", "qwen4.0-plus")), /anchor model qwen3.5-plus missing/);

  // a single surviving table (6 ids) is below MIN_MODELS=10
  assert.throws(() => parseQwen(QWEN_MAIN), /only \d+ models/);

  // thinking-only row with BOTH output columns "-" -> output 0 -> sanity fires
  const bothDash = QWEN_HTML.replace(
    "Non-Thinking mode only</p></td><td><p>$0.15</p></td><td><p>$1.2</p>",
    "Non-Thinking mode only</p></td><td><p>$0.15</p></td><td><p>-</p>",
  );
  assert.notEqual(bothDash, QWEN_HTML, "fixture replacement must have matched");
  assert.throws(() => parseQwen(bothDash), /insane prices for qwen3-next-80b-a3b-instruct/);

  // A third tier on a NON-anchor model: that model is skipped, the snapshot
  // still parses (3 tiers are not expressible as limit/low/high).
  const q37cont = `<tr><td><p>256K&lt;Token&le;1M</p></td><td><p>$1.2</p></td><td><p>$4.8</p></td><td><p>$4.8</p></td></tr>`;
  const thirdTier = `<tr><td><p>1M&lt;Token&le;4M</p></td><td><p>$1.2</p></td><td><p>$4.8</p></td><td><p>$4.8</p></td></tr>`;
  const threeTier = QWEN_HTML.replace(q37cont, `${q37cont}\n${thirdTier}`);
  assert.notEqual(threeTier, QWEN_HTML, "fixture replacement must have matched");
  const skipped = parseQwen(threeTier);
  assert.ok(!("qwen3.7-plus" in skipped), ">2 tiers -> the model drops out of the snapshot");
  assert.equal(Object.keys(skipped).length, 11, "every other model still parses");

  // On the ANCHOR the same skip surfaces through the anchor assertion — the
  // page changed shape, so the snapshot still refuses to write.
  const threeTierAnchor = QWEN_HTML.replace(QWEN_35_CONT, `${QWEN_35_CONT}\n${thirdTier}`);
  assert.notEqual(threeTierAnchor, QWEN_HTML, "fixture replacement must have matched");
  assert.throws(() => parseQwen(threeTierAnchor), /anchor model qwen3.5-plus missing/);
});

test("qwen snapshot carries source and capturedAt", () => {
  const snap = snapQwen(QWEN_HTML, "2026-09-24T05:17:00.000Z");
  assert.equal(snap.source, "qwen-official");
  assert.equal(snap.capturedAt, "2026-09-24T05:17:00.000Z");
});

// ---------------------------------------------------------------------------
// Tencent — TokenHub Hunyuan rows (escaped-JSON payload + badge stripping)
// ---------------------------------------------------------------------------

const TENCENT_ROWS = `<table>
<tr><td data-label="Model">Tencent Hunyuan Hy3</td><td data-label="Type">General &middot; Coding</td><td data-label="Input">$0.132</td><td data-label="Output">$0.528</td><td data-label="Cache hit">$0.033</td><td data-label="Action"><a href="#">Activate</a></td></tr>
<tr><td data-label="Model">Tencent Hunyuan Hy4 Preview <span class="custom-models__promo">New</span></td><td data-label="Type">Agentic</td><td data-label="Input">$0.834</td><td data-label="Output">$2.501</td><td data-label="Cache hit">$0.042</td><td data-label="Action"><a href="#">Activate</a></td></tr>
<tr><td data-label="Model">DeepSeek-V4-Flash (0731)</td><td data-label="Type">General</td><td data-label="Input">$0.14</td><td data-label="Output">$0.28</td><td data-label="Cache hit">$0.014</td><td data-label="Action"><a href="#">Activate</a></td></tr>
</table>`;

const escapeJson = (html) => html.replace(/"/g, '\\"').replace(/\n/g, "\\n");

test("tencent parser: Hunyuan-only ids, badge stripped, escaped payload unescaped", () => {
  const page = `<script>const payload = "${escapeJson(TENCENT_ROWS)}";</script>`;
  const models = parseTencent(page);
  assert.deepEqual(Object.keys(models).sort(), ["hy3", "hy4-preview"]);
  assert.deepEqual(models["hy3"].entry.pricing.flat, {
    input: 0.132,
    output: 0.528,
    cacheRead: 0.033,
    cacheWrite: 0,
  });
  assert.deepEqual(models["hy4-preview"].entry.pricing.flat, {
    input: 0.834,
    output: 2.501,
    cacheRead: 0.042,
    cacheWrite: 0,
  });

  // raw (non-escaped) server-rendered table also parses
  const raw = parseTencent(TENCENT_ROWS);
  assert.deepEqual(Object.keys(raw).sort(), ["hy3", "hy4-preview"]);
});

test("tencent parser fails closed on missing rows / anchor", () => {
  assert.throws(() => parseTencent("<html><table><tr><td>nope</td></tr></table></html>"), /no Tencent Hunyuan rows/);
  assert.throws(() => parseTencent(TENCENT_ROWS.replace("Tencent Hunyuan Hy3", "Tencent Hunyuan HyX")), /anchor model hy3 missing/);
  assert.throws(() => parseTencent(TENCENT_ROWS.replace("$0.528", "$0.01")), /insane prices for hy3/);
});

test("tencent snapshot carries source and capturedAt", () => {
  const snap = snapTencent(TENCENT_ROWS, "2026-09-24T05:17:00.000Z");
  assert.equal(snap.source, "tencent-official");
  assert.equal(snap.capturedAt, "2026-09-24T05:17:00.000Z");
});

// ---------------------------------------------------------------------------
// TypeSafe — Jev pricing from models.md
// ---------------------------------------------------------------------------

const TYPESAFE_MD = `# Models

## Current models

| | Jev 1.14 | Jev 1.13 |
| :- | :- | :- |
| Model ID | \`jev-1.14.0\` | \`jev-1.13.0\` |
| Price (per Btok / per Mtok) | \$42 / \$0.042 | \$42 / \$0.042 |
| Context length | 64k per-request / 32k per-question | 64k per-request / 32k per-question |
| Input | Text | Text |
`;

test("typesafe parser reads Jev models with per-Mtok price and free output", () => {
  const models = parseTypesafe(TYPESAFE_MD);
  assert.equal(Object.keys(models).length, 2);
  assert.ok(models["jev-1.14.0"]);
  assert.ok(models["jev-1.13.0"]);
  assert.deepEqual(models["jev-1.14.0"].entry.pricing.flat, {
    input: 0.042,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.deepEqual(models["jev-1.13.0"].entry.pricing.flat, {
    input: 0.042,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
});

test("MEC-E55: typesafe reads per-Mtok from the header order, and rejects a swapped pair", () => {
  const swappedHeader = TYPESAFE_MD.replace("Price (per Btok / per Mtok)", "Price (per Mtok / per Btok)").replaceAll(
    "$42 / $0.042",
    "$0.042 / $42"
  );
  assert.equal(parseTypesafe(swappedHeader)["jev-1.14.0"].entry.pricing.flat.input, 0.042);
  // Same swapped values under the ORIGINAL header would bill 1000x — must fail.
  assert.throws(
    () => parseTypesafe(TYPESAFE_MD.replaceAll("$42 / $0.042", "$0.042 / $42")),
    /invalid price/
  );
});

test("typesafe parser fails closed on missing section / anchor / price", () => {
  assert.throws(() => parseTypesafe("# no pricing"), /Current models/);
  assert.throws(() => parseTypesafe(TYPESAFE_MD.replace("jev-1.14.0", "jev-9.0.0")), /anchor model jev-1.14.0 missing/);
  // Both models have zero price -> should fail sanity (price > 0 required)
  const badPrice = `# Models

## Current models

| | Jev 1.14 | Jev 1.13 |
| :- | :- | :- |
| Model ID | \`jev-1.14.0\` | \`jev-1.13.0\` |
| Price (per Btok / per Mtok) | \$42 / \$0.000 | \$42 / \$0.000 |
| Context length | 64k per-request / 32k per-question | 64k per-request / 32k per-question |
| Input | Text | Text |
`;
  assert.throws(() => parseTypesafe(badPrice), /invalid price/);
});

test("typesafe snapshot carries source and capturedAt", () => {
  const snap = snapTypesafe(TYPESAFE_MD, "2026-09-24T05:17:00.000Z");
  assert.equal(snap.source, "typesafe-official");
  assert.equal(snap.capturedAt, "2026-09-24T05:17:00.000Z");
  assert.ok(snap.models["jev-1.14.0"]);
});

// ---------------------------------------------------------------------------
// MiniMax - official pay-as-you-go markdown (lead table + Standard + Priority)
// ---------------------------------------------------------------------------

const MINIMAX_TABLE_HEADER = `| **Model** | **Input** \\$ / M tokens | **Output** \\$ / M tokens | **Prompt caching Read** \\$ / M tokens |
| :- | :-: | :-: | :-: |`;

const MINIMAX_MD = `# Pricing Overview

## LLM

[Recharge Now](https://platform.minimax.io/user-center/payment/balance)

${MINIMAX_TABLE_HEADER}
| **MiniMax-M3.1-Flash** | \\$0.15 | \\$0.60 | \\$0.015 |

**Standard**

${MINIMAX_TABLE_HEADER}
| **MiniMax-M3** ≤ 512k input tokens Permanent 50% off | ~~\\$0.60~~ \\$0.30 | ~~\\$2.40~~ \\$1.20 | ~~\\$0.12~~ \\$0.06 |
| **MiniMax-M3** > 512k input tokens\\* Permanent 50% off | ~~\\$1.20~~ \\$0.60 | ~~\\$4.80~~ \\$2.40 | ~~\\$0.24~~ \\$0.12 |

**Priority**\\*

${MINIMAX_TABLE_HEADER}
| **MiniMax-M3** ≤ 512k input tokens Permanent 50% off | ~~\\$0.90~~ \\$0.45 | ~~\\$3.60~~ \\$1.80 | ~~\\$0.18~~ \\$0.09 |
| **MiniMax-M3** > 512k input tokens Permanent 50% off | ~~\\$1.80~~ \\$0.90 | ~~\\$7.20~~ \\$3.60 | ~~\\$0.36~~ \\$0.18 |
| **MiniMax-M9-Priority-Only** | \\$9.00 | \\$9.00 | \\$9.00 |

\\* Priority provides priority admission for faster response times.

## Video

| Model | Price |
| :- | :- |
| MiniMax-H3 | \\$0.13 |
`;

test("minimax parser: flat M3.1-Flash, 512k tier for M3, struck price wins", () => {
  const models = parseMinimax(MINIMAX_MD);
  assert.deepEqual(Object.keys(models).sort(), ["MiniMax-M3", "MiniMax-M3.1-Flash"]);

  // list price, not the struck-through previous price
  assert.deepEqual(models["MiniMax-M3.1-Flash"].entry.pricing.flat, {
    input: 0.15,
    output: 0.6,
    cacheRead: 0.015,
    cacheWrite: 0,
  });

  // the "> 512k" row is the long-context leg of the same model
  assert.deepEqual(models["MiniMax-M3"].entry.pricing.flat.tier, {
    limit: 512000,
    low: { input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0 },
    high: { input: 0.6, output: 2.4, cacheRead: 0.12, cacheWrite: 0 },
  });
});

test("minimax parser: Priority is ignored entirely (no 1.5x table, no Priority-only models)", () => {
  const models = parseMinimax(MINIMAX_MD);
  assert.equal(models["MiniMax-M3"].entry.pricing.flat.tier.low.input, 0.3); // not 0.45
  assert.equal(models["MiniMax-M3"].entry.pricing.flat.tier.high.output, 2.4); // not 3.60
  assert.ok(!("MiniMax-M9-Priority-Only" in models), "Priority-only models must never be priced");
});

test("minimax parser fails closed on layout drift / missing anchor / zero price", () => {
  assert.throws(() => parseMinimax("# no pricing"), /'## LLM' section missing/);
  assert.throws(() => parseMinimax(MINIMAX_MD.replace("MiniMax-M3.1-Flash", "MiniMax-M4")), /anchor model MiniMax-M3.1-Flash missing/);
  const zero = MINIMAX_MD.replace("| \\$0.15 | \\$0.60 |", "| \\$0.00 | \\$0.60 |");
  assert.notEqual(zero, MINIMAX_MD, "fixture replacement must have matched");
  assert.throws(() => parseMinimax(zero), /unexpected prices for MiniMax-M3.1-Flash/);
});

test("minimax snapshot carries source and capturedAt", () => {
  const snap = snapMinimax(MINIMAX_MD, "2026-10-24T05:17:00.000Z");
  assert.equal(snap.source, "minimax-official");
  assert.equal(snap.capturedAt, "2026-10-24T05:17:00.000Z");
  assert.ok(snap.models["MiniMax-M3.1-Flash"]);
});

test("minimax parser reads blockquote [tab] Standard tables (live docs layout)", () => {
  // The docs wrap the Standard/Priority tables in "> [tab] ..." quotes;
  // the bare-**Standard** fixture above would otherwise parse only the lead
  // table (1 model) and trip the MIN_MODELS guard.
  const quoted = MINIMAX_MD.replaceAll("**Standard**", "[tab] Standard")
    .replaceAll("**Priority**\\*", "[tab] Priority*")
    .split("\n")
    .map((l) => (l.startsWith("|") || l.startsWith("[tab]") ? `> ${l}` : l))
    .join("\n");
  assert.ok(quoted.includes("> [tab] Standard"), "fixture must carry the quoted tab marker");
  const models = parseMinimax(quoted);
  assert.deepEqual(Object.keys(models).sort(), ["MiniMax-M3", "MiniMax-M3.1-Flash"]);
  assert.equal(models["MiniMax-M3"].entry.pricing.flat.tier.low.input, 0.3);
});

test("minimax parser: Official Models + nested Legacy accordion, skips partner and third-party rows", () => {
  const qh = MINIMAX_TABLE_HEADER.split("\n")
    .map((l) => `> > ${l}`)
    .join("\n");
  const live = `# Pricing Overview

## LLM

### Official Models

${MINIMAX_TABLE_HEADER}
| **MiniMax-M4** | \\$0.80 | \\$3.10 | \\$0.05 |
| **MiniMax-M4-Highspeed** | \\$1.60 | \\$6.20 | \\$0.10 |
| **MiniMax-M4** US Hosting (by partners) | \\$1.20 | \\$4.65 | \\$0.075 |
| **MiniMax-M4-Highspeed** US Hosting (by partners) | \\$2.40 | \\$9.30 | \\$0.15 |
| **MiniMax-M3.1-Flash** | \\$0.15 | \\$0.60 | \\$0.015 |

### Third-Party Models

${MINIMAX_TABLE_HEADER}
| **DeepSeek-Flash** (Peak) | \\$0.30 | \\$1.20 | \\$0.006 |
| **DeepSeek-Flash** (Off-peak) | \\$0.15 | \\$0.60 | \\$0.003 |

> [accordion] Legacy Models
>
> > [tab] Standard
> >
${qh}
> > | **MiniMax-M3** = 512k input tokens Permanent 50% off | ~~\\$0.60~~ \\$0.30 | ~~\\$2.40~~ \\$1.20 | ~~\\$0.12~~ \\$0.06 |
> > | **MiniMax-M3** > 512k input tokens\\* Permanent 50% off | ~~\\$1.20~~ \\$0.60 | ~~\\$4.80~~ \\$2.40 | ~~\\$0.24~~ \\$0.12 |
>
> > [tab] Priority\\*
> >
${qh}
> > | **MiniMax-M3** = 512k input tokens Permanent 50% off | ~~\\$0.90~~ \\$0.45 | ~~\\$3.60~~ \\$1.80 | ~~\\$0.18~~ \\$0.09 |
> > | **MiniMax-M3** > 512k input tokens Permanent 50% off | ~~\\$1.80~~ \\$0.90 | ~~\\$7.20~~ \\$3.60 | ~~\\$0.36~~ \\$0.18 |

## Video

| Model | Price |
| :- | :- |
| MiniMax-H3 | \\$0.13 |
`;
  const models = parseMinimax(live);
  assert.deepEqual(Object.keys(models).sort(), [
    "MiniMax-M3",
    "MiniMax-M3.1-Flash",
    "MiniMax-M4",
    "MiniMax-M4-Highspeed",
  ]);
  // partner US Hosting rows must not overwrite the standard M4 prices
  assert.deepEqual(models["MiniMax-M4"].entry.pricing.flat, {
    input: 0.8,
    output: 3.1,
    cacheRead: 0.05,
    cacheWrite: 0,
  });
  assert.deepEqual(models["MiniMax-M4-Highspeed"].entry.pricing.flat, {
    input: 1.6,
    output: 6.2,
    cacheRead: 0.1,
    cacheWrite: 0,
  });
  // nested legacy Standard tab still yields the 512k tier (not Priority 1.5x)
  assert.deepEqual(models["MiniMax-M3"].entry.pricing.flat.tier, {
    limit: 512000,
    low: { input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0 },
    high: { input: 0.6, output: 2.4, cacheRead: 0.12, cacheWrite: 0 },
  });
});

// ---------------------------------------------------------------------------
// Z.ai — GLM pricing from HTML tables ($ per 1M tokens)
// ---------------------------------------------------------------------------

// The page publishes five 5-column price tables (latest/text/other-text/vision,
// plus an audio one) next to several 2-column tables (tools, images, agents,
// video). Only the 5-column Model/Input/Cached Input/Cached Input Storage/Output
// shape is a token price; the "Cached Input Storage" cell is a storage promo,
// never a cacheWrite. Free rows are skipped, and "-"/"\" cells mean "not billed".
const ZAI_HEADER = `<tr><th>Model</th><th>Input</th><th>Cached Input</th><th>Cached Input Storage</th><th>Output</th></tr>`;

const ZAI_HTML = `<h2>Latest Models</h2>
<table>
${ZAI_HEADER}
<tr><td>GLM-5.3</td><td>$1.4</td><td>$0.26</td><td>Limited-time Free</td><td>$4.4</td></tr>
<tr><td>GLM-5.3-Flash</td><td>$0.15</td><td>$0.03</td><td>Limited-time Free</td><td>$0.50</td></tr>
<tr><td>GLM-5.3-FlashX</td><td>$0.37</td><td>$0.075</td><td>Limited-time Free</td><td>$1.25</td></tr>
</table>
<h2>Text Models</h2>
<table>
${ZAI_HEADER}
<tr><td>GLM-5.3-FlashX-Legal</td><td>$0.37</td><td>$0.075</td><td>Limited-time Free</td><td>$1.25</td></tr>
<tr><td>GLM-5.2</td><td>$1.4</td><td>$0.26</td><td>Limited-time Free</td><td>$4.4</td></tr>
<tr><td>GLM-5.1</td><td>$1.4</td><td>$0.26</td><td>Limited-time Free</td><td>$4.4</td></tr>
<tr><td>GLM-5</td><td>$1</td><td>$0.2</td><td>Limited-time Free</td><td>$3.2</td></tr>
<tr><td>GLM-4.7</td><td>$0.6</td><td>$0.11</td><td>Limited-time Free</td><td>$2.2</td></tr>
<tr><td>GLM-4.6</td><td>$0.6</td><td>$0.11</td><td>Limited-time Free</td><td>$2.2</td></tr>
</table>
<table>
<tr><th>Tool</th><th>Cost</th></tr>
<tr><td>Web Search</td><td>$0.01 / use</td></tr>
</table>
<table>
<tr><th>Model</th><th>Price</th></tr>
<tr><td>GLM-Image</td><td>$0.015</td></tr>
</table>
<h2>Other Pricing</h2>
<table>
${ZAI_HEADER}
<tr><td>GLM-4.7-FlashX</td><td>$0.07</td><td>$0.01</td><td>Limited-time Free</td><td>$0.4</td></tr>
<tr><td>GLM-4.5</td><td>$0.6</td><td>$0.11</td><td>Limited-time Free</td><td>$2.2</td></tr>
<tr><td>GLM-4.5-X</td><td>$2.2</td><td>$0.45</td><td>Limited-time Free</td><td>$8.9</td></tr>
<tr><td>GLM-4.5-Air</td><td>$0.2</td><td>$0.03</td><td>Limited-time Free</td><td>$1.1</td></tr>
<tr><td>GLM-4.5-AirX</td><td>$1.1</td><td>$0.22</td><td>Limited-time Free</td><td>$4.5</td></tr>
<tr><td>GLM-4-32B-0414-128K</td><td>$0.1</td><td>-</td><td>-</td><td>$0.1</td></tr>
<tr><td>GLM-4.7-Flash</td><td>Free</td><td>Free</td><td>Free</td><td>Free</td></tr>
<tr><td>GLM-4.5-Flash</td><td>Free</td><td>Free</td><td>Free</td><td>Free</td></tr>
</table>
<table>
${ZAI_HEADER}
<tr><td>GLM-4.6V</td><td>$0.3</td><td>$0.05</td><td>Limited-time Free</td><td>$0.9</td></tr>
<tr><td>GLM-OCR</td><td>$0.03</td><td>\\</td><td>\\</td><td>$0.03</td></tr>
<tr><td>GLM-4.6V-FlashX</td><td>$0.04</td><td>$0.004</td><td>Limited-time Free</td><td>$0.4</td></tr>
<tr><td>GLM-4.5V</td><td>$0.6</td><td>$0.11</td><td>Limited-time Free</td><td>$1.8</td></tr>
<tr><td>GLM-4.6V-Flash</td><td>Free</td><td>Free</td><td>Free</td><td>Free</td></tr>
</table>`;

test("zai parser reads 5-column USD tables, canonical ids, skips free rows", () => {
  const models = parseZai(ZAI_HTML);

  // 19 priced rows; the three all-"Free" rows carry no price and stay unpriced
  // (an override, not this parser, is how a genuinely free model reads "free").
  assert.equal(Object.keys(models).length, 19);
  for (const id of ["glm-4.7-flash", "glm-4.5-flash", "glm-4.6v-flash"]) {
    assert.ok(!(id in models), `${id} is free and must not be priced`);
  }
  // 2-column tables are not token prices
  assert.ok(!("web-search" in models) && !("glm-image" in models));

  assert.deepEqual(models["glm-5.3"].entry.pricing.flat, {
    input: 1.4,
    output: 4.4,
    cacheRead: 0.26,
    cacheWrite: 0,
  });
  // label -> canonical routing id (GLM-4.5V is `glm-4.5v`, not `glm-4.5-v`)
  assert.ok(models["glm-4.5v"], "GLM-4.5V must canonicalize to glm-4.5v");
  // "-" and "\" mean "not billed", so cacheRead is 0 - never NaN
  assert.equal(models["glm-4-32b-0414-128k"].entry.pricing.flat.cacheRead, 0);
  assert.equal(models["glm-ocr"].entry.pricing.flat.cacheRead, 0);
  // the storage promo ("Limited-time Free") is not a cacheWrite
  for (const m of Object.values(models)) assert.equal(m.entry.pricing.flat.cacheWrite, 0);
});

test("zai parser fails closed on layout drift / missing anchor / too few rows", () => {
  assert.throws(() => parseZai("<html><body>moved</body></html>"), /no model rows parsed/);
  assert.throws(
    () => parseZai(ZAI_HTML.replace("<td>GLM-5.3</td>", "<td>GLM-9.9</td>")),
    /anchor model glm-5.3 missing/,
  );

  // a real page always carries far more than 10 priced rows
  const tiny = `<table>${ZAI_HEADER}
<tr><td>GLM-5.3</td><td>$1.4</td><td>$0.26</td><td>Limited-time Free</td><td>$4.4</td></tr>
<tr><td>GLM-5</td><td>$1</td><td>$0.2</td><td>Limited-time Free</td><td>$3.2</td></tr>
<tr><td>GLM-4.6</td><td>$0.6</td><td>$0.11</td><td>Limited-time Free</td><td>$2.2</td></tr>
</table>`;
  assert.throws(() => parseZai(tiny), /only 3 models \(<10\)/);
});

const zaiRow = (name, inp, cache, out) =>
  `<tr><td>${name}</td><td>${inp}</td><td>${cache}</td><td>Limited-time Free</td><td>${out}</td></tr>`;
const zaiTen = ({ inp = "USD 1.4", cache = "USD 0.26", out = "USD 4.4" } = {}) => {
  const rows = [zaiRow("GLM-5.3", inp, cache, out)];
  for (let i = 1; i < 10; i++) rows.push(zaiRow(`GLM-X${i}`, "USD 1", "USD 0.1", "USD 2"));
  return `<table>${ZAI_HEADER}${rows.join("")}</table>`;
};

test("MEC-E61: zai parser accepts USD-prefixed prices", () => {
  const models = parseZai(zaiTen());
  assert.deepEqual(models["glm-5.3"].entry.pricing.flat, { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 });
});

test("MEC-E60: zai parser fails closed on a duplicate model id", () => {
  const dup = `<table>${ZAI_HEADER}${zaiRow("GLM-5.3", "$1", "$0.1", "$2")}${zaiRow("GLM-5.3", "$9", "$0.1", "$2")}</table>`;
  assert.throws(() => parseZai(dup), /duplicate model id glm-5\.3/);
});

test("MEC-E61: zai parser rejects cacheRead above input", () => {
  assert.throws(() => parseZai(zaiTen({ cache: "USD 99" })), /invalid prices for glm-5\.3/);
});

test("zai snapshot carries source and capturedAt", () => {
  const snap = snapZai(ZAI_HTML, "2026-10-24T11:47:24.986Z");
  assert.equal(snap.source, "zai-official");
  assert.equal(snap.capturedAt, "2026-10-24T11:47:24.986Z");
  assert.ok(snap.models["glm-5.3"]);
});

// ---------------------------------------------------------------------------
// Meta — Model API markdown (Wonder / Spark / Ember sections)
// ---------------------------------------------------------------------------

const META_MD = `### Muse Wonder
Model: \`muse-wonder-1.0\`
| | Standard |
| :- | :- |
| Input | $1.00 |
| Cached Input | $0.10 |
| Output | $2.00 |

### Muse Spark
Models: \`muse-spark-1.1\`, \`muse-spark-1.2\`, \`muse-spark-1.3\`, \`muse-spark-1.4\`, \`muse-spark-1.5\`
| | Contributor | Standard |
| :- | :- | :- |
| Input | $0.50 | $1.00 |
| Cached Input | $0.05 | $0.10 |
| Output | $1.00 | $2.00 |

### Muse Ember
Model: \`muse-ember-1.1\`
| | Standard mode |
| :- | :- |
| Input | $1.00 |
| Cached Input | $0.10 |
| Output | $2.00 |

| | Up to 256K tokens | Over 256K tokens |
| :- | :- | :- |
| Input | $1.00 | $2.00 |
| Cached Input | $0.10 | $0.20 |
| Output | $2.00 | $4.00 |
`;

test("MEC-E21: meta parser reads the Ember tier limit and flat id from the page", () => {
  const models = parseMeta(META_MD);
  assert.equal(models["muse-ember-1.1"].entry.pricing.flat.input, 1);
  assert.equal(models["muse-ember"].entry.pricing.flat.tier.limit, 256000);
  assert.equal(models["muse-ember-1.0"].entry.pricing.flat.tier.limit, 256000);
  // A renamed flat Ember model on the page must not be emitted under the old
  // hardcoded id: the anchor check fails closed instead.
  assert.throws(() => parseMeta(META_MD.replace("muse-ember-1.1", "muse-ember-1.9")), /anchor model/);
});

test("meta parser accepts the Standard-only Spark table after Contributor removal", () => {
  const md = `### Muse Wonder
Model: \`muse-wonder-1.0\`.
| Usage | Standard mode (per 1M tokens) |
| :-- | :-- |
| Cached input | $0.20 |
| Input | $4.00 |
| Output | $20.00 |

### Muse Spark
Models: \`muse-spark-1.3\`, \`muse-spark-1.2\`, and \`muse-spark-1.1\`, in Standard mode.
| Usage | Standard mode (per 1M tokens) |
| :-- | :-- |
| Cached input | $0.15 |
| Input | $1.25 |
| Output | $4.25 |

### Muse Ember
Models: \`muse-ember-1.1\` and \`muse-ember-1.0\`, in Standard mode only.

Muse Ember 1.1 (\`muse-ember-1.1\`) rates:

| Usage | Standard mode (per 1M tokens) |
| :-- | :-- |
| Cached input | $0.002 |
| Input | $0.07 |
| Output | $0.35 |

| Usage | Up to 200K input tokens (per 1M tokens) | Over 200K input tokens (per 1M tokens) |
| :-- | :-- | :-- |
| Cached input | $0.004 | $0.012 |
| Input | $0.10 | $0.30 |
| Output | $0.50 | $1.50 |
`;
  const models = parseMeta(md);
  assert.deepEqual(Object.keys(models).sort(), [
    "muse-ember", "muse-ember-1.0", "muse-ember-1.1", "muse-spark-1.1", "muse-spark-1.2", "muse-spark-1.3", "muse-wonder-1.0",
  ]);
  assert.deepEqual(models["muse-spark-1.3"].entry.pricing.flat, {
    input: 1.25, output: 4.25, cacheRead: 0.15, cacheWrite: 0,
  });
  assert.equal(models["muse-spark-1.3-contributor"], undefined);
});

// ---------------------------------------------------------------------------
// LongCat (Meituan) — one model per VitePress page, USD edition table only
// ---------------------------------------------------------------------------

const LONGCAT_25_HTML = `<html><head><title>LongCat-2.5-Preview | LongCat API Docs</title></head><body>
<h1>Models &amp; Pricing</h1>
<h2>Pay-As-You-Go currently supports LongCat-2.5-Preview.</h2>
<div data-edition-only="ai"><table>
<tr><th>Item</th><th>Discounted Price $/1M Tokens (limited-time)</th></tr>
<tr><td>Uncached Input</td><td>$0.30</td></tr>
<tr><td>Cached Input</td><td>$0.006</td></tr>
<tr><td>Output</td><td>$1.20</td></tr>
</table></div>
<div data-edition-only="chat com"><table>
<tr><th>Item</th><th>Discounted Price $/1M Tokens (limited-time)</th></tr>
<tr><td>Uncached Input</td><td>¥2</td></tr>
<tr><td>Cached Input</td><td>¥0.04</td></tr>
<tr><td>Output</td><td>¥8</td></tr>
</table></div>
</body></html>`;

const LONGCAT_20_HTML = LONGCAT_25_HTML.replace(/LongCat-2\.5-Preview/g, "LongCat-2.0");

test("longcat parser: title names the model, USD table prices it, ¥ edition ignored", () => {
  const models = parseLongcat(LONGCAT_25_HTML);
  assert.deepEqual(Object.keys(models), ["longcat-2.5-preview"]);
  assert.equal(models["longcat-2.5-preview"].label, "LongCat-2.5-Preview");
  assert.deepEqual(models["longcat-2.5-preview"].entry.pricing.flat, {
    input: 0.3,
    output: 1.2,
    cacheRead: 0.006,
    cacheWrite: 0,
  });
});

test("longcat parser fails closed on missing title / no USD table / bad prices", () => {
  assert.throws(
    () => parseLongcat(LONGCAT_25_HTML.replace(/<title>[\s\S]*?<\/title>/, "")),
    /title does not name the model/,
  );
  assert.throws(
    () => parseLongcat(LONGCAT_25_HTML.replace(/<table[\s\S]*?<\/table>/g, "")),
    /no price table found/,
  );
  // every table in CNY -> the USD row is gone, so nothing may be priced
  assert.throws(
    () => parseLongcat(LONGCAT_25_HTML.replace(/\$0\.30/g, "¥2").replace(/\$1\.20/g, "¥8")),
    /no USD token table found/,
  );
  // a row silently dropped must not fall back to 0
  assert.throws(
    () => parseLongcat(LONGCAT_25_HTML.replace("<tr><td>Output</td><td>$1.20</td></tr>", "")),
    /no USD token table found/,
  );
  // cached input can never exceed the uncached price
  assert.throws(
    () => parseLongcat(LONGCAT_25_HTML.replace("$0.006", "$3.00")),
    /invalid cached input for longcat-2.5-preview/,
  );
});

test("longcat snapshot carries source and capturedAt", () => {
  const snap = snapLongcat(LONGCAT_25_HTML, "2026-10-28T06:00:00.000Z");
  assert.equal(snap.source, "longcat-official");
  assert.equal(snap.capturedAt, "2026-10-28T06:00:00.000Z");
  assert.ok(snap.models["longcat-2.5-preview"]);
});

test("longcat pages merge into one snapshot; a duplicated model refuses", () => {
  const a = snapLongcat(LONGCAT_25_HTML, "2026-10-28T06:00:00.000Z");
  const b = snapLongcat(LONGCAT_20_HTML, "2026-10-28T06:00:00.000Z");
  const merged = mergeSnapshots("longcat-official", "2026-10-28T06:00:00.000Z", [a, b]);
  assert.deepEqual(Object.keys(merged.models).sort(), ["longcat-2.0", "longcat-2.5-preview"]);
  assert.equal(merged.models["longcat-2.0"].entry.pricing.flat.output, 1.2);
  assert.throws(
    () => mergeSnapshots("longcat-official", "2026-10-28T06:00:00.000Z", [a, a]),
    /duplicate model longcat-2.5-preview across pages/,
  );
});

// ---------------------------------------------------------------------------
// Cross-source snapshot contract (price-history -> preset round trip)
// ---------------------------------------------------------------------------

test("parser-backed snapshots round-trip into valid presets", async () => {
  const { versionsFromSnapshots, presetFromVersions } = await import("../../extension/shared/price-history.js");
  const cases = [
    ["openai-official", snapOpenAI(OPENAI_MD, "2026-09-24T05:17:00.000Z"), "gpt-6-luna"],
    ["xai-official", snapXai(XAI_MD, "2026-09-24T05:17:00.000Z"), "grok-4.7"],
    ["qwen-official", snapQwen(QWEN_HTML, "2026-09-24T05:17:00.000Z"), "qwen3.5-plus"],
    ["tencent-official", snapTencent(TENCENT_ROWS, "2026-09-24T05:17:00.000Z"), "hy3"],
    ["typesafe-official", snapTypesafe(TYPESAFE_MD, "2026-09-24T05:17:00.000Z"), "jev-1.14.0"],
    ["minimax-official", snapMinimax(MINIMAX_MD, "2026-10-24T05:17:00.000Z"), "MiniMax-M3.1-Flash", "minimax-m3.1-flash"],
    ["zai-official", snapZai(ZAI_HTML, "2026-10-24T11:47:24.986Z"), "glm-5.3"],
    ["longcat-official", snapLongcat(LONGCAT_25_HTML, "2026-10-28T06:00:00.000Z"), "longcat-2.5-preview"],
  ];
  for (const [source, snap, id, target = id] of cases) {
    const state = versionsFromSnapshots([snap]);
    const preset = presetFromVersions(state, { source });
    const key = preset.modelMap[`${source}:${id}`];
    assert.equal(key, `${source}:${target}`, `${source}: modelMap missing ${id}`);
    assert.ok(preset.targets[key].rates.length >= 1, `${source}: no rates for ${id}`);
  }
});
const SUBQ_HTML = `<section>
  <div class="sv-pricing__grid">
    <div class="sv-price"><span class="sv-price__num">$0.10</span><span class="sv-price__label">Input tokens, per 1M</span></div>
    <div class="sv-price"><span class="sv-price__num">$0.50</span><span class="sv-price__label">Output tokens, per 1M</span></div>
    <div class="sv-price"><span class="sv-price__num">$0.01</span><span class="sv-price__label">Cached input tokens, per 1M</span></div>
  </div>
  <div class="sv-pricing__cta"></div>
</section>`;

const SUBQ_EXPECTED = {
  input: 0.1,
  output: 0.5,
  cacheRead: 0.01,
  cacheWrite: 0,
};

test("subq parser reads Savant pricing from the official pricing grid", () => {
  const models = parseSubq(SUBQ_HTML);
  assert.deepEqual(models["subq-savant-1.4"].entry.pricing.flat, SUBQ_EXPECTED);
  assert.deepEqual(models["subq-savant-1.5"].entry.pricing.flat, SUBQ_EXPECTED);
});

const SUBQ_WAYS_HTML = `<section>
  <div class="sv-ways">
    <div class="sv-way">
      <dl>
        <div class="sv-way__row"><dt>Explorer</dt><dd><s>$50</s>$30 per month</dd></div>
      </dl>
    </div>
    <div class="sv-way">
      <dl>
        <div class="sv-way__row"><dt>Input tokens</dt><dd><span data-promo data-promo-end="2026-12-28T08:00:00Z"><s><span class="vh">Was </span>$0.10</s><span class="vh">, now </span>$0.05</span><span data-promo-post data-promo-end="2026-12-28T08:00:00Z" hidden>$0.10</span><span class="vh"> per 1M tokens</span></dd></div>
        <div class="sv-way__row"><dt>Output tokens</dt><dd><span data-promo data-promo-end="2026-12-28T08:00:00Z"><s><span class="vh">Was </span>$0.50</s><span class="vh">, now </span>$0.25</span><span data-promo-post data-promo-end="2026-12-28T08:00:00Z" hidden>$0.50</span><span class="vh"> per 1M tokens</span></dd></div>
        <div class="sv-way__row"><dt>Cached input tokens</dt><dd><span data-promo data-promo-end="2026-12-28T08:00:00Z"><s><span class="vh">Was </span>$0.01</s><span class="vh">, now </span>$0.005</span><span data-promo-post data-promo-end="2026-12-28T08:00:00Z" hidden>$0.01</span><span class="vh"> per 1M tokens</span></dd></div>
      </dl>
    </div>
  </div>
  <div class="sv-pricing__cta"></div>
</section>`;

test("subq parser reads the post-promo list price from the redesigned ways layout", () => {
  const models = parseSubq(SUBQ_WAYS_HTML);
  assert.deepEqual(models["subq-savant-1.4"].entry.pricing.flat, SUBQ_EXPECTED);
  assert.deepEqual(models["subq-savant-1.5"].entry.pricing.flat, SUBQ_EXPECTED);
});

test("subq parser reads plain row prices when no promo markup is present", () => {
  const html = `<div class="sv-ways"><div class="sv-way"><dl>
    <div class="sv-way__row"><dt>Input tokens</dt><dd>$0.12<span class="vh"> per 1M tokens</span></dd></div>
    <div class="sv-way__row"><dt>Output tokens</dt><dd>$0.60<span class="vh"> per 1M tokens</span></dd></div>
    <div class="sv-way__row"><dt>Cached input tokens</dt><dd>$0.02<span class="vh"> per 1M tokens</span></dd></div>
  </dl></div></div><div class="sv-pricing__cta"></div>`;
  const models = parseSubq(html);
  const flat = { input: 0.12, output: 0.6, cacheRead: 0.02, cacheWrite: 0 };
  assert.deepEqual(models["subq-savant-1.4"].entry.pricing.flat, flat);
  assert.deepEqual(models["subq-savant-1.5"].entry.pricing.flat, flat);
});

test("subq parser fails closed on an insane price in the ways layout", () => {
  assert.throws(() => parseSubq(SUBQ_WAYS_HTML.replace("hidden>$0.10", "hidden>$0")), /insane prices/);
});

test("subq parser fails closed on missing grid or bad prices", () => {
  assert.throws(() => parseSubq("<div>no pricing</div>"), /pricing grid not found/);
  assert.throws(() => parseSubq(SUBQ_HTML.replace("$0.10", "$0")), /insane prices/);
});

test("subq snapshot carries source and capturedAt", () => {
  const snap = snapSubq(SUBQ_HTML, "2026-12-08T00:00:00.000Z");
  assert.equal(snap.source, "subq-official");
  assert.equal(snap.capturedAt, "2026-12-08T00:00:00.000Z");
  assert.ok(snap.models["subq-savant-1.4"]);
  assert.ok(snap.models["subq-savant-1.5"]);
  assert.deepEqual(snap.models["subq-savant-1.5"], {
    label: "SubQ Savant 1.5",
    entry: { pricing: { flat: SUBQ_EXPECTED } },
  });
});
