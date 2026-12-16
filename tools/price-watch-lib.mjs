// tools/price-watch-lib.mjs — shared helpers for price-watch + backfill.
//
// rates.source.json provenance (parser-backed official vendors ONLY):
//   Every vendor wired in VENDORS below is parser-backed, and for those
//   rebuildPreset() GENERATES rates.source.json as a mirror of the committed
//   price-snapshots — the same state that produces rates.preset.json. It is
//   never hand-edited. Hand-maintained vendors (e.g. opencode) use the authored
//   flow instead: tools/extract-preset.mjs reads a human-curated rates.source.json
//   and emits rates.preset.json. rebuildPreset() therefore refuses to clobber a
//   rates.source.json whose shape it would not itself have produced; see
//   sourceMirrorDecision().
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

import { validatePreset } from "../extension/shared/preset.js";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const VENDORS = {
  "deepseek-official": {
    // The trailing slash is required: Docusaurus answers the slash-less path
    // with the docs home page (HTTP 200, no redirect), which has no price table.
    url: "https://api-docs.deepseek.com/quick_start/pricing/",
    dir: "extension/vendors/deepseek-official",
    parser: "extension/vendors/deepseek-official/pricing-page.js",
    // legacy / alias API model ids folded into the canonical target.
    aliasTo: {
      "deepseek-v4-flash": ["deepseek-flash", "deepseek-v4.1-flash", "deepseek-v4-flash-free", "deepseek-v4.1-flash-free", "deepseek-v4-flash-vision-exp", "deepseek-v4-flash-0731", "deepseek-v4.1-flash-expires-on-0910"],
      "deepseek-v4-pro": ["deepseek-v4-pro-free"],
      // Usage-page display label for the merged chat+reasoner model (V3.1+).
      "deepseek-chat": ["deepseek-chat & deepseek-reasoner"],
    },
  },
  "google-official": {
    // Gemini Developer API list prices. The page publishes the remaining text
    // Gemini 4 family in HTML tables under a bare "Standard" label; the parser
    // keeps Standard tier only and replays Google's own scheduled intro/list dates.
    url: "https://ai.google.dev/gemini-api/docs/pricing",
    dir: "extension/vendors/google-official",
    parser: "extension/vendors/google-official/pricing-page.js",
  },
  mimo: {
    // Official public catalog (OpenRouter-style, per-token USD); the SPA shell
    // and bundle no longer embed prices since the 2026-09 platform revamp.
    url: "https://platform.xiaomimimo.com/api/v1/models",
    dir: "extension/vendors/mimo",
    parser: "extension/vendors/mimo/pricing-page.js",
    aliasTo: {
      "mimo-v2.5-pro": ["MiMo-V2.5-Pro", "MiMo-V2.5 Pro"],
      "mimo-v2.5": ["MiMo-V2.5"],
    },
  },
  // Official (non-resale) USD price sources. Price-only vendors: no vendor.json,
  // so build-manifest skips them — snapshots feed the daily price history only.
  "xai-official": {
    // Markdown export, not the HTML page: the HTML table hides legacy models
    // behind a "Show hidden models" toggle (server rows dropped 7 -> 4 in
    // 2026-12), while the markdown still lists every priced model.
    url: "https://docs.x.ai/developers/pricing.md",
    dir: "extension/vendors/xai-official",
    parser: "extension/vendors/xai-official/pricing-page.js",
  },
  "openai-official": {
    url: "https://developers.openai.com/api/docs/pricing.md",
    dir: "extension/vendors/openai-official",
    parser: "extension/vendors/openai-official/pricing-page.js",
  },
  "qwen-official": {
    url: "https://www.alibabacloud.com/help/en/model-studio/model-pricing",
    dir: "extension/vendors/qwen-official",
    parser: "extension/vendors/qwen-official/pricing-page.js",
    // Dated snapshots of one model. Their fingerprint is identical (the date
    // normalizes away) while the page can price two rows differently — that is
    // an ambiguous group price, so declare them one model here.
    aliasTo: {
      "qwen-plus": [
        "qwen-plus-latest",
        "qwen-plus-2025-12-01",
        "qwen-plus-2025-09-11",
        "qwen-plus-2025-07-28",
        "qwen-plus-2025-07-14",
        "qwen-plus-2025-04-28",
        "qwen-plus-2025-01-25",
      ],
    },
  },
  "tencent-official": {
    url: "https://www.tencentcloud.com/act/pro/tokenhub",
    dir: "extension/vendors/tencent-official",
    parser: "extension/vendors/tencent-official/pricing-page.js",
  },
  "zai-official": {
    url: "https://docs.z.ai/guides/overview/pricing",
    dir: "extension/vendors/zai-official",
    parser: "extension/vendors/zai-official/pricing-page.js",
  },
  "minimax-official": {
    // The docs path /docs/guides/pricing-paygo 308-redirects to this .md.
    // MiniMax owns the model, so this is the price of record for MiniMax-M3.1-Flash
    // (the model behind opencode's Space Bunny, revealed 2026-10-19).
    url: "https://platform.minimax.io/docs/pricing/overview.md",
    dir: "extension/vendors/minimax-official",
    parser: "extension/vendors/minimax-official/pricing-page.js",
  },
  "typesafe-official": {
    url: "https://docs.typesafe.ai/models.md",
    dir: "extension/vendors/typesafe-official",
    parser: "extension/vendors/typesafe-official/pricing-page.js",
  },
  "longcat-official": {
    // LongCat (Meituan) publishes ONE PAGE PER MODEL instead of one table, so
    // this source fetches every model page and merges them into one snapshot.
    // Both pricing pages render the price table twice (USD for the longcat.ai
    // edition, CNY for longcat.chat/com); the parser keeps the USD rows only.
    url: "https://longcat.ai/platform/docs/pricing/longcat-2.5",
    pages: [
      "https://longcat.ai/platform/docs/pricing/longcat-2.5",
      "https://longcat.ai/platform/docs/pricing/longcat-2.0",
    ],
    dir: "extension/vendors/longcat-official",
    parser: "extension/vendors/longcat-official/pricing-page.js",
  },
  "subq-official": {
    // Subquadratic's official Savant pricing card on the marketing page.
    // Snap is published as Free and is handled as an override (see
    // build-unified-preset.mjs); the parser covers the Savant list price only.
    url: "https://subq.ai/",
    dir: "extension/vendors/subq-official",
    parser: "extension/vendors/subq-official/pricing-page.js",
    aliasTo: {
      "subq-savant-1.4": ["subq-savant-latest", "subq-preview", "subq-1p2-medium"],
    },
  },
  "meta-official": {
    // Meta Model API official pricing (markdown). Covers Muse Wonder, Muse Spark
    // (Standard; Contributor variants left Model API 2026-12-16) and Muse Ember
    // (1.1 flat, 1.0 tiered).
    url: "https://dev.meta.ai/docs/pricing-rate-limits.md",
    dir: "extension/vendors/meta-official",
    parser: "extension/vendors/meta-official/pricing-page.js",
  },
};

