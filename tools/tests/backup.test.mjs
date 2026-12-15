import { test } from "node:test";
import assert from "node:assert/strict";

import { normalizeRecord } from "../../extension/shared/canonical.js";
import { normalizeSpendEntry } from "../../extension/shared/spend.js";
import {
  SETTINGS_FORMAT,
  buildSettingsPayload,
  parseSettingsPayload,
  recordsToCSV,
  recordsToCSVParts,
  BACKUP_PART_BYTES,
  csvToRecords,
  csvToSpendEntries,
  groupBySource,
  splitBackupEntries,
} from "../../extension/shared/backup.js";

const SAMPLE = {
  id: "openrouter:abc",
  source: "openrouter",
  time: "2026-07-08T00:00:00.000Z",
  model: "gpt-4o",
  provider: "openai",
  workspaceID: "ws1",
  keyID: "k1",
  sessionID: "s1",
  input: 100,
  output: 50,
  reasoning: 20,
  cacheRead: 30,
  cacheWrite5m: 5,
  cacheWrite1h: 0,
  requests: 7,
  vendorCost: 1.25,
  costScale: 1,
  cacheBasis: "vendor",
  raw: { model: "gpt-4o", nested: { a: 1 }, list: [1, 2, 3] },
};

test("buildSettingsPayload keeps only user-authored keys", () => {
  const payload = buildSettingsPayload(
    {
      vendorSettings: { opencode: true },
      unifiedPricing: { groups: [] },
      unmappedFirstSeen: { "opencode:m": 1 },
      pricing: { junk: 1 },
      registry: { vendors: [] },
    },
    { now: () => new Date("2026-07-08T00:00:00.000Z") }
  );
  assert.equal(payload.format, SETTINGS_FORMAT);
  assert.equal(payload.version, 1);
  assert.equal(payload.exportedAt, "2026-07-08T00:00:00.000Z");
  assert.deepEqual(Object.keys(payload.settings).sort(), ["unifiedPricing", "unmappedFirstSeen", "vendorSettings"]);
});

test("parseSettingsPayload returns the settings patch and rejects other formats", () => {
  const patch = parseSettingsPayload({
    format: SETTINGS_FORMAT,
    settings: { defaultCrawl: "deepseek-official", ignored: 1 },
  });
  assert.deepEqual(patch, { defaultCrawl: "deepseek-official" });
  assert.throws(() => parseSettingsPayload({ format: "opencode-usage-full" }), /settings file/);
});

test("records CSV round-trips a record losslessly (numbers, flags, nested raw)", () => {
  const norm = normalizeRecord(SAMPLE, { source: "openrouter" });
  const back = csvToRecords(recordsToCSV([norm]));
  assert.equal(back.length, 1);
  assert.deepEqual(back[0], norm);
});

test("records CSV keeps the opencode reasoning flag and drops empty fields", () => {
  const norm = normalizeRecord(
    { id: "opencode:x", source: "opencode", time: "2026-07-08T01:00:00.000Z", model: "m", input: 10, output: 4, reasoning: 2, outputExcludesReasoning: true },
    { source: "opencode" }
  );
  const back = csvToRecords(recordsToCSV([norm]))[0];
  assert.equal(back.outputExcludesReasoning, true);
  assert.equal(back.provider, undefined);
});

test("csvToRecords skips rows without a model or without tokens", () => {
  const csv = [
    "id,source,model,time,input,output",
    '"opencode:a","opencode","","2026-07-08T00:00:00.000Z",1,1',
    '"opencode:b","opencode","m","2026-07-08T00:00:00.000Z",0,0',
  ].join("\n");
  assert.equal(csvToRecords(csv).length, 0);
});

test("a full export -> import -> export round-trip is stable and idempotent", () => {
  const recs = [
    normalizeRecord(SAMPLE, { source: "openrouter" }),
    normalizeRecord(
      { id: "opencode:crawl1", source: "opencode", time: "2026-07-08T00:00:00.000Z", model: "m", input: 10, output: 4, reasoning: 2, outputExcludesReasoning: true, workspaceID: "wrk_1" },
      { source: "opencode" }
    ),
    normalizeRecord(
      { id: "opencode:msg_1", source: "opencode", time: "2026-07-08T01:00:00.000Z", model: "m2", input: 5, output: 1, workspaceID: "Local" },
      { source: "opencode" }
    ),
  ];
  const csv = recordsToCSV(recs);
  const imported = csvToRecords(csv);
  assert.equal(imported.length, recs.length);
  // Re-exporting what we imported must reproduce the same file (no drift, no
  // duplication) - the property a backup/restore cycle relies on.
  assert.equal(recordsToCSV(imported), csv);
});

test("groupBySource separates opencode from vendors", () => {
  const a = normalizeRecord(SAMPLE, { source: "openrouter" });
  const b = normalizeRecord({ ...SAMPLE, id: "opencode:z", source: "opencode" }, { source: "opencode" });
  const groups = groupBySource([a, b]);
  assert.deepEqual([...groups.keys()].sort(), ["opencode", "openrouter"]);
  assert.equal(groups.get("opencode").length, 1);
  assert.equal(groups.get("openrouter").length, 1);
});

