// extension/vendors/commandcode/mapper.js
// CommandCode usage rows -> canonical. Pure (P9).
//
// Production consumes only the /internal/usage/charts aggregated buckets
// (mapChartBuckets below), which return cache tokens + cost natively. The
// per-usage /internal/usage endpoint mapper was removed as dead code.

import { normalizeRecord } from "../../shared/canonical.js";

export const COMMANDCODE_SOURCE = "commandcode";

const num = (v) => {
  const n = Number(v);
  return isFinite(n) ? n : 0;
};

// NOTE: the per-usage /internal/usage mapper (mapUsage) was removed as dead
// code — production only consumes the charts endpoint below (mapChartBuckets).

// ---------------------------------------------------------------------------
// /internal/usage/charts rows (aggregated per time bucket x model x provider).
// This endpoint is NOT capped at 100 and returns cache tokens + cost natively,
// so it is the primary CommandCode source (granularity=day, from/to windows).
// Row: { model, provider, timeBucket, requests, totalCost, tokensIn, tokensOut,
//        cacheReadInputTokens, cacheCreationInputTokens, ... }
// ---------------------------------------------------------------------------

export function bucketToISO(value) {
  const s = String(value == null ? "" : value).trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return `${s}:00Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return `${s}Z`;
  return null;
}

export function mapChartBucket(bucket, { source = COMMANDCODE_SOURCE } = {}) {
  if (!bucket || !bucket.model || !bucket.timeBucket) return null;
  const time = bucketToISO(bucket.timeBucket);
  if (!time) return null;
  const cacheRead = num(bucket.cacheReadInputTokens);
  const cacheWrite = num(bucket.cacheCreationInputTokens);
  const tokensIn = num(bucket.tokensIn);
  const provider = bucket.provider || "";
  return normalizeRecord(
    {
      id: `${source}:${bucket.model}:${provider}:${String(bucket.timeBucket).replace(/ /g, "T")}`,
      source,
      time,
      model: bucket.model,
      provider: provider || undefined,
      input: Math.max(0, tokensIn - cacheRead),
      output: num(bucket.tokensOut),
      reasoning: 0,
      cacheRead,
      cacheWrite5m: cacheWrite,
      cacheWrite1h: 0,
      requests: num(bucket.requests),
      vendorCost: num(bucket.totalCost),
      cacheBasis: "vendor",
      raw: bucket,
    },
    { source }
  );
}

export function mapChartBuckets(buckets, opts) {
  const out = [];
  for (const b of buckets || []) {
    const rec = mapChartBucket(b, opts);
    if (rec) out.push(rec);
  }
  return out;
}
