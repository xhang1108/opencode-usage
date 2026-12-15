// extension/shared/merge.js
// N-way merge + same-source dedupe (D2/B5). Zero chrome dependencies (P9).

import { normalizeRecord, validateRecord } from "./canonical.js";

export const DEDUP_BUCKET_MS = 2 * 60 * 1000;

// Records from the same vendor share no origin id across tracks (crawl vs
// file/DB), so duplicates are recognized by content + time bucket. Time skew
// between server and client clocks is absorbed by checking +/- one bucket.
export function fingerprintOf(rec) {
  if (!rec || typeof rec !== "object") return null;
  const t = new Date(rec.time).getTime();
  if (isNaN(t)) return null;
  const cacheWrite = (rec.cacheWrite5m || 0) + (rec.cacheWrite1h || 0);
  return [rec.model || "", rec.input || 0, rec.output || 0, rec.reasoning || 0, rec.cacheRead || 0, cacheWrite].join("|");
}

// Fingerprint that tolerates the legacy inclusive-output encoding: a record that
// carries reasoning but was not flagged `outputExcludesReasoning` (old opencode
// crawl rows, pre-D23) is normalised to exclusive output first. This lets a
// restored backup row match the SAME request's API row instead of looking unique
// and importing as a duplicate.
export function reconcileFingerprint(rec) {
  if (!rec || typeof rec !== "object") return null;
  const reasoning = Number(rec.reasoning) || 0;
  if (!rec.outputExcludesReasoning && reasoning > 0) {
    return fingerprintOf({ ...rec, output: Math.max(0, (Number(rec.output) || 0) - reasoning) });
  }
  return fingerprintOf(rec);
}

// Every fingerprint a record could match under, covering BOTH output encodings:
// the record as stored, and (when reasoning is present) the exclusive-output
// interpretation. Stored and incoming records are indexed/looked up under every
// candidate, so cross-source de-duplication never depends on knowing which
// encoding a particular file used — and never on a date cutoff.
export function recordFingerprints(rec) {
  const out = [];
  const raw = fingerprintOf(rec);
  if (raw) out.push(raw);
  const norm = reconcileFingerprint(rec);
  if (norm && norm !== raw) out.push(norm);
  return out;
}

export function buildFingerprintBuckets(recs) {
  const buckets = new Set();
  for (const rec of recs || []) {
    // MEC-B05: index under EVERY fingerprint candidate (raw + reconciled
    // encoding), or a legacy inclusive-output backup row never matches its
    // crawl row and the same usage is counted twice.
    const fps = recordFingerprints(rec);
    if (fps.length === 0) continue;
    const b = Math.floor(new Date(rec.time).getTime() / DEDUP_BUCKET_MS);
    for (const fp of fps) {
      buckets.add(`${fp}@${b - 1}`);
      buckets.add(`${fp}@${b}`);
      buckets.add(`${fp}@${b + 1}`);
    }
  }
  return buckets;
}

// N-way merge of id-keyed maps; later maps override by id. Idempotent (D2).
// Newest `time` across one or more id-keyed maps, or null. The opencode sync
// uses this as its early-stop marker: it must span BOTH the API store and the
// local import store, because a restored backup lands in the local store and
// would otherwise look like "no data stored" to the crawler (full re-scan).
export function newestTime(...maps) {
  let max = null;
  for (const map of maps) {
    for (const rec of Object.values(map || {})) {
      const t = rec && rec.time;
      if (typeof t === "string" && t && (max == null || t > max)) max = t;
    }
  }
  return max;
}

// MEC-B03: every record is normalized + validated; invalid rows are rejected
// and counted instead of entering totals. `sources` gives a per-map default
// source (parallel to `maps`) for records that carry none, so a vendor map's
// rows are never silently attributed to opencode by the normalize default.
// A record's own `source` always wins over the caller context.
export function mergeRecords(maps, { source = null, sources = null } = {}) {
  const list = Array.isArray(maps) ? maps : [maps];
  const merged = {};
  let added = 0;
  let rejected = 0;
  list.forEach((map, mi) => {
    const ctxSource = (sources && sources[mi]) || source || undefined;
    for (const [id, rec] of Object.entries(map || {})) {
      if (!rec || typeof rec !== "object" || !rec.model) {
        rejected++;
        continue;
      }
      const normalized = normalizeRecord(rec, { source: ctxSource });
      if (!normalized || !validateRecord(normalized).ok) {
        rejected++;
        continue;
      }
      if (!Object.hasOwn(merged, id)) added++;
      if (id === "__proto__") {
        Object.defineProperty(merged, id, { value: normalized, enumerable: true, configurable: true, writable: true });
      } else {
        merged[id] = normalized;
      }
    }
  });
  return { merged, added, rejected };
}

// Hide `primary` records (e.g. crawl) that duplicate `secondary` (e.g. file/DB).
// Only within the same source (D2); cross-vendor duplicates are never hidden.
// Day-anchored records (D22, `<day>T00:00:00Z`) are import snapshots; an instant
// crawl record from the SAME source with an identical fingerprint is the same
// usage, so the import copy is hidden (B5). Exact token match is required, and
// the fingerprint is scoped by source, so cross-vendor records never collapse.
export function isDayAnchoredRecord(rec) {
  return !!rec && typeof rec.time === "string" && /T00:00:00(?:\.000)?Z$/.test(rec.time);
}

// Provenance classification for opencode records: a record belongs to the
// local-DB import track (not the crawl track) when its id is a message id or
// its workspace is the synthetic "Local" one. Vendor records are never hidden
// by the opencode dedupe, so they count as "local" here. Shared by background
// (dedupe) and the dashboard (routing a backup restore) so the two never drift.
export function isLocalLooking(id, rec) {
  if (rec && rec.source && rec.source !== "opencode") return true;
  const sid = String(id || "");
  return (
    sid.startsWith("msg_") ||
    rec?.workspaceID === "Local" ||
    (typeof rec?.workspaceID === "string" && rec.workspaceID.startsWith("local:"))
  );
}

export function hideDayAnchoredImportCopies(records) {
  const out = {};
  const crawlFps = new Set();
  const dayOf = (rec) => {
    const t = new Date(rec && rec.time).getTime();
    return isNaN(t) ? "" : new Date(t).toISOString().slice(0, 10);
  };
  for (const rec of Object.values(records || {})) {
    if (!rec || isDayAnchoredRecord(rec)) continue;
    // MEC-B04: scope by calendar day (UTC date of the crawl instant). Same
    // token counts on a DIFFERENT day are a different dose/usage, not a copy.
    const day = dayOf(rec);
    for (const fp of recordFingerprints(rec)) {
      crawlFps.add(`${rec.source || "opencode"}|${day}|${fp}`);
    }
  }
  let dropped = 0;
  for (const [id, rec] of Object.entries(records || {})) {
    const day = rec ? dayOf(rec) : "";
    const hit =
      rec &&
      isDayAnchoredRecord(rec) &&
      recordFingerprints(rec).some((fp) => crawlFps.has(`${rec.source || "opencode"}|${day}|${fp}`));
    if (hit) {
      dropped++;
      continue;
    }
    if (id === "__proto__") {
      Object.defineProperty(out, id, { value: rec, enumerable: true, configurable: true, writable: true });
    } else {
      out[id] = rec;
    }
  }
  return { map: out, dropped };
}
