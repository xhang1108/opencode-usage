// extension/vendors/qwen-official/pricing-page.js
// Parse Alibaba Cloud Model Studio's official pricing (EN page, USD). Pure (P9).
//
// The page holds SEVERAL chat tables that share one h0 signature (h0 contains
// "Model ID" + "Deployment scope" + "Input price"). Live layouts (2026-09,
// ~48 International ids total):
//   A. tiered  7 cells: model, scope, tier("0<Token≤256K"), in, nt, th, quota
//            (h0 has "Input tokens per request"; 4-cell continuation rows
//                 add upper tiers)
//   B. flat      6 cells: model, scope, in, nt, th, quota (no tier column)
//   C. mode      7 cells: model, scope, Mode, in, nt, th, quota — thinking-only
//                 models carry "-" in the Non-Thinking output column
//      A–C carry a SECOND header row ("Non-Thinking mode | Thinking mode …")
//      with no money in it, and TWO output columns (nt, th).
//   D. single    max/flash families: ONE header row, ONE output column
//                ("chain of thought + answer"), optional Mode column, quota
//                text at col+2 (never validated); continuation rows are 3
//                cells [tier, in, out]. Detected by money in rows[1] — a data
//                row always carries $, a header row never does.
//   E. 2026-11   same A–D shapes but "Service Deployment Scope" (capital S),
//                "Input unit price (per million tokens)", and a new "Pattern"
//                column between scope and tier. Header matching is
//                case-insensitive and the Pattern column is skipped when
//                deriving the input column index.
//   F. 2026-12   same D/no-tier shape but prices render as "USD 0.93" instead
//                of "$0.93" (Qwen-Audio-ASR-Message table). The money matcher
//                accepts both prefixes — a $ -only matcher silently dropped
//                that row and tripped the price-watch shrink guard.
// Column indexes are DERIVED from h0 (never hard-coded) and a row is only
// accepted when the derived cells actually look like prices, so column drift
// lands on the count/anchor assertions instead of silently writing a
// snapshot with shifted numbers.
//
// Decisions baked in (from live-page probes):
//   * scope  — International rows only (USD). Global tables repeat the same
//              ids at different prices; never mix them.
//   * output — the Non-Thinking column is canonical; when it is "-" the model
//              is Thinking-only, so the Thinking column is the real price.
//   * list   — "List price $0.4 (Limited-time 20% off)" -> first dollar amount
//              (list price, never the promo).
//   * cache  — no cache columns; the page's own note bills cache creation at
//              125% of input and cache hits at 10% (matches existing go.mdx
//              groups), so cacheRead/cacheWrite are derived.
//   * >2 tiers (qwen3-max, qwen3.7-flash): that MODEL is skipped — unpriced,
//     never a wrong price — instead of throwing the whole snapshot away (the
//     schema only expresses limit/low/high).
//   * sanity — input/output must both be > 0; output MAY be below input (the
//     captioner ships $3.81 in / $3.06 out), so parity is not asserted.

export const QWEN_SOURCE = "qwen-official";

const MIN_MODELS = 10; // live page: ~48 International ids across 7 tables
const ANCHOR = "qwen3.5-plus"; // only the main tiered table has it
const CACHE_READ_RATIO = 0.1; // "cache hits at 10%" (page note)
const CACHE_WRITE_RATIO = 1.25; // "explicit cache creation ... 125%" (page note)

