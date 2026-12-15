// extension/dashboard/core/pricing-config.js
// Pure helpers bridging canonical records + the author-maintained fallback
// pricing config (shared/preset.js buildPricing) to the dashboard and settings
// pages. Unified pricing is handled separately (shared/unified.js).
// Zero chrome / DOM dependencies (P9).

import { resolveTargetId, getRateEntry, getWindow, effectiveTimeMs } from "../../shared/pricing.js";

// D4: legacy records without a `source` are opencode. Never mutate the input.
export function withDefaultSource(record) {
  if (!record || record.source) return record || { source: "opencode" };
  return { ...record, source: "opencode" };
}

// Vendor-reported spend is authoritative, but the vendor row carries no
// peak/offpeak label. Derive the window from the record's timestamp and the
// model's rate windows so peak/offpeak totals stay meaningful WITHOUT touching
// the cost. Unknown/unwindowed models stay flat (as before).
function vendorWindow(rec, pricing) {
  try {
    const targetId = resolveTargetId(rec, (pricing && pricing.modelMap) || {});
    const target = targetId && pricing && pricing.targets ? pricing.targets[targetId] : null;
    if (!target || !Array.isArray(target.rates) || target.rates.length === 0) return "flat";
    const entry = getRateEntry({ rates: target.rates }, effectiveTimeMs(rec));
    if (!entry) return "flat";
    return getWindow(rec, entry);
  } catch (e) {
    return "flat";
  }
}

// Cost basis for one record: the only amount billed is the vendor-reported
// spend (`vendorCost`); a record with none bills 0 (there is no rate-table
// derivation any more — see priceWithConfig). `passthroughSources` (registry
// `unifiedPassthrough`) lists sources whose billing has no token-rate
// expression (e.g. per-second audio) and must keep their vendor spend even when
// unified pricing is on — the unified path asks first via
// shouldPassthroughVendorCost.
export function shouldPassthroughVendorCost(record, passthroughSources = {}) {
  const rec = withDefaultSource(record);
  const source = rec.source || "opencode";
  return !!passthroughSources[source] && rec.vendorCost != null;
}

export function priceVendorCost(rec, pricing) {
  // A present but non-positive / non-finite scale cannot be trusted: falling
  // back to 1 would report the raw amount (often 1e8-scaled) as USD, and
  // dividing by 0/negative is worse. Surface the record as unpriced instead.
  const scale = rec.costScale == null ? 1 : Number(rec.costScale);
  if (!Number.isFinite(scale) || scale <= 0) {
    return { cost: 0, savings: 0, window: vendorWindow(rec, pricing), unpriced: true, targetId: null, priceBasis: "invalid-scale" };
  }
  const raw = Number(rec.vendorCost);
  // MEC-C02: a corrupt/negative vendor amount is NOT a $0 (or negative) priced
  // record — surface it as unpriced so the dashboard prompts instead of
  // silently billing the wrong total. A genuine 0 stays priced.
  if (!Number.isFinite(raw) || raw < 0) {
    return { cost: 0, savings: 0, window: vendorWindow(rec, pricing), unpriced: true, targetId: null, priceBasis: "invalid-vendor-cost" };
  }
  const cost = raw / scale;
  return { cost, savings: 0, window: vendorWindow(rec, pricing), unpriced: false, targetId: null, priceBasis: "vendor-reported" };
}

// Price one record. The only amount we trust is the vendor-reported spend
// (`vendorCost`); a record that reports none (the server sent `cost: null`, or
// it comes from a token-only vendor like deepseek-official / mimo) bills 0.
// There is no rate-table estimate any more.
export function priceWithConfig(record, pricing) {
  const rec = withDefaultSource(record);
  if (rec.vendorCost != null) {
    // Records store the vendor amount RAW; `costScale` is the divisor that turns
    // it into USD (opencode console = 1e8, local import = 1, other vendors omit
    // it). The conversion happens here — never at ingest, so stored data is
    // exactly what the vendor returned.
    return priceVendorCost(rec, pricing);
  }
  return { cost: 0, savings: 0, window: null, unpriced: true, targetId: null, priceBasis: "no-cost" };
}

// The time-reminder consumes a flat [{ model, rates }] list (peak windows per
// model). Derive it from the fallback pricing config: one rule per price target,
// named by the target's label, so several raw model ids that share a rate table
// show up as a single picker entry (matching unifiedRateModels).
export function legacyModelsFromPricing(pricing = {}) {
  const rules = [];
  const seen = new Set();
  for (const targetId of Object.values(pricing.modelMap || {})) {
    const target = (pricing.targets || {})[targetId];
    if (!target || !Array.isArray(target.rates) || target.rates.length === 0) continue;
    const colon = targetId.indexOf(":");
    const model = target.label || (colon === -1 ? targetId : targetId.slice(colon + 1));
    if (seen.has(model)) continue; // one option per display name
    seen.add(model);
    rules.push({ model, rates: target.rates });
  }
  return rules;
}

// Derive a stable, readable target id from a label, avoiding collisions.
export function makeTargetId(label, existing = {}) {
  const base =
    String(label || "target")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9.+-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "target";
  let id = base;
  let n = 2;
  while (existing[id]) id = `${base}-${n++}`;
  return id;
}