export function snapshotFilename(capturedAt) {
  return `${String(capturedAt).replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}.json`;
}

// A source with `pages` (one URL per model, e.g. LongCat's per-model pricing
// docs) is captured as ONE snapshot: same capturedAt, every page's models
// merged. Two pages naming the same model is a vendor layout change, not a
// price - refuse rather than let the last page silently win.
export function mergeSnapshots(source, capturedAt, parts) {
  const models = {};
  for (const part of parts) {
    for (const [id, model] of Object.entries((part && part.models) || {})) {
      if (models[id]) throw new Error(`${source}: duplicate model ${id} across pages`);
      models[id] = model;
    }
  }
  return { capturedAt, source, models };
}

export function isoFromWayback(ts) {
  const s = String(ts);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}.000Z`;
}

export function modelsKey(snapshot) {
  return JSON.stringify(Object.entries(snapshot.models || {}).sort());
}

// Ids present in `previous` but missing from `next`, sorted. Used by the shrink
// guard and by recordShrinkApproval so both agree on what was dropped.
export function droppedIds(previous, next) {
  const nextSet = new Set(Object.keys((next && next.models) || {}));
  return Object.keys((previous && previous.models) || {})
    .filter((id) => !nextSet.has(id))
    .sort();
}

// Refuse to write when the new model count drops below the committed snapshot's:
// a partial/truncated fetch or a vendor layout change would otherwise silently
// gut the history. Real retirements look identical, so the operator can override
// with --allow-shrink. Baseline (no previous snapshot) and same-or-greater counts
// always pass. The message names the dropped ids and the exact re-run command.
export function assertNotSuspiciousShrink(previous, next, { source, allowShrink = false } = {}) {
  const prevModels = (previous && previous.models) || null;
  if (allowShrink || !prevModels) return;
  const nextIds = Object.keys((next && next.models) || {});
  const prevIds = Object.keys(prevModels);
  if (nextIds.length >= prevIds.length) return;
  const dropped = droppedIds(previous, next);
  const err = new Error(
    `refusing to write: model count dropped ${prevIds.length} -> ${nextIds.length} ` +
      `(dropped ${dropped.length}: ${dropped.join(", ")}). If this is a real retirement, re-run ` +
      `node tools/price-watch.mjs --source ${source} --allow-shrink, or dispatch the ` +
      `"Price watch" workflow with allow_shrink = true; that records the dropped ids in ` +
      `tools/snapshot-shrink-allowlist.json so CI accepts the new snapshot.`,
  );
  err.code = "SUSPICIOUS_SHRINK";
  throw err;
}

// Persist an approved shrink so the snapshot-integrity test sees the retirement
// (vendor -> snapshot file -> dropped ids). Called by watchOne() when the run was
// made with --allow-shrink, which is what makes the documented workflow dispatch
// work end to end instead of failing npm test on an unrecorded drop.
export function recordShrinkApproval(source, file, dropped, { root = ROOT } = {}) {
  if (!dropped || dropped.length === 0) return null;
  const path = resolve(root, "tools/snapshot-shrink-allowlist.json");
  const doc = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const vendor = (doc[source] = doc[source] || {});
  vendor[file] = [...new Set(dropped)].sort();
  writeFileSync(path, JSON.stringify(doc, null, 2) + "\n");
  return path;
}

// True when `text` has the shape rebuildPreset() emits for rates.source.json:
// { source, models: [ { model, label, rates: [ { from, pricing } ] } ] }. A
// hand-authored file (e.g. opencode's, which carries no per-model `label`) does
// not match, so the generator will not clobber it.
export function isGeneratedSourceMirror(text, source) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return false;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return false;
  if (doc.source !== source || !Array.isArray(doc.models)) return false;
  return doc.models.every(
    (m) =>
      m &&
      typeof m === "object" &&
      typeof m.model === "string" &&
      typeof m.label === "string" &&
      Array.isArray(m.rates) &&
      m.rates.length > 0 &&
      m.rates.every((r) => r && typeof r === "object" && "from" in r && r.pricing),
  );
}

// Decide whether rebuildPreset() may (re)write rates.source.json. { write, reason }:
// absent -> create; unchanged -> byte-identical no-op; regenerate -> a recognisable
// generated mirror; foreign -> a file this generator would not have produced, so
// it is left untouched and the caller reports it.
export function sourceMirrorDecision(existingText, nextText, source) {
  if (existingText == null) return { write: true, reason: "absent" };
  if (existingText === nextText) return { write: false, reason: "unchanged" };
  if (isGeneratedSourceMirror(existingText, source)) return { write: true, reason: "regenerate" };
  return { write: false, reason: "foreign" };
}

export function snapshotsDir(cfg) {
  return resolve(ROOT, cfg.dir, "price-snapshots");
}

export function listSnapshots(cfg) {
  const dir = snapshotsDir(cfg);
  if (!existsSync(dir)) return []; // read-only: do not create dirs on load
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
}

// MEC-R26: parser modules are code execution by path — only the exact paths
// declared in VENDORS may be loaded, never an arbitrary caller-supplied path.
const ALLOWED_PARSERS = new Set(Object.values(VENDORS).map((v) => v && v.parser).filter(Boolean));
export function loadParser(cfg) {
  if (!cfg || !ALLOWED_PARSERS.has(cfg.parser)) {
    throw new Error(`loadParser: parser not allowlisted: ${(cfg && cfg.parser) || cfg}`);
  }
  return import(pathToFileURL(resolve(ROOT, cfg.parser)).href);
}

export function loadSnapshots(cfg) {
  return listSnapshots(cfg).map((f) => JSON.parse(readFileSync(resolve(snapshotsDir(cfg), f), "utf8")));
}

export function writeSnapshot(cfg, snapshot) {
  const dir = snapshotsDir(cfg);
  mkdirSync(dir, { recursive: true });
  const name = snapshotFilename(snapshot.capturedAt);
  writeFileSync(resolve(dir, name), JSON.stringify(snapshot, null, 2) + "\n");
  return name;
}

// Rebuild rates.preset.json + rates.source.json from every committed snapshot.
export async function rebuildPreset(source, cfg) {
  const { versionsFromSnapshots, presetFromVersions } = await import(pathToFileURL(resolve(ROOT, "extension/shared/price-history.js")).href);
  const state = versionsFromSnapshots(loadSnapshots(cfg));
  const preset = presetFromVersions(state, { source });

  for (const [label, ids] of Object.entries(cfg.aliasTo || {})) {
    const target = preset.targets[`${source}:${label}`] ? `${source}:${label}` : null;
    if (!target) continue;
    for (const id of ids) {
      const key = `${source}:${id}`;
      // The authored equivalence wins even when the id is itself a live model
      // with its own row (qwen-plus-2025-12-01): they are one model, so they
      // must share one target/rate table, or the unified builder sees two
      // rate signatures in one fingerprint group and fails closed.
      preset.modelMap[key] = target;
    }
  }

  const check = validatePreset(preset);
  if (!check.ok) throw new Error(`${source}: preset invalid: ${check.errors.join(", ")}`);

  writeFileSync(resolve(ROOT, cfg.dir, "rates.preset.json"), JSON.stringify(preset, null, 2) + "\n");
  const sourceModels = Object.keys(state)
    .sort()
    .map((id) => ({ model: id, label: state[id].label, rates: state[id].versions }));
  // rates.source.json is a GENERATED mirror for parser-backed vendors; never
  // clobber a file this generator would not itself have produced (see header).
  const sourcePath = resolve(ROOT, cfg.dir, "rates.source.json");
  const nextSourceText = JSON.stringify({ source, models: sourceModels }, null, 2) + "\n";
  const existingSourceText = existsSync(sourcePath) ? readFileSync(sourcePath, "utf8") : null;
  const decision = sourceMirrorDecision(existingSourceText, nextSourceText, source);
  if (decision.write) {
    writeFileSync(sourcePath, nextSourceText);
  } else if (decision.reason === "foreign") {
    console.warn(
      `${source}: rates.source.json is not a generated snapshot mirror — left unchanged. ` +
        `Delete ${cfg.dir}/rates.source.json to regenerate it from the snapshots.`,
    );
  }

  return { source, snapshots: listSnapshots(cfg).length, targets: Object.keys(preset.targets).length, modelMap: Object.keys(preset.modelMap).length };
}