function textOf(cell) {
  return String(cell)
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&le(?:q)?;/g, "≤") // fixtures/entity-encoded variants of "0<Token≤256K"
    .replace(/&ge(?:q)?;/g, "≥")
    .replace(/&#8804;/g, "≤")
    .replace(/&#8805;/g, "≥")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Money renders as "$0.93" on most tables and "USD 0.93" on the 2026-12
// ASR-Message table — both are the same USD value, so one matcher serves
// price(), looksMoney and the rows[1] money check. "USD" must be followed by
// a digit, so header text like "(USD/million tokens)" never matches.
const MONEY_RE = /(?:\$\s*|USD\s*)([0-9.]+)/i;

function price(cell) {
  const m = MONEY_RE.exec(String(cell || ""));
  return m ? Number(m[1]) : 0;
}

// price cell shaped like "$0.4", "USD 0.4" or "List price $0.4 (Limited-time 20% off)".
// Live quirks: some rows render an EMPTY output cell (<ul><li></li></ul>)
// instead of "-", and the tier column may read "No tiered pricing" — both are
// legitimate "no value" shapes. A shifted column still fails validation
// because the quota text ("1 million tokens") is neither money, dash, nor empty.
const looksMoney = (cell) => MONEY_RE.test(textOf(cell));
const looksDash = (cell) => /^\s*-\s*$/.test(textOf(cell));
const looksLeg = (cell) => textOf(cell) === "" || looksDash(cell) || looksMoney(cell);

// non-thinking column is canonical; "-" means the model never runs it
const pickOutput = (nonThinking, thinking) => {
  const nt = price(nonThinking);
  return nt > 0 ? nt : price(thinking);
};

const round6 = (x) => Math.round(x * 1e6) / 1e6;

function rowsOf(table) {
  return String(table)
    .split(/<tr[^>]*>/i)
    .slice(1)
    .map((chunk) => {
      const end = chunk.search(/<\/tr>/i);
      const body = end === -1 ? chunk : chunk.slice(0, end);
      return [...body.matchAll(/<(t[dh])[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]);
    });
}

// "<p>qwen3.7-plus</p><blockquote>Currently equivalent to…</blockquote>" -> id;
// "qwen-turbo 50% batch inference discount" -> "qwen-turbo" (ids never contain
// a space; the note after the id is dropped).
function modelId(cell) {
  const p = /<p>([\s\S]*?)<\/p>/i.exec(String(cell).trim());
  const src = textOf(p ? p[1] : cell);
  const tok = /^[A-Za-z0-9][\w.+-]*/.exec(src);
  return tok ? tok[0] : "";
}

// "0<Token≤256K" -> 0 ; "256K<Token≤1M" -> 256000 (tier lower bound).
// Accepts raw cell HTML — text is stripped/decoded first.
function lowerBound(tierCell) {
  const m = /^([\d.]+)([KM]?)\s*</i.exec(textOf(tierCell));
  if (!m) return null;
  const unit = m[2].toUpperCase();
  return Number(m[1]) * (unit === "M" ? 1e6 : unit === "K" ? 1e3 : 1);
}

// A–C continuation rows are 4 cells [tier, in, nt, th]; D rows are 3 cells
// [tier, in, out]. The tier text is distinctive enough that no data row's
// model id can match it.
const isTierRow = (cells) => cells.length >= 3 && /^[\d.]+[KM]?\s*<\s*Token\s*≤/i.test(textOf(cells[0] || ""));

function cacheLegs(input) {
  return {
    cacheRead: round6(input * CACHE_READ_RATIO),
    cacheWrite: round6(input * CACHE_WRITE_RATIO),
  };
}

function entryFor(tiers) {
  if (tiers.length === 1) {
    const t = tiers[0];
    return { pricing: { flat: { input: t.in, output: t.outNT, ...cacheLegs(t.in) } } };
  }
  if (tiers.length === 2) {
    const [lo, hi] = tiers;
    const limit = hi.bound;
    if (!limit) throw new Error("Qwen pricing: unparseable tier boundary");
    return {
      pricing: {
        flat: {
          tier: {
            limit,
            low: { input: lo.in, output: lo.outNT, ...cacheLegs(lo.in) },
            high: { input: hi.in, output: hi.outNT, ...cacheLegs(hi.in) },
          },
        },
      },
    };
  }
  // Callers guarantee 1 or 2 tiers (flush() skips >2 before calling), so
  // there is no fallthrough case here.
}

// html -> { "<id>": { label, entry } }
export function parsePricingModels(html) {
  const tables = [...String(html).matchAll(/<table[\s\S]*?<\/table>/gi)].map((m) => m[0]);
  const out = {};
  let matched = 0;

  for (const table of tables) {
    const rows = rowsOf(table);
    if (rows.length < 2) continue;
    const h0cells = rows[0].map(textOf);
    const h0 = h0cells.join(" ");
    const h1 = (rows[1] || []).map(textOf).join(" ");
    if (!/Model ID/i.test(h0) || !/Input (?:unit )?price/i.test(h0) || !/Deployment scope/i.test(h0)) continue;
    // A–C: rows[1] is the second header ("Non-Thinking mode | Thinking mode",
    // never money) and data starts at 2 with TWO output columns. D (max/flash):
    // rows[1] is already a data row (it carries money, $ or USD) and there is ONE output
    // column. Money decides, so a data row whose Mode cell reads "Non-Thinking
    // mode only" can never masquerade as the header. Anything else is an
    // unknown layout — skip it (count/anchor catch real loss).
    const h1Money = MONEY_RE.test(h1);
    const dual = !h1Money && /Non-Thinking mode/i.test(h1) && /Thinking mode/i.test(h1);
    if (!dual && !h1Money) continue;
    if (dual && rows.length < 3) continue;
    matched++;

    // derive the input column: model, scope, [tier], [mode], input, [nt, th], [quota]
    const hasTier = /Input token/i.test(h0);
    const hasMode = h0cells.some((c) => /^mode$/i.test(c));
    // 2026-11 live pages insert a "Pattern" column (Non-thinking and thinking
    // modes / Thinking mode only) between scope and tier.
    const hasPattern = h0cells.some((c) => /^pattern$/i.test(c));
    const col = 2 + (hasTier ? 1 : 0) + (hasMode ? 1 : 0) + (hasPattern ? 1 : 0);

    let cur = null;
    const flush = () => {
      if (!cur) return;
      const { id, scope, tiers } = cur;
      cur = null;
      if (scope !== "International") return;
      if (!/^(qwen|qwq)/i.test(id)) return; // page also lists third-party models
      // The schema is two-layer (limit/low/high). A model the page splits into
      // 3+ tiers (qwen3-max, qwen3.7-flash) stays OUT of the snapshot —
      // unpriced rather than mispriced, and never fatal to the whole page.
      if (tiers.length > 2) return;
      out[id] = { label: id, entry: entryFor(tiers) };
    };

    for (let i = dual ? 2 : 1; i < rows.length; i++) {
      const cells = rows[i];
      if (hasTier && isTierRow(cells)) {
        if (!cur) continue; // orphan continuation row — ignore
        if (dual) {
          if (!looksLeg(cells[1]) || !looksLeg(cells[2]) || !looksLeg(cells[3])) {
            throw new Error("Qwen pricing: tier continuation row no longer looks like prices");
          }
          cur.tiers.push({
            in: price(cells[1]),
            outNT: pickOutput(cells[2], cells[3]),
            bound: lowerBound(cells[0]),
          });
        } else {
          // single output layout: [tier, in, out]
          if (cells.length < 3 || !looksLeg(cells[1]) || !looksLeg(cells[2])) {
            throw new Error("Qwen pricing: tier continuation row no longer looks like prices");
          }
          cur.tiers.push({
            in: price(cells[1]),
            outNT: price(cells[2]),
            bound: lowerBound(cells[0]),
          });
        }
        continue;
      }
      flush();
      const scope = textOf(cells[1] || "");
      // Dual tables validate both output columns; single-output tables only
      // have one, and col+2 there is the FREE QUOTA TEXT ("1 million
      // tokens") — never prices, so it is not validated.
      const rowOk = dual
        ? cells.length >= col + 3 && looksMoney(cells[col]) && looksLeg(cells[col + 1]) && looksLeg(cells[col + 2])
        : cells.length >= col + 2 && looksMoney(cells[col]) && looksLeg(cells[col + 1]);
      if (/^(International|Global)$/.test(scope) && rowOk) {
        cur = {
          id: modelId(cells[0]),
          scope,
          tiers: [
            {
              in: price(cells[col]),
              outNT: dual ? pickOutput(cells[col + 1], cells[col + 2]) : price(cells[col + 1]),
              bound: hasTier ? lowerBound(cells[col - 1]) : null,
            },
          ],
        };
      }
      // anything else (footers, unmatched scopes, shifted columns) just closed
      // the current model above and is skipped — count/anchor catch real loss
    }
    flush();
  }

  // Fail closed: wrong table signature, missing anchor, or too few rows all
  // mean the page layout changed — never write a gutted snapshot.
  if (matched === 0) throw new Error("Qwen pricing: chat-pricing table signature not found");
  const count = Object.keys(out).length;
  if (count === 0) throw new Error("Qwen pricing: no International qwen rows parsed");
  if (!out[ANCHOR]) throw new Error(`Qwen pricing: anchor model ${ANCHOR} missing`);
  if (count < MIN_MODELS) throw new Error(`Qwen pricing: only ${count} models (<${MIN_MODELS}) — layout drift?`);
  for (const [id, m] of Object.entries(out)) {
    const f = m.entry.pricing.flat;
    const legs = f.tier ? [f.tier.low, f.tier.high] : [f];
    for (const leg of legs) {
      // Both legs must be real money. output >= input is NOT required: the
      // official page has legit models below parity (qwen3-omni-30b-a3b-
      // captioner $3.81 in / $3.06 out) — fail closed on zeros only.
      if (!(leg.input > 0 && leg.output > 0)) {
        throw new Error(`Qwen pricing: insane prices for ${id}`);
      }
    }
  }
  return out;
}

export function snapshotFromPage(html, capturedAt, { source = QWEN_SOURCE } = {}) {
  return { capturedAt: capturedAt || new Date().toISOString(), source, models: parsePricingModels(html) };
}
