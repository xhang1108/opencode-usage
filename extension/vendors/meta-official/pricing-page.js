// extension/vendors/meta-official/pricing-page.js
// Parse Meta's official Model API pricing (markdown).
// Pure (P9).
//
// Source: https://dev.meta.ai/docs/pricing-rate-limits.md
//
// Layout: one subsection per model family, each with a markdown table.
//   ### Muse Wonder   -> flat Standard price (muse-wonder-1.0)
//   ### Muse Spark    -> Standard column (optionally with a Contributor column;
//                        Contributor variants left Model API on 2026-12-16)
//   ### Muse Ember    -> ember 1.1 flat; ember 1.0 tiered (<=200K / >200K)
//
// Only token-priced reasoning models are emitted. Image/voice/SAM are skipped.

export const META_SOURCE = "meta-official";
export const META_URL = "https://dev.meta.ai/docs/pricing-rate-limits.md";

const MIN_MODELS = 7; // 7 ids after the 2026-12-16 Contributor removal
const ANCHOR = "muse-ember-1.1";

function money(cell) {
  const text = String(cell || "").replace(/~~[^~]*~~/g, " ");
  const m = /\$\s*([0-9]+(?:\.[0-9]+)?)/.exec(text);
  return m ? Number(m[1]) : 0;
}

// Split a markdown document into sections keyed by "### " headings.
function section(md, heading) {
  const start = md.indexOf(heading);
  if (start === -1) return "";
  const rest = md.slice(start);
  const end = rest.indexOf("\n### ", heading.length);
  return end === -1 ? rest : rest.slice(0, end);
}

// Collect consecutive markdown tables inside a section.
function tables(sec) {
  const out = [];
  let cur = null;
  for (const raw of sec.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      cur = null;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.every((c) => c === "" || /^:?-{1,}:?$/.test(c))) continue;
    if (!cur) {
      cur = { header: cells, rows: [] };
      out.push(cur);
    } else {
      cur.rows.push(cells);
    }
  }
  return out;
}

function rowsMap(t) {
  const m = {};
  for (const cells of t.rows) {
    const key = String(cells[0] || "").replace(/\*\*/g, "").trim().toLowerCase();
    m[key] = cells;
  }
  return m;
}

function colIndex(header, re) {
  return header.findIndex((c) => re.test(c));
}

