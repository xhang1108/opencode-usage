// extension/vendors/xai-official/pricing-page.js
// Parse xAI's official pricing (markdown export of the pricing page:
// https://docs.x.ai/developers/pricing.md). Pure (P9).
//
// The source is the page's "Copy for LLM" markdown, NOT the HTML page: the
// HTML text table hides legacy models behind a "Show hidden models" toggle
// and its server-rendered rows dropped 7 -> 4 in 2026-12 (the whole
// grok-4.20 family), which tripped the MIN_MODELS fail-closed check. The
// markdown export still lists every priced model.
//
// Layout: one markdown table "Model | Context | Input | Cached | Output"
// (USD per 1M tokens). Tiered models appear as a row pair
// "grok-4.7 (< 200k prompt tokens)" + "grok-4.7 (≥ 200k prompt tokens)" —
// the ≥ threshold becomes the tier limit (requests at/above it bill the
// high rate for all tokens). A lone row with no qualifier is flat.
// xAI prices cached reads only (no cache-write price) -> cacheWrite: 0.

export const XAI_SOURCE = "xai-official";

const MIN_MODELS = 5; // markdown listed 7 grok text models at time of writing
const ANCHOR = "grok-4.7";

// "$2.00" on the live page; "USD 2.00" accepted for the same reason as the
// Qwen parser (a $-only matcher silently drops rows when rendering changes).
const MONEY_RE = /(?:\$\s*|USD\s*)([0-9.]+)/i;

function money(cell) {
  const m = MONEY_RE.exec(String(cell || ""));
  return m ? Number(m[1]) : 0;
}

const unescape = (s) =>
  String(s)
    .replace(/\\([<>])/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&ge;/g, "≥")
    .replace(/&le;/g, "≤")
    .replace(/\s+/g, " ")
    .trim();

// "200k" / "1M" -> token count.
function tokenCount(num, unit) {
  return Number(num) * (/m/i.test(unit) ? 1e6 : 1e3);
}

// "grok-4.7 (< 200k prompt tokens)" -> { id, kind: "low", bound: 200000 }
// "grok-4.7 (≥ 200k prompt tokens)" -> { id, kind: "high", bound: 200000 }
// "grok-build-0.1"                  -> { id, kind: "flat", bound: null }
function parseModelCell(raw) {
  const m = /^([A-Za-z0-9][\w.-]*)\s*(?:\(([^)]*)\))?\s*$/.exec(unescape(raw));
  if (!m) return null;
  const [, id, qualifier] = m;
  if (qualifier == null) return { id, kind: "flat", bound: null };
  const q = qualifier.trim();
  const low = /^<\s*([0-9.]+)\s*([km])/i.exec(q);
  if (low) return { id, kind: "low", bound: tokenCount(low[1], low[2]) };
  const high = /^(?:≥|>=|>)\s*([0-9.]+)\s*([km])/i.exec(q);
  if (high) return { id, kind: "high", bound: tokenCount(high[1], high[2]) };
  if (/^(?:≥|>=|>)/.test(q)) return { id, kind: "high", bound: null }; // threshold missing — caller fails closed
  return { id, kind: "unknown", bound: null, qualifier: q };
}

