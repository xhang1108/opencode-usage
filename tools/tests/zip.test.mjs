import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";

import { unzip, unzipText, decodeText } from "../../extension/shared/zip.js";
import { crc32 } from "../../extension/shared/zip-write.js";

// Build a minimal ZIP in-memory (real CRCs written; the reader verifies them).
function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const raw = Buffer.from(f.data);
    const method = f.store ? 0 : 8;
    const comp = f.store ? raw : zlib.deflateRawSync(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(raw), 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc32(raw), 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += lh.length + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cdBuf, eocd]);
}

test("unzip reads stored (method 0) and deflated (method 8) entries", async () => {
  const buf = makeZip([
    { name: "stored.txt", data: "hello", store: true },
    { name: "amount-1.csv", data: "a,b\n1,2\n" },
  ]);
  const files = await unzip(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  assert.equal(decodeText(files["stored.txt"]), "hello");
  assert.equal(decodeText(files["amount-1.csv"]), "a,b\n1,2\n");
});

test("unzipText returns decoded text entries and skips directories", async () => {
  const buf = makeZip([
    { name: "dir/", data: "", store: true },
    { name: "dir/x.csv", data: "ok", store: true },
  ]);
  const files = await unzipText(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  assert.deepEqual(Object.keys(files), ["dir/x.csv"]);
  assert.equal(files["dir/x.csv"], "ok");
});

test("unzip rejects non-ZIP input", async () => {
  await assert.rejects(() => unzip(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer));
});

test("unzip refuses an entry that inflates past the size limit", async () => {
  const buf = makeZip([{ name: "bomb.csv", data: "a".repeat(4096) }]);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  await assert.rejects(() => unzip(ab, { maxEntryBytes: 1024 }), /inflates past|too large/);
});

test("unzip rejects an archive with too many entries", async () => {
  const buf = makeZip([
    { name: "a.csv", data: "a", store: true },
    { name: "b.csv", data: "b", store: true },
    { name: "c.csv", data: "c", store: true },
  ]);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  await assert.rejects(() => unzip(ab, { maxEntries: 2 }), /too many entries/);
});

test("unzip rejects an archive that inflates past the total limit", async () => {
  const buf = makeZip([
    { name: "a.csv", data: "a".repeat(80), store: true },
    { name: "b.csv", data: "b".repeat(80), store: true },
  ]);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  await assert.rejects(() => unzip(ab, { maxTotalBytes: 100 }), /inflates to more/);
});

test("unzip rejects a truncated entry", async () => {
  const buf = makeZip([{ name: "x.csv", data: "hello", store: true }]);
  // Point the central-directory compSize past the end of the buffer. The local
  // header is ignored for sizing by the reader, so this reliably truncates.
  const eocd = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocd), 0x06054b50, "EOCD signature");
  const cd = buf.readUInt32LE(eocd + 16);
  assert.equal(buf.readUInt32LE(cd), 0x02014b50, "central directory signature");
  buf.writeUInt32LE(buf.length, cd + 20);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  await assert.rejects(() => unzip(ab), /truncated ZIP entry/);
});

test("zipWrite round-trips through unzip with byte-identical entries", async () => {
  const { zipWrite, crc32 } = await import("../../extension/shared/zip-write.js");
  const enc = new TextEncoder();
  const payload = "a,b\n1,2\n".repeat(500);
  const packed = zipWrite([
    { name: "opencode-usage_settings_2026-09-16_08-05.json", data: enc.encode('{"a":1}') },
    { name: "records-part-001.csv", data: enc.encode(payload) },
    { name: "空.csv", data: new Uint8Array(0) },
  ]);
  const files = await unzip(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength));
  assert.deepEqual(Object.keys(files).sort(), [
    "opencode-usage_settings_2026-09-16_08-05.json",
    "records-part-001.csv",
    "空.csv",
  ]);
  assert.equal(decodeText(files["records-part-001.csv"]), payload);
  assert.equal(files["空.csv"].length, 0);
  assert.equal(crc32(enc.encode(payload)), crc32(files["records-part-001.csv"]));
});

test("zipWrite output opens in a strict reader (valid CRC + sizes)", async () => {
  const { zipWrite } = await import("../../extension/shared/zip-write.js");
  const packed = zipWrite([{ name: "x.csv", data: new TextEncoder().encode("h\n1\n") }]);
  // Our own reader skips CRC, so check the headers carry real values instead.
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50, "local header signature");
  assert.notEqual(view.getUint32(14, true), 0, "CRC must be real, not zero");
  assert.ok(view.getUint32(18, true) > 0, "compressed size must be real");
});

test("MEC-B10: unzip rejects a stored entry whose bytes fail CRC", async () => {
  const buf = makeZip([{ name: "x.csv", data: "hello", store: true }]);
  const at = buf.indexOf("hello");
  assert.ok(at > 0);
  buf.writeUInt8(0x48, at); // 'h' -> 'H': content no longer matches central CRC
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  await assert.rejects(() => unzip(ab), /CRC mismatch/);
});

test("MEC-B11: unzip rejects a corrupt central directory instead of returning partial files", async () => {
  const buf = makeZip([
    { name: "a.csv", data: "a", store: true },
    { name: "b.csv", data: "b", store: true },
  ]);
  const cdAt = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(cdAt > 0);
  buf.writeUInt8(0x09, cdAt + 3); // break the central-directory signature
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  await assert.rejects(() => unzip(ab), /central directory/);
});

test("crc32 matches the standard known answer", async () => {
  const { crc32 } = await import("../../extension/shared/zip-write.js");
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});
