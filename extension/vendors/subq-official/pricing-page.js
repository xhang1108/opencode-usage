// extension/vendors/subq-official/pricing-page.js
// Parse Subquadratic's official Savant pricing from https://subq.ai/.
// Pure (P9).
//
// Layout: a `.sv-pricing__grid` with three `.sv-price` cards, each carrying
// `.sv-price__num` ("$0.10") and `.sv-price__label`
// ("Input tokens, per 1M" / "Output tokens, per 1M" /
//  "Cached input tokens, per 1M"). USD per 1M tokens — no FX needed.
// Savant is the only model with a published per-token price on this page;
// Snap is published as Free (see OVERRIDE_RATES in build-unified-preset.mjs).

export const SUBQ_SOURCE = "subq-official";

const ANCHOR = "subq-savant-1.4";
const MIN_MODELS = 1;

function money(raw) {
  const m = /\$\s*([0-9.]+)/.exec(String(raw || ""));
  return m ? Number(m[1]) : NaN;
}

// html -> { "<id>": { label, entry } }
export function parsePricingModels(html) {
  const text = String(html || "");
  const gridMatch = /<div class="sv-pricing__grid">([\s\S]*?)<\/div>\s*<div class="sv-pricing__cta">/i.exec(text);
  if (!gridMatch) throw new Error("SubQ pricing: pricing grid not found");
  const grid = gridMatch[1];

  const blockRe = /<div class="sv-price">\s*<span class="sv-price__num">([^<]*)<\/span>\s*<span class="sv-price__label">([^<]*)<\/span>\s*<\/div>/gi;
  const pairs = [];
  let m;
  while ((m = blockRe.exec(grid)) !== null) {
    pairs.push({ num: m[1].trim(), label: m[2].trim() });
  }
  if (pairs.length === 0) throw new Error("SubQ pricing: no price cards parsed");

  let input = NaN;
  let output = NaN;
  let cacheRead = NaN;
  for (const { num, label } of pairs) {
    const value = money(num);
    if (/cached/i.test(label)) cacheRead = value;
    else if (/input/i.test(label)) input = value;
    else if (/output/i.test(label)) output = value;
  }

  if (!(Number.isFinite(input) && Number.isFinite(output) && Number.isFinite(cacheRead))) {
    throw new Error("SubQ pricing: missing input/output/cached price");
  }
  if (!(input > 0 && output >= input && cacheRead <= input)) {
    throw new Error(`SubQ pricing: insane prices (input=${input}, output=${output}, cacheRead=${cacheRead})`);
  }

  const entry = {
    pricing: {
      flat: {
        input,
        output,
        cacheRead,
        cacheWrite: 0,
      },
    },
  };

  const out = {};
  out[ANCHOR] = { label: "SubQ Savant 1.4", entry };

  const count = Object.keys(out).length;
  if (count === 0) throw new Error("SubQ pricing: no model rows parsed");
  if (!out[ANCHOR]) throw new Error(`SubQ pricing: anchor model ${ANCHOR} missing`);
  if (count < MIN_MODELS) throw new Error(`SubQ pricing: only ${count} models (<${MIN_MODELS}) — layout drift?`);

  return out;
}

export function snapshotFromPage(html, capturedAt, { source = SUBQ_SOURCE } = {}) {
  return { capturedAt: capturedAt || new Date().toISOString(), source, models: parsePricingModels(html) };
}