// "| a | b |" -> ["a", "b"]; null for non-table lines.
function tableCells(line) {
  const t = String(line).trim();
  if (!t.startsWith("|")) return null;
  return t.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

// markdown -> { "<id>": { label, entry } }
export function parsePricingModels(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  // Find the text-pricing table by its header row and derive column indexes
  // from it (never hard-coded), then read that table's rows only.
  let headerIdx = -1;
  let cols = null;
  for (let i = 0; i < lines.length; i++) {
    const cells = tableCells(lines[i]);
    if (!cells) continue;
    const find = (re) => cells.findIndex((c) => re.test(c));
    const model = find(/^model$/i);
    const input = find(/^input\b/i);
    const cached = find(/cached/i);
    const output = find(/^output\b/i);
    if (model >= 0 && input >= 0 && cached >= 0 && output >= 0) {
      headerIdx = i;
      cols = { model, input, cached, output };
      break;
    }
  }
  if (headerIdx < 0) throw new Error("xAI pricing: markdown pricing table not found");

  const byId = new Map();
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = tableCells(lines[i]);
    if (!cells) break; // end of the table block
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue; // separator row
    const parsed = parseModelCell(cells[cols.model] || "");
    if (!parsed) {
      // MEC-E59: log instead of silently dropping the row.
      console.warn(`[xai-pricing] skipping row with unparseable model cell: ${JSON.stringify(cells[cols.model] || "")}`);
      continue;
    }
    const leg = {
      input: money(cells[cols.input]),
      output: money(cells[cols.output]),
      cacheRead: money(cells[cols.cached]),
      cacheWrite: 0,
    };
    if (!/^grok-/i.test(parsed.id)) {
      // Priced row that is not a grok text model, or an unrecognised layout.
      // Guessing here risks silently wrong prices.
      throw new Error(`xAI pricing: unexpected priced row ${JSON.stringify(cells.slice(0, 2))}`);
    }
    if (parsed.kind === "unknown") {
      throw new Error(`xAI pricing: unrecognised row qualifier for ${parsed.id}: ${JSON.stringify(parsed.qualifier)}`);
    }
    if (leg.input <= 0 && leg.output <= 0) continue; // unpriced row — not a price row
    let slot = byId.get(parsed.id);
    if (!slot) byId.set(parsed.id, (slot = {}));
    if (parsed.kind === "flat") {
      if (slot.flat || slot.low || slot.high) throw new Error(`xAI pricing: duplicate row for ${parsed.id}`);
      slot.flat = leg;
    } else if (parsed.kind === "low") {
      if (slot.low || slot.flat) throw new Error(`xAI pricing: duplicate short-context row for ${parsed.id}`);
      slot.low = { ...leg, bound: parsed.bound };
    } else {
      if (!slot.low) throw new Error(`xAI pricing: long-context row for ${parsed.id} without its short-context row`);
      if (slot.high) throw new Error(`xAI pricing: duplicate long-context row for ${parsed.id}`);
      if (!parsed.bound) throw new Error(`xAI pricing: no long-context threshold on ${parsed.id}`);
      if (slot.low.bound && slot.low.bound !== parsed.bound) {
        throw new Error(`xAI pricing: tier threshold mismatch on ${parsed.id} (< ${slot.low.bound} vs ≥ ${parsed.bound})`);
      }
      slot.high = { leg, limit: parsed.bound };
    }
  }

  const out = {};
  for (const [id, slot] of byId) {
    if (slot.flat) {
      out[id] = { label: id, entry: { pricing: { flat: slot.flat } } };
    } else if (slot.low && slot.high) {
      const { bound, ...low } = slot.low;
      const same =
        low.input === slot.high.leg.input && low.output === slot.high.leg.output && low.cacheRead === slot.high.leg.cacheRead;
      out[id] = {
        label: id,
        entry: {
          pricing: {
            flat: same ? low : { tier: { limit: slot.high.limit, low, high: slot.high.leg } },
          },
        },
      };
    } else if (slot.low) {
      throw new Error(`xAI pricing: short-context row for ${id} without its long-context row`);
    }
  }

  // Fail closed: empty parse / missing anchor / few rows => layout drift.
  const count = Object.keys(out).length;
  if (count === 0) throw new Error("xAI pricing: no model rows parsed");
  if (!out[ANCHOR]) throw new Error(`xAI pricing: anchor model ${ANCHOR} missing`);
  if (count < MIN_MODELS) throw new Error(`xAI pricing: only ${count} models (<${MIN_MODELS}) — layout drift?`);
  for (const [id, m] of Object.entries(out)) {
    const f = m.entry.pricing.flat;
    const legs = f.tier ? [f.tier.low, f.tier.high] : [f];
    for (const leg of legs) {
      if (!(leg.input > 0 && leg.output > 0 && leg.output >= leg.input && leg.cacheRead <= leg.input)) {
        throw new Error(`xAI pricing: insane prices for ${id}`);
      }
    }
  }
  return out;
}

export function snapshotFromPage(markdown, capturedAt, { source = XAI_SOURCE } = {}) {
  return { capturedAt: capturedAt || new Date().toISOString(), source, models: parsePricingModels(markdown) };
}
