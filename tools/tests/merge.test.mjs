import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEDUP_BUCKET_MS,
  fingerprintOf,
  reconcileFingerprint,
  recordFingerprints,
  buildFingerprintBuckets,
  mergeRecords,
  hideDayAnchoredImportCopies,
  isDayAnchoredRecord,
  isLocalLooking,
  newestTime,
} from "../../extension/shared/merge.js";

function rec(over) {
  return {
    source: "opencode",
    time: "2026-09-12T12:00:00Z",
    model: "deepseek-v4.1-flash",
    input: 1000,
    output: 200,
    ...over,
  };
}

test("newestTime spans every map passed (restored rows count as known)", () => {
  const api = { a: rec({ id: "a", time: "2026-09-10T00:00:00Z" }) };
  const local = { b: rec({ id: "b", time: "2026-09-12T00:00:00Z" }) };
  assert.equal(newestTime(api, local), "2026-09-12T00:00:00Z");
  assert.equal(newestTime(api), "2026-09-10T00:00:00Z");
  // Empty/absent maps and records without a usable time are skipped, never null-poisoned.
  assert.equal(newestTime({}, null, undefined, { c: rec({ id: "c", time: "" }) }), null);
  assert.equal(newestTime(), null);
});

test("fingerprintOf is stable and null without a time", () => {
  const a = fingerprintOf(rec({ id: "a" }));
  assert.equal(a, fingerprintOf(rec({ id: "b" })));
  assert.equal(fingerprintOf({ model: "m" }), null);
});

test("reconcileFingerprint normalises legacy inclusive output so old rows match API rows", () => {
  const api = rec({ id: "opencode:1", output: 170, reasoning: 30, outputExcludesReasoning: true });
  const legacy = rec({ id: "hash", output: 200, reasoning: 30 }); // inclusive, no flag
  assert.notEqual(fingerprintOf(legacy), fingerprintOf(api)); // raw encoding mismatch
  assert.equal(reconcileFingerprint(legacy), reconcileFingerprint(api)); // normalised match
  // A flagged record is fingerprinted as-is.
  const flagged = { ...legacy, outputExcludesReasoning: true };
  assert.equal(reconcileFingerprint(flagged), fingerprintOf(flagged));
  // No reasoning -> no normalisation needed.
  assert.equal(reconcileFingerprint(rec({ output: 200 })), fingerprintOf(rec({ output: 200 })));
});

test("recordFingerprints covers both output encodings without an assumption", () => {
  const inclusive = rec({ output: 200, reasoning: 30 }); // legacy, no flag
  const exclusive = rec({ output: 170, reasoning: 30, outputExcludesReasoning: true });
  assert.ok(recordFingerprints(inclusive).includes(fingerprintOf(exclusive)));
  const a = recordFingerprints(inclusive);
  const b = recordFingerprints(exclusive);
  assert.ok(a.some((fp) => b.includes(fp)), "the two encodings share a candidate");
  // No reasoning -> a single candidate.
  assert.equal(recordFingerprints(rec({ output: 200 })).length, 1);
});

test("mergeRecords is N-way by id and idempotent", () => {
  const base = { a: rec({ id: "a" }) };
  const extra = { b: rec({ id: "b" }) };
  const once = mergeRecords([base, extra]);
  assert.equal(Object.keys(once.merged).length, 2);
  const twice = mergeRecords([once.merged, base, extra]);
  assert.equal(Object.keys(twice.merged).length, 2);
  const override = mergeRecords([{ a: rec({ id: "a" }) }, { a: rec({ id: "a", input: 9999 }) }]);
  assert.equal(Object.keys(override.merged).length, 1);
  assert.equal(override.merged.a.input, 9999);
});

test("MEC-B03: mergeRecords validates, counts rejects, and takes source from caller context", () => {
  const noSource = rec({ id: "x" });
  delete noSource.source;
  const res = mergeRecords(
    [
      { good: rec({ id: "good" }) },
      {
        badTime: rec({ id: "badTime", time: "nope" }),
        neg: rec({ id: "neg", input: -5, output: 10 }),
        noTokens: rec({ id: "noTokens", input: 0, output: 0 }),
        noModel: { id: "noModel", source: "mimo", time: "2026-09-12T00:00:00Z", input: 1 },
        ctx: noSource,
        own: rec({ id: "own", source: "mimo" }),
      },
    ],
    { sources: ["opencode", "mimo"] }
  );
  assert.deepEqual(Object.keys(res.merged).sort(), ["ctx", "good", "own"]);
  assert.equal(res.rejected, 4);
  assert.equal(res.merged.ctx.source, "mimo", "caller context fills a missing source, never the opencode default");
  assert.equal(res.merged.own.source, "mimo", "a record's own source wins over context");
});

