#!/usr/bin/env node
// tools/price-watch-backfill.mjs — one-time backfill of vendor price history
// from the Internet Archive (Wayback Machine). Parses archived official price
// pages into the same snapshot format as price-watch, so the version chain has
// pre-existing history. Run once; daily price-watch keeps it current.
//
// Usage: node tools/price-watch-backfill.mjs [--source deepseek-official] [--limit N]

import { VENDORS, loadParser, loadSnapshots, modelsKey, writeSnapshot, isoFromWayback, rebuildPreset } from "./price-watch-lib.mjs";

const ARCHIVED = {
  "deepseek-official": [
    "api-docs.deepseek.com/quick_start/pricing",
    "platform.deepseek.com/api-docs/pricing",
  ],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FETCH_TIMEOUT_MS = 30000;

async function fetchWithTimeout(url, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function withRetry(label, fn, attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === attempts) throw e;
      console.error(`${label} attempt ${i} failed (${e.message}); retrying…`);
      await sleep(1500 * i);
    }
  }
  return null;
}

async function cdxTimestamps(url) {
  const api = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(url)}&output=json&fl=timestamp,digest&filter=statuscode:200&collapse=digest`;
  return withRetry(`CDX ${url}`, async () => {
    const res = await fetchWithTimeout(api, { headers: { "user-agent": "Mozilla/5.0" } });
    if (!res.ok) throw new Error(`CDX ${res.status}`);
    const rows = JSON.parse(await res.text());
    return rows.slice(1).map((r) => r[0]).filter((ts) => /^\d{14}$/.test(String(ts)));
  });
}

async function fetchArchived(url, ts) {
  if (!/^\d{14}$/.test(String(ts))) return null;
  try {
    return await withRetry(`wayback ${ts}`, async () => {
      const res = await fetchWithTimeout(`https://web.archive.org/web/${ts}id_/https://${url}`, {
        headers: { "user-agent": "Mozilla/5.0" },
      });
      if (!res.ok) throw new Error(`wayback ${res.status}`);
      return res.text();
    }, 3);
  } catch (e) {
    return null;
  }
}

const srcIdx = process.argv.indexOf("--source");
const limIdx = process.argv.indexOf("--limit");
// MEC-R28: a flag without a value is a usage error (exit 2), never a silent
// default or NaN limit.
const flagMissing = (idx) => idx !== -1 && (!process.argv[idx + 1] || process.argv[idx + 1].startsWith("--"));
if (flagMissing(srcIdx) || flagMissing(limIdx) || (limIdx !== -1 && (!Number.isFinite(Number(process.argv[limIdx + 1])) || Number(process.argv[limIdx + 1]) < 0))) {
  console.error("usage: node tools/price-watch-backfill.mjs [--source <source>] [--limit <n>]");
  process.exit(2);
}
const source = srcIdx !== -1 ? process.argv[srcIdx + 1] : "deepseek-official";
const limit = limIdx !== -1 ? Number(process.argv[limIdx + 1]) : Infinity;

const cfg = VENDORS[source];
if (!cfg) {
  console.error(`Unknown source: ${source}`);
  process.exit(1);
}
const parser = await loadParser(cfg);

const candidates = [];
let cdxFailures = 0;
for (const url of ARCHIVED[source] || []) {
  try {
    for (const ts of await cdxTimestamps(url)) candidates.push({ url, ts });
  } catch (e) {
    cdxFailures++;
    console.error(`CDX failed for ${url}: ${e.message}`);
  }
}
candidates.sort((a, b) => a.ts.localeCompare(b.ts));
console.log(`Wayback change points: ${candidates.length}`);

const seen = new Set(loadSnapshots(cfg).map(modelsKey));
let lastKey = null;
let written = 0;
let checked = 0;
let fetchFailures = 0;
let parseFailures = 0;

for (const c of candidates) {
  if (checked >= limit) break;
  checked++;
  const html = await fetchArchived(c.url, c.ts);
  if (!html) {
    fetchFailures++;
    continue;
  }
  let snap;
  try {
    snap = parser.snapshotFromPage(html, isoFromWayback(c.ts), { source });
  } catch (e) {
    parseFailures++;
    continue; // page shape not parseable (older layout) - skip
  }
  const key = modelsKey(snap);
  if (key === lastKey || seen.has(key)) {
    lastKey = key;
    continue;
  }
  lastKey = key;
  seen.add(key);
  writeSnapshot(cfg, snap);
  written++;
  await sleep(250);
}

const out = await rebuildPreset(source, cfg);
console.log(`${source}: backfill checked=${checked} written=${written} snapshots=${out.snapshots} targets=${out.targets} modelMap=${out.modelMap}`);
// MEC-F11: failures must not exit 0 as a false success. CDX/fetch failures
// always count; per-page parse skips count only when nothing was written at
// all (older-layout skips alongside real writes are expected history).
const failures = cdxFailures + fetchFailures + (written === 0 ? parseFailures : 0);
if (failures > 0) {
  console.error(
    `price-watch-backfill: ${failures} failure(s) (cdx=${cdxFailures} fetch=${fetchFailures} parse=${written === 0 ? parseFailures : 0})`
  );
  process.exitCode = 1;
}
