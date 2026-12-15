import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SCHEMA_VERSION,
  canonicalDate,
  dayToISO,
  exclusiveOutput,
  stableHash,
  makeId,
  normalizeRecord,
  validateRecord,
} from "../../extension/shared/canonical.js";

test("canonicalDate derives UTC date from time (P8)", () => {
  assert.equal(canonicalDate("2026-09-12T23:30:00Z"), "2026-09-12");
  // DeepSeek export: PT/GMT+8 midnight shifts to the previous UTC day.
  assert.equal(canonicalDate("2026-06-16T00:00:00+08:00"), "2026-06-15");
  assert.equal(canonicalDate("not-a-date"), null);
});

test("dayToISO anchors a day at UTC midnight (D22)", () => {
  assert.equal(dayToISO("2026-06-16"), "2026-06-16T00:00:00.000Z");
  assert.equal(dayToISO("2026-06-16T00:00:00+08:00"), "2026-06-16T00:00:00.000Z");
  assert.equal(dayToISO(""), null);
  assert.equal(dayToISO(null), null);
});

test("exclusiveOutput subtracts reasoning from an inclusive completion count", () => {
  // opencode console outputTokens / OpenRouter tokens_completion include reasoning.
  assert.equal(exclusiveOutput(1000, 300), 700);
  assert.equal(exclusiveOutput(1000, 0), 1000);
  assert.equal(exclusiveOutput("1000", "300"), 700);
  assert.equal(exclusiveOutput(100, 150), 0); // never negative
  assert.equal(exclusiveOutput(undefined, 5), 0);
  assert.equal(exclusiveOutput(50, undefined), 50);
});

test("stableHash is deterministic, 8 hex chars", () => {
  const a = stableHash("abc");
  assert.equal(a, stableHash("abc"));
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.notEqual(a, stableHash("abd"));
});

test("makeId namespaces with source; hashes when no origin id", () => {
  assert.equal(makeId("opencode", "msg_1"), "opencode:msg_1");
  assert.match(makeId("mimo", null, "x"), /^mimo:[0-9a-f]{8}$/);
  assert.equal(makeId("opencode", null, "x"), makeId("opencode", null, "x"));
});

test("normalizeRecord coerces string tokens and derives date/id/version", () => {
  const rec = normalizeRecord({
    source: "commandcode",
    time: "2026-09-12T12:39:52.092Z",
    model: "deepseek/deepseek-v4.1-flash",
    input: "1462",
    output: "262",
  });
  assert.equal(rec.input, 1462);
  assert.equal(rec.output, 262);
  assert.equal(rec.reasoning, 0);
  assert.equal(rec.cacheRead, 0);
  assert.equal(rec.date, "2026-09-12");
  assert.equal(rec.time, "2026-09-12T12:39:52.092Z");
  assert.equal(rec.v, SCHEMA_VERSION);
  assert.match(rec.id, /^commandcode:[0-9a-f]{8}$/);
});

test("normalizeRecord fills a missing source with opencode (D4)", () => {
  const rec = normalizeRecord({ time: "2026-09-12T00:00:00Z", model: "m", input: 1 });
  assert.equal(rec.source, "opencode");
  assert.match(rec.id, /^opencode:/);
});

test("normalizeRecord drops non-numeric optional requests", () => {
  const rec = normalizeRecord({ source: "mimo", time: "2026-09-12T00:00:00Z", model: "m", input: 1, requests: "abc" });
  assert.equal(rec.requests, undefined);
});

test("MEC-B01: validateRecord rejects negative/Infinity token fields per-field", () => {
  const ok = normalizeRecord({ source: "opencode", time: "2026-09-12T00:00:00Z", model: "m", input: 5 });
  // Total is still > 0, but the negative field itself must be rejected.
  assert.equal(validateRecord({ ...ok, input: -5, output: 10 }).reason, "bad-token:input");
  assert.equal(validateRecord({ ...ok, input: Infinity }).reason, "bad-token:input");
  // Through the normalize pipeline too: Infinity is preserved for validation,
  // finite fractions are integerised.
  const inf = normalizeRecord({ source: "opencode", time: "2026-09-12T00:00:00Z", model: "m", input: Infinity, output: 10 });
  assert.equal(validateRecord(inf).reason, "bad-token:input");
  const frac = normalizeRecord({ source: "opencode", time: "2026-09-12T00:00:00Z", model: "m", input: "10.6" });
  assert.equal(frac.input, 11);
});

test("MEC-B02: fallback id covers reasoning/session identity fields", () => {
  const base = { source: "opencode", time: "2026-09-12T12:00:00Z", model: "m", input: 100, output: 10 };
  const a = normalizeRecord({ ...base, reasoning: 1, sessionID: "s1" });
  const b = normalizeRecord({ ...base, reasoning: 2, sessionID: "s1" });
  const c = normalizeRecord({ ...base, reasoning: 1, sessionID: "s2" });
  assert.notEqual(a.id, b.id, "different reasoning must not collide");
  assert.notEqual(a.id, c.id, "different session must not collide");
  assert.equal(a.id, normalizeRecord({ ...base, reasoning: 1, sessionID: "s1" }).id, "same content stays stable");
});

test("validateRecord requires fields and at least one token > 0 (D4)", () => {
  const ok = normalizeRecord({ source: "opencode", time: "2026-09-12T00:00:00Z", model: "m", input: 5 });
  assert.equal(validateRecord(ok).ok, true);
  assert.equal(validateRecord({ ...ok, id: "" }).reason, "missing:id");
  assert.equal(validateRecord({ ...ok, time: "nope" }).reason, "bad-time");
  assert.equal(validateRecord({ ...ok, input: 0, output: 0, cacheRead: 0 }).reason, "no-tokens");
});