export function parsePricingModels(md) {
  const text = String(md || "");
  const models = {};

  // --- Muse Wonder ---
  const wonderSec = section(text, "### Muse Wonder");
  const wonderIdMatch = wonderSec.match(/Model:\s*`([^`]+)`/);
  const wonderId = wonderIdMatch ? wonderIdMatch[1] : "muse-wonder-1.0";
  const wonderTables = tables(wonderSec);
  if (wonderTables.length) {
    const t = wonderTables[0];
    const stdCol = colIndex(t.header, /standard/i);
    const rm = rowsMap(t);
    const cached = stdCol >= 0 ? money((rm["cached input"] || [])[stdCol]) : 0;
    const input = stdCol >= 0 ? money((rm["input"] || [])[stdCol]) : 0;
    const output = stdCol >= 0 ? money((rm["output"] || [])[stdCol]) : 0;
    if (input > 0 && output > 0) {
      models[wonderId] = {
        label: wonderId,
        entry: { pricing: { flat: { input, output, cacheRead: cached, cacheWrite: 0 } } },
      };
    }
  }

  // --- Muse Spark ---
  const sparkSec = section(text, "### Muse Spark");
  const stdIds = [...sparkSec.matchAll(/`muse-spark-[\d.]+`/g)]
    .map((m) => m[0].replace(/`/g, ""))
    .filter((id, i, a) => a.indexOf(id) === i && !/contributor/.test(id));
  const contribIds = [...sparkSec.matchAll(/`muse-spark-[\d.]+-contributor`/g)]
    .map((m) => m[0].replace(/`/g, ""))
    .filter((id, i, a) => a.indexOf(id) === i);
  const sparkTables = tables(sparkSec);
  // Prefer the table with contributor + standard columns; fall back to the
  // Standard-only table once Meta drops the Contributor variants.
  const sparkTable =
    sparkTables.find((t) => t.header.some((c) => /contributor/i.test(c)) && t.header.some((c) => /standard/i.test(c))) ||
    sparkTables.find((t) => t.header.some((c) => /standard/i.test(c)));
  if (sparkTable) {
    const contribCol = colIndex(sparkTable.header, /contributor/i);
    const stdCol = colIndex(sparkTable.header, /standard/i);
    const rm = rowsMap(sparkTable);
    const stdCached = money((rm["cached input"] || [])[stdCol]);
    const stdInput = money((rm["input"] || [])[stdCol]);
    const stdOutput = money((rm["output"] || [])[stdCol]);
    if (stdInput > 0 && stdOutput > 0) {
      for (const id of stdIds) {
        models[id] = {
          label: id,
          entry: { pricing: { flat: { input: stdInput, output: stdOutput, cacheRead: stdCached, cacheWrite: 0 } } },
        };
      }
    }
    if (contribCol >= 0) {
      const contribCached = money((rm["cached input"] || [])[contribCol]);
      const contribInput = money((rm["input"] || [])[contribCol]);
      const contribOutput = money((rm["output"] || [])[contribCol]);
      if (contribInput > 0 && contribOutput > 0) {
        for (const id of contribIds) {
          models[id] = {
            label: id,
            entry: { pricing: { flat: { input: contribInput, output: contribOutput, cacheRead: contribCached, cacheWrite: 0 } } },
          };
        }
      }
    }
  }

  // --- Muse Ember ---
  const emberSec = section(text, "### Muse Ember");
  const emberTables = tables(emberSec);
  // ember 1.1: table with a single "Standard mode" column.
  // MEC-E21: the model id is read from the page's own "Model:" line (same
  // pattern as Muse Wonder above) instead of being hardcoded, so a page
  // revision that renames the flat Ember model cannot silently re-label the
  // new model's price with the old id. The anchor check below still fails
  // closed if the expected generation is truly gone.
  const ember11Table = emberTables.find((t) => t.header.some((c) => /standard/i.test(c)) && !t.header.some((c) => /up to/i.test(c)));
  const ember11IdMatch = emberSec.match(/Model:\s*`([^`]+)`/);
  const ember11Id = ember11IdMatch ? ember11IdMatch[1] : "muse-ember-1.1";
  if (ember11Table) {
    const stdCol = colIndex(ember11Table.header, /standard/i);
    const rm = rowsMap(ember11Table);
    const cached = money((rm["cached input"] || [])[stdCol]);
    const input = money((rm["input"] || [])[stdCol]);
    const output = money((rm["output"] || [])[stdCol]);
    if (input > 0 && output > 0) {
      models[ember11Id] = {
        label: ember11Id,
        entry: { pricing: { flat: { input, output, cacheRead: cached, cacheWrite: 0 } } },
      };
    }
  }
  // ember 1.0: tiered table. MEC-E21: column labels and the tier limit are
  // read from the header ("Up to 256K tokens" / "Over 256K tokens") instead
  // of hardcoding 200K, so a limit change on the page moves the tier with it.
  const ember10Table = emberTables.find((t) => t.header.some((c) => /up to/i.test(c)) && t.header.some((c) => /over/i.test(c)));
  if (ember10Table) {
    const lowCol = colIndex(ember10Table.header, /up to/i);
    const highCol = colIndex(ember10Table.header, /over/i);
    const limitMatch = /([\d.]+)\s*K/i.exec(`${ember10Table.header[lowCol] || ""} ${ember10Table.header[highCol] || ""}`);
    const tierLimit = limitMatch ? Math.round(Number(limitMatch[1]) * 1000) : 200000;
    const rm = rowsMap(ember10Table);
    const lowCached = money((rm["cached input"] || [])[lowCol]);
    const lowInput = money((rm["input"] || [])[lowCol]);
    const lowOutput = money((rm["output"] || [])[lowCol]);
    const highCached = money((rm["cached input"] || [])[highCol]);
    const highInput = money((rm["input"] || [])[highCol]);
    const highOutput = money((rm["output"] || [])[highCol]);
    if (lowInput > 0 && lowOutput > 0 && highInput > 0 && highOutput > 0) {
      const entry = {
        pricing: {
          flat: {
            tier: {
              limit: tierLimit,
              low: { input: lowInput, output: lowOutput, cacheRead: lowCached, cacheWrite: 0 },
              high: { input: highInput, output: highOutput, cacheRead: highCached, cacheWrite: 0 },
            },
          },
        },
      };
      for (const id of ["muse-ember", "muse-ember-1.0"]) {
        models[id] = { label: id, entry };
      }
    }
  }

  const count = Object.keys(models).length;
  if (count === 0) throw new Error("Meta pricing: no model rows parsed");
  if (!models[ANCHOR]) throw new Error(`Meta pricing: anchor model ${ANCHOR} missing`);
  if (count < MIN_MODELS) throw new Error(`Meta pricing: only ${count} models (<${MIN_MODELS}) - layout drift?`);

  // sanity checks
  for (const [id, m] of Object.entries(models)) {
    const flat = m.entry.pricing.flat;
    const legs = flat.tier ? [flat.tier.low, flat.tier.high] : [flat];
    if (flat.tier && !(flat.tier.limit > 0)) throw new Error(`Meta pricing: bad tier limit for ${id}`);
    for (const leg of legs) {
      if (!(leg.input >= 0 && leg.output >= 0 && leg.cacheRead >= 0)) {
        throw new Error(`Meta pricing: unexpected prices for ${id}`);
      }
    }
  }

  return models;
}

export function snapshotFromPage(md, capturedAt, { source = META_SOURCE } = {}) {
  return { capturedAt: capturedAt || new Date().toISOString(), source, models: parsePricingModels(md) };
}
