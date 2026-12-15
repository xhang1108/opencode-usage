// extension/shared/zip.js
// Minimal ZIP reader (central directory + DEFLATE) so exports (DeepSeek ZIP,
// MiMo XLSX) are decompressed inside the extension (D17) without a library.
// Reads stored (method 0) and deflate-raw (method 8) entries. No Zip64, no
// encryption. CRC-32 from the central directory IS verified per entry
// (MEC-B10): damaged content must never be treated as the real payload.

import { crc32 } from "./zip-write.js";

// Hard limits so a malicious / accidental zip bomb cannot freeze or OOM the
// dashboard. `maxEntryBytes` bounds one inflated entry, `maxTotalBytes` the
// whole archive; both are checked WHILE decompressing, not after.
export const ZIP_LIMITS = {
  maxEntries: 10000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
};

export async function unzip(arrayBuffer, limits = ZIP_LIMITS) {
  const lim = { ...ZIP_LIMITS, ...(limits || {}) };
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  const eocd = findEOCD(view);
  if (eocd < 0) throw new Error("Not a ZIP file (no end-of-central-directory)");

  const total = view.getUint16(eocd + 10, true);
  if (total > lim.maxEntries) throw new Error(`ZIP has too many entries (${total} > ${lim.maxEntries})`);
  let offset = view.getUint32(eocd + 16, true);
  const files = Object.create(null);
  let totalBytes = 0;

  for (let i = 0; i < total; i++) {
    // MEC-B11: a short/corrupt central directory is an error, never a silent
    // partial result — returning half the files looks like a complete backup.
    if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error(`corrupt ZIP central directory at entry ${i}`);
    }
    const method = view.getUint16(offset + 10, true);
    const expectedCrc = view.getUint32(offset + 16, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    if (offset + 46 + nameLen + extraLen + commentLen > view.byteLength) {
      throw new Error(`truncated ZIP central directory at entry ${i}`);
    }
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if (compSize > lim.maxEntryBytes) throw new Error(`ZIP entry too large: ${name}`);
    if (localOffset + 30 > view.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`corrupt ZIP local header for entry: ${name}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) throw new Error(`truncated ZIP entry: ${name}`);
    const compressed = bytes.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) data = compressed.slice();
    else if (method === 8) data = await inflateRaw(compressed, lim.maxEntryBytes);
    else throw new Error(`Unsupported ZIP compression method: ${method}`);
    // MEC-B10: verify CRC-32 against the central directory value.
    if (crc32(data) !== expectedCrc) throw new Error(`ZIP entry CRC mismatch: ${name}`);
    files[name] = data;
    totalBytes += data.length;
    if (totalBytes > lim.maxTotalBytes) throw new Error(`ZIP inflates to more than ${lim.maxTotalBytes} bytes`);
  }
  return files;
}

function findEOCD(view) {
  const min = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let i = view.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  return -1;
}

async function inflateRaw(u8, maxBytes) {
  const stream = new Response(u8).body.pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks = [];
  let len = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    len += value.length;
    if (maxBytes && len > maxBytes) {
      await reader.cancel();
      throw new Error(`ZIP entry inflates past ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(len);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export function decodeText(u8) {
  return new TextDecoder("utf-8").decode(u8);
}

// Convenience for text entries (e.g. amount-*.csv).
export async function unzipText(arrayBuffer) {
  const files = await unzip(arrayBuffer);
  const out = {};
  for (const [name, bytes] of Object.entries(files)) out[name] = decodeText(bytes);
  return out;
}
