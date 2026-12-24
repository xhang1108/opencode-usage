// extension/vendors/subq-official/pricing-page.js
// Parse Subquadratic's official Savant pricing from https://subq.ai/.
// Pure (P9).
//
// Layout (2026-12-23): a `.sv-ways` block with two `.sv-way` cards —
// Subscriptions ($/month, ignored) and Pay as you go ("Per 1M tokens").
// The pay-as-you-go card lists one `.sv-way__row` per price: a `<dt>` label
// ("Input tokens" / "Output tokens" / "Cached input tokens") and a `<dd>`
// price. During a promo the `<dd>` carries the struck list price and the sale
// price in `[data-promo]`, plus the list price again in `[data-promo-post]`;
// the post-promo list price is the one taken, so the promo window does not
// record a fake price drop (and its end a fake rise). With no promo markup
// the unstruck price is taken. The pre-2026-12-21 `.sv-pricing__grid` cards
// are still accepted as a fallback. USD per 1M tokens — no FX needed.
// Savant is the only model with a published per-token price on this page;
// Snap is published as Free (see OVERRIDE_RATES in build-unified-preset.mjs).
// One Savant price card covers both Savant 1.4 and 1.5 at identical list rates
// ($0.10 / $0.50 / $0.01 per 1M; see the 2026-12-21 Savant 1.5 launch post),
// so both ids are emitted to keep their price history independent.

export const SUBQ_SOURCE = "subq-official";

const SAVANT_MODELS = [
  { id: "subq-savant-1.4", label: "SubQ Savant 1.4" },
  { id: "subq-savant-1.5", label: "SubQ Savant 1.5" },
];

function money(raw) {
  const m = /\$\s*([0-9.]+)/.exec(String(raw || ""));
  return m ? Number(m[1]) : NaN;
}

function stripTags(raw) {
  return String(raw || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// One `.sv-way__row` price cell -> the list price. `[data-promo-post]` holds
// the list price while a promo runs; without promo markup, drop struck and
// hidden fragments and read the remaining price.
function rowPrice(dd) {
  const post = /data-promo-post[^>]*>([^<]*)/i.exec(dd);
  if (post) return money(post[1]);
  const plain = String(dd || "")
    .replace(/<s\b[^>]*>[\s\S]*?<\/s>/gi, " ")
    .replace(/<span\b[^>]*\bhidden\b[^>]*>[\s\S]*?<\/span>/gi, " ");
  return money(stripTags(plain));
}

function pairsFromWays(text) {
  const scope = /<div class="sv-ways">([\s\S]*?)<div class="sv-pricing__cta">/i.exec(text);
  const body = scope ? scope[1] : text;
  const pairs = [];
  const rowRe = /<div class="sv-way__row">\s*<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>\s*<\/div>/gi;
  let m;
  while ((m = rowRe.exec(body)) !== null) {
    pairs.push({ label: stripTags(m[1]), value: rowPrice(m[2]) });
  }
  return pairs;
}

function pairsFromGrid(text) {
  const gridMatch = /<div class="sv-pricing__grid">([\s\S]*?)<\/div>\s*<div class="sv-pricing__cta">/i.exec(text);
  if (!gridMatch) return [];
  const pairs = [];
  const blockRe = /<div class="sv-price">\s*<span class="sv-price__num">([^<]*)<\/span>\s*<span class="sv-price__label">([^<]*)<\/span>\s*<\/div>/gi;
  let m;
  while ((m = blockRe.exec(gridMatch[1])) !== null) {
    pairs.push({ label: m[2].trim(), value: money(m[1]) });
  }
  return pairs;
}

// html -> { "<id>": { label, entry } }
export function parsePricingModels(html) {
  const text = String(html || "");
  let pairs = pairsFromWays(text);
  if (pairs.length === 0) pairs = pairsFromGrid(text);
  if (pairs.length === 0) throw new Error("SubQ pricing: pricing grid not found");

  let input = NaN;
  let output = NaN;
  let cacheRead = NaN;
  for (const { label, value } of pairs) {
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

  const out = {};
  for (const { id, label } of SAVANT_MODELS) {
    out[id] = {
      label,
      entry: { pricing: { flat: { input, output, cacheRead, cacheWrite: 0 } } },
    };
  }

  // The single Savant card above is the whole snapshot by construction;
  // the finite/insane price checks already failed closed on a broken parse.
  return out;
}

export function snapshotFromPage(html, capturedAt, { source = SUBQ_SOURCE } = {}) {
  return { capturedAt: capturedAt || new Date().toISOString(), source, models: parsePricingModels(html) };
}