test("records CSV carries the spend ledger and restores it separately", () => {
  const rec = normalizeRecord(SAMPLE, { source: "openrouter" });
  const spend = normalizeSpendEntry(
    { platform: "opencode", platformLabel: "opencode", date: "2026-07-08", amountUSD: 12.5, note: "top-up, July" },
    { now: () => new Date("2026-07-08T00:00:00.000Z") }
  );
  const csv = recordsToCSV([rec], [spend]);
  assert.equal(csvToRecords(csv).length, 1, "spend rows must not become usage records");
  assert.deepEqual(csvToSpendEntries(csv), [spend]);
  assert.equal(recordsToCSV(csvToRecords(csv), csvToSpendEntries(csv)), csv);
});

test("a records-only CSV restores no spend; invalid spend rows are skipped", () => {
  const csv = recordsToCSV([normalizeRecord(SAMPLE, { source: "openrouter" })]);
  assert.deepEqual(csvToSpendEntries(csv), []);

  const spendCsv = recordsToCSV([], [normalizeSpendEntry({ platform: "opencode", date: "2026-07-08", amountUSD: 1 })]);
  assert.equal(csvToSpendEntries(spendCsv).length, 1);
  const bad = spendCsv.replace('"2026-07-08"', '"bogus"');
  assert.equal(csvToSpendEntries(bad).length, 0);
});

test("MEC-B06: spend rows without createdAt restore with a stable id (no double-count on re-restore)", () => {
  const csv = recordsToCSV([], [{ platform: "opencode", date: "2026-07-08", amountUSD: 5, note: "top-up" }]);
  const first = csvToSpendEntries(csv);
  const second = csvToSpendEntries(csv);
  assert.equal(first.length, 1);
  assert.equal(first[0].id, second[0].id, "id must not depend on restore time");
  assert.equal(first[0].createdAt, "2026-07-08T00:00:00.000Z");
  const byId = new Map();
  for (const e of [...first, ...second]) byId.set(e.id, e);
  assert.equal([...byId.values()].reduce((s, e) => s + e.amountUSD, 0), 5);
});

test("recordsToCSVParts keeps every part under budget with a header each", () => {
  const recs = [];
  for (let i = 0; i < 200; i++) {
    recs.push(normalizeRecord({ ...SAMPLE, id: `openrouter:${i}`, raw: { k: "x".repeat(50) } }, { source: "openrouter" }));
  }
  const spend = [normalizeSpendEntry({ platform: "opencode", date: "2026-07-08", amountUSD: 1 })];
  const parts = recordsToCSVParts(recs, spend, 4096);
  assert.ok(parts.length > 1, "200 records must not fit one 4KiB part");
  const enc = new TextEncoder();
  for (const p of parts) assert.ok(enc.encode(p).length <= 4096, "no part may cross the budget");
  const rejoined = parts.map((p) => csvToRecords(p)).flat();
  assert.equal(rejoined.length, 200, "no record may be lost between parts");
  assert.deepEqual(
    rejoined.map((r) => r.id).sort(),
    recs.map((r) => r.id).sort()
  );
  const lastSpend = csvToSpendEntries(parts[parts.length - 1]);
  assert.equal(lastSpend.length, 1, "spend rides on the last part");
});

test("recordsToCSVParts budgets UTF-8 bytes, not string units", () => {
  const recs = [];
  for (let i = 0; i < 60; i++) {
    recs.push(
      normalizeRecord({ ...SAMPLE, id: `openrouter:中${i}`, raw: { note: "測試".repeat(20) } }, { source: "openrouter" })
    );
  }
  const enc = new TextEncoder();
  const parts = recordsToCSVParts(recs, [], 4096);
  assert.ok(parts.length > 1, "CJK bytes must force more parts than a unit count would");
  for (const p of parts) assert.ok(enc.encode(p).length <= 4096, "no part may cross the byte budget");
  assert.equal(parts.map((p) => csvToRecords(p)).flat().length, 60);
});

test("splitBackupEntries prefers our entries and skips OS metadata", () => {
  const { settingsName, csvNames } = splitBackupEntries({
    "backup/__MACOSX/._opencode-usage_records_2026-09-16_08-05.csv": "junk",
    "backup/opencode-usage_records_2026-09-16_08-05-part-002.csv": "b",
    "backup/opencode-usage_records_2026-09-16_08-05-part-001.csv": "a",
    "backup/opencode-usage_settings_2026-09-16_08-05.json": "{}",
    "backup/other.csv": "c",
  });
  assert.equal(settingsName, "backup/opencode-usage_settings_2026-09-16_08-05.json");
  assert.deepEqual(csvNames, [
    "backup/opencode-usage_records_2026-09-16_08-05-part-001.csv",
    "backup/opencode-usage_records_2026-09-16_08-05-part-002.csv",
    "backup/other.csv",
  ]);
});