test("MEC-B05: buildFingerprintBuckets indexes the reconciled encoding too", () => {
  const legacy = rec({ output: 200, reasoning: 30 }); // inclusive, no flag
  const exclusiveFp = fingerprintOf(rec({ output: 170, reasoning: 30, outputExcludesReasoning: true }));
  const b = Math.floor(new Date(legacy.time).getTime() / DEDUP_BUCKET_MS);
  const buckets = buildFingerprintBuckets([legacy]);
  assert.ok(buckets.has(`${exclusiveFp}@${b}`), "legacy row must bucket-match its exclusive crawl row");
});

test("buildFingerprintBuckets ignores records without a parseable time", () => {
  const buckets = buildFingerprintBuckets([{ model: "m", input: 1 }]);
  assert.equal(buckets.size, 0);
});

test("isDayAnchoredRecord detects D22 day-anchored times only", () => {
  assert.equal(isDayAnchoredRecord({ time: "2026-09-12T00:00:00.000Z" }), true);
  assert.equal(isDayAnchoredRecord({ time: "2026-09-12T03:00:00Z" }), false);
});

test("hideDayAnchoredImportCopies hides a day-anchored import copy of a crawl record (B5)", () => {
  const records = {
    "deepseek-official:crawl1": rec({ source: "deepseek-official", time: "2026-09-12T03:00:00Z", input: 500 }),
    "deepseek-official:import1": rec({ source: "deepseek-official", time: "2026-09-12T00:00:00.000Z", input: 500 }),
  };
  const { map, dropped } = hideDayAnchoredImportCopies(records);
  assert.equal(dropped, 1);
  assert.deepEqual(Object.keys(map), ["deepseek-official:crawl1"]);
});

test("MEC-B04: hideDayAnchoredImportCopies never hides across different days", () => {
  const records = {
    "deepseek-official:crawl-next-day": rec({ source: "deepseek-official", time: "2026-09-13T03:00:00Z", input: 500 }),
    "deepseek-official:import-prev-day": rec({ source: "deepseek-official", time: "2026-09-12T00:00:00.000Z", input: 500 }),
  };
  const { map, dropped } = hideDayAnchoredImportCopies(records);
  assert.equal(dropped, 0);
  assert.deepEqual(Object.keys(map).sort(), Object.keys(records).sort());
});

test("hideDayAnchoredImportCopies keeps records when tokens or source differ", () => {
  const otherSource = {
    "opencode:c": rec({ source: "opencode", time: "2026-09-12T03:00:00Z", input: 500 }),
    "mimo:i": rec({ source: "mimo", time: "2026-09-12T00:00:00.000Z", input: 500 }),
  };
  assert.equal(hideDayAnchoredImportCopies(otherSource).dropped, 0);
  const otherTokens = {
    "mimo:c": rec({ source: "mimo", time: "2026-09-12T03:00:00Z", input: 500 }),
    "mimo:i": rec({ source: "mimo", time: "2026-09-12T00:00:00.000Z", input: 501 }),
  };
  assert.equal(hideDayAnchoredImportCopies(otherTokens).dropped, 0);
});

test("hideDayAnchoredImportCopies keeps imports when no instant crawl record exists", () => {
  const onlyImport = { "mimo:i": rec({ source: "mimo", time: "2026-09-12T00:00:00.000Z" }) };
  const { map, dropped } = hideDayAnchoredImportCopies(onlyImport);
  assert.equal(dropped, 0);
  assert.deepEqual(Object.keys(map), ["mimo:i"]);
});

test("isLocalLooking separates the local-DB track from crawl and vendor records", () => {
  // Local-DB import (import-local.mjs): msg_ id, synthetic "Local" workspace.
  assert.equal(isLocalLooking("msg_abc", rec({ id: "msg_abc", workspaceID: "Local" })), true);
  assert.equal(isLocalLooking("opencode:msg_abc", rec({ id: "opencode:msg_abc", workspaceID: "Local" })), true);
  assert.equal(isLocalLooking("x", rec({ workspaceID: "local:proj" })), true);
  // opencode crawl: real workspace id, server-side id.
  assert.equal(isLocalLooking("opencode:abc", rec({ id: "opencode:abc", workspaceID: "wrk_123" })), false);
  // Any non-opencode vendor record counts as "local" (never hidden by opencode dedupe).
  assert.equal(isLocalLooking("deepseek-official:a", rec({ source: "deepseek-official" })), true);
});
