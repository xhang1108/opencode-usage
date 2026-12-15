#!/usr/bin/env node
// tools/price-watch.mjs — fetch vendor prices, snapshot on change, rebuild presets.
// Long-term history lives in committed price-snapshots/ (git); run daily via
// .github/workflows/price-watch.yml.
//
// Safety:
//  * A parse whose model count drops below the committed snapshot is a suspected
//    partial scrape: it refetches once, then refuses to write until a human
//    re-runs with --allow-shrink (see assertNotSuspiciousShrink).
//  * --allow-shrink records the dropped ids in snapshot-shrink-allowlist.json, so
//    a real retirement stays auditable and npm test accepts the new snapshot.
//  * Every source is attempted; a failing source leaves the run RED but never
//    blocks a healthy source's snapshot/preset from being written.
//
// rates.source.json is a GENERATED mirror of the snapshots for these
// parser-backed vendors (rebuildPreset writes it); the hand-authored
// tools/extract-preset.mjs flow is for hand-maintained vendors only.
//
// Usage: node tools/price-watch.mjs [--source deepseek-official] [--allow-shrink]

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  VENDORS,
  loadParser,
  modelsKey,
  loadSnapshots,
  writeSnapshot,
  rebuildPreset,
  assertNotSuspiciousShrink,
  recordShrinkApproval,
  droppedIds,
  mergeSnapshots,
} from "./price-watch-lib.mjs";

// Sources fetch one URL by default; `pages` (LongCat's per-model pricing docs)
// fetches each page and merges them into a single snapshot.
const FETCH_TIMEOUT_MS = 30000;
const MAX_PAGE_CHARS = 8 * 1024 * 1024;

async function fetchPage(url, source) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`${source}: fetch failed ${res.status} (${url})`);
    const text = await res.text();
    if (text.length > MAX_PAGE_CHARS) throw new Error(`${source}: page too large (${text.length} chars)`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export async function watchOne(source, cfg, { allowShrink = false } = {}) {
  if (!cfg) throw new Error(`Unknown source: ${source}`);
  const parser = await loadParser(cfg);

  const capture = async () => {
    const capturedAt = new Date().toISOString();
    const parts = [];
    for (const url of cfg.pages && cfg.pages.length ? cfg.pages : [cfg.url]) {
      parts.push(parser.snapshotFromPage(await fetchPage(url, source), capturedAt, { source }));
    }
    return mergeSnapshots(source, capturedAt, parts);
  };

  const latest = loadSnapshots(cfg).slice(-1)[0];
  let snapshot = await capture();
  // A transient partial page looks exactly like a retirement, so refetch once
  // before asking a human to confirm. Qwen's pricing page has dropped its flash
  // rows for a single request and restored them on the next one.
  if (latest && !allowShrink) {
    try {
      assertNotSuspiciousShrink(latest, snapshot, { source });
    } catch (e) {
      if (e.code !== "SUSPICIOUS_SHRINK") throw e;
      console.warn(`${source}: model count shrank; refetching once before failing`);
      snapshot = await capture();
      assertNotSuspiciousShrink(latest, snapshot, { source });
    }
  }

  let wrote = false;
  if (!latest) {
    writeSnapshot(cfg, snapshot);
    wrote = true;
  } else if (modelsKey(latest) !== modelsKey(snapshot)) {
    const file = writeSnapshot(cfg, snapshot);
    if (allowShrink) recordShrinkApproval(source, file, droppedIds(latest, snapshot));
    wrote = true;
  }
  const out = await rebuildPreset(source, cfg);
  return { ...out, wrote };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const i = process.argv.indexOf("--source");
  if (i !== -1 && (!process.argv[i + 1] || process.argv[i + 1].startsWith("--"))) {
    console.error("usage: node tools/price-watch.mjs [--source <source>] [--allow-shrink]");
    process.exit(2);
  }
  const sources = i !== -1 ? [process.argv[i + 1]] : Object.keys(VENDORS);
  const allowShrink = process.argv.includes("--allow-shrink");
  const errors = [];
  for (const source of sources) {
    const cfg = VENDORS[source];
    if (!cfg) {
      console.error(`Unknown source: ${source}`);
      process.exit(1);
    }
    try {
      const out = await watchOne(source, cfg, { allowShrink });
      console.log(`${out.source}: ${out.wrote ? "wrote new snapshot" : "no change"} | snapshots=${out.snapshots} targets=${out.targets} modelMap=${out.modelMap}`);
    } catch (e) {
      const message = String((e && e.message) || e);
      errors.push({ source, message });
      console.error(`${source}: FAILED — ${message}`);
    }
  }
  if (errors.length) {
    console.error(`price-watch: ${errors.length} source(s) failed — see above`);
    process.exitCode = 1;
  }
}
