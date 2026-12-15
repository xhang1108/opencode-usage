// tools/tests/data-safety.test.mjs
// Data-safety invariants for the background record stores (plan §13).
//
// background.js is an MV3 service worker: it has no exports and registers its
// listeners on import. So this is deliberately NOT a pure-module test — we
// install a minimal chrome/fetch stub, load the real background.js AS IT SHIPS,
// and drive the registered onMessage listener exactly as the extension would.
// There is no other way to assert the import path never loses stored records.
//
// What is locked here (the §13.3 trap): the record stores must survive a
// snapshot refactor untouched. Only `cachedData` (a derived cache) may change or
// disappear; `cachedMeta` and `localImportMeta` are still expected to be written.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { normalizeRecord } from "../../extension/shared/canonical.js";

const KEY_LOCAL = "localImportData";
const KEY_VENDOR = "opencodeImportData";
const KEY_LOCAL_META = "localImportMeta";
const KEY_CACHED = "cachedData";

// --- minimal chrome stub -----------------------------------------------------
// storage.local supports both the awaited and the callback form background.js
// uses; every other API is a tolerant no-op so the module's top-level wiring
// (alarms, update check, registry fetch) settles without touching the network.
function createChromeStub(registry) {
  const store = new Map();
  const writes = [];
  const listeners = { message: [], alarm: [], installed: [], startup: [], changed: [] };

  const read = (keys) => {
    if (keys == null) return Object.fromEntries(store);
    const list = Array.isArray(keys) ? keys : [keys];
    const out = {};
    for (const k of list) if (store.has(k)) out[k] = store.get(k);
    return out;
  };

  const local = {
    get(keys, cb) {
      const result = read(keys);
      if (typeof cb === "function") { cb(result); return undefined; }
      return Promise.resolve(result);
    },
    set(patch, cb) {
      writes.push(Object.keys(patch || {}));
      for (const [k, v] of Object.entries(patch || {})) {
        const oldValue = store.get(k);
        store.set(k, v);
        for (const fn of listeners.changed) fn({ [k]: { oldValue, newValue: v } }, "local");
      }
      if (typeof cb === "function") cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) store.delete(k);
      if (typeof cb === "function") cb();
      return Promise.resolve();
    },
  };

  const noop = () => {};
  const chrome = {
    runtime: {
      id: "test",
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) },
      onStartup: { addListener: (fn) => listeners.startup.push(fn) },
      getURL: (p) => `chrome-extension://test/${p}`,
      getManifest: () => ({ version: "0.0.0-test" }),
    },
    storage: { local, onChanged: { addListener: (fn) => listeners.changed.push(fn) } },
    alarms: { clear: async () => true, create: noop, onAlarm: { addListener: (fn) => listeners.alarm.push(fn) } },
    action: { setBadgeText: noop, setBadgeBackgroundColor: noop },
    notifications: { create: noop },
    tabs: {
      query: async () => [],
      create: async () => ({ id: 1, url: "" }),
      get: async () => ({ id: 1, url: "" }),
      update: async () => {},
      remove: noop,
      sendMessage: async () => ({ ok: false }),
    },
    scripting: {
      executeScript: async () => {},
      getRegisteredContentScripts: async () => [],
      updateContentScripts: async () => {},
      registerContentScripts: async () => {},
      unregisterContentScripts: async () => {},
    },
    permissions: { contains: async () => true },
  };

  const fetchStub = async (url) => {
    const u = String(url);
    if (registry && u.includes("vendors.json")) {
      return { ok: true, status: 200, async json() { return registry; }, async text() { return JSON.stringify(registry); } };
    }
    return { ok: false, status: 404, async json() { return null; }, async text() { return ""; } };
  };

  return { chrome, fetch: fetchStub, store, listeners, writes };
}

const REGISTRY = {
  vendors: [
    {
      source: "opencode",
      label: "Opencode",
      crawl: true,
      crawlScript: "vendors/opencode/api.js",
      crawlHome: "https://opencode.ai/console",
      crawlDefaultDays: 0,
      defaultEnabled: true,
    },
  ],
};

let stub;
let send;

before(async () => {
  stub = createChromeStub(REGISTRY);
  globalThis.chrome = stub.chrome;
  globalThis.fetch = stub.fetch;
  await import("../../extension/background.js");
  // Let background.js's top-level async wiring (schema migration, registry
  // fetch) settle before the first message.
  await new Promise((r) => setTimeout(r, 0));
  const listener = stub.listeners.message[0];
  assert.equal(typeof listener, "function", "background.js must register an onMessage listener");
  send = (msg, sender = { id: "test", url: "chrome-extension://test/dashboard/dashboard.html" }) =>
    new Promise((resolve, reject) => {
      try {
        listener(msg, sender, resolve);
      } catch (e) {
        reject(e);
      }
    });
});

beforeEach(() => {
  stub.store.clear();
  stub.writes.length = 0;
});

// --- helpers ----------------------------------------------------------------
const parse = (json) => JSON.parse(json);
const keysOf = (json) => Object.keys(parse(json)).sort();

function record(id, model, extra = {}) {
  return normalizeRecord({
    id,
    source: "opencode",
    model,
    time: "2026-06-01T10:00:00.000Z",
    workspaceID: "wrk_a",
    input: 100,
    ...extra,
  });
}

// --- tests ------------------------------------------------------------------
test("import-local-data preserves existing local and vendor records", async () => {
  stub.store.set(KEY_LOCAL, JSON.stringify({ msg_existing: record("msg_existing", "m-a", { input: 111 }) }));
  stub.store.set(KEY_VENDOR, JSON.stringify({ "opencode:vendor-1": record("opencode:vendor-1", "m-b", { input: 222 }) }));
  stub.store.set(KEY_LOCAL_META, { count: 1, updatedAt: 1 });

  const res = await send({
    type: "import-local-data",
    data: JSON.stringify({ msg_new: record("msg_new", "m-c", { input: 333 }) }),
  });

  assert.equal(res.ok, true, JSON.stringify(res));

  const local = parse(stub.store.get(KEY_LOCAL));
  assert.deepEqual(Object.keys(local).sort(), ["msg_existing", "msg_new"]);
  assert.equal(local.msg_existing.input, 111, "pre-existing local record must survive");
  assert.equal(local.msg_new.input, 333);

  const vendor = parse(stub.store.get(KEY_VENDOR));
  assert.deepEqual(Object.keys(vendor), ["opencode:vendor-1"], "vendor store must be untouched by a local import");
  assert.equal(vendor["opencode:vendor-1"].input, 222);

  const meta = stub.store.get(KEY_LOCAL_META);
  assert.equal(meta.count, Object.keys(local).length, "localImportMeta.count must match the store");
});

test("re-importing the same payload is idempotent (byte-stable records)", async () => {
  const payload = JSON.stringify({ msg_new: record("msg_new", "m-c", { input: 333 }) });

  const first = await send({ type: "import-local-data", data: payload });
  assert.equal(first.ok, true, JSON.stringify(first));
  const afterFirst = stub.store.get(KEY_LOCAL);

  const second = await send({ type: "import-local-data", data: payload });
  assert.equal(second.ok, true, JSON.stringify(second));

  assert.equal(stub.store.get(KEY_LOCAL), afterFirst, "a repeat import must not rewrite the record store");
  assert.equal(second.newRecords, 0, "no new records on the second import");
});

test("cachedData is a derived cache: its absence after import must not lose records", async () => {
  const res = await send({
    type: "import-local-data",
    data: JSON.stringify({ msg_new: record("msg_new", "m-c", { input: 333 }) }),
  });
  assert.equal(res.ok, true, JSON.stringify(res));

  // The record store is the source of truth and must exist.
  assert.ok(stub.store.has(KEY_LOCAL), "localImportData must be written");
  assert.deepEqual(keysOf(stub.store.get(KEY_LOCAL)), ["msg_new"]);

  // `cachedData` is optional by design — assert only that its presence/absence
  // does not remove any record store. (Before §5.2 it is written; after §5.2 it
  // may be absent. The test must pass in both worlds.)
  if (stub.store.has(KEY_CACHED)) {
    assert.equal(typeof stub.store.get(KEY_CACHED), "string", "cachedData is a JSON string when present");
  }
  assert.ok(stub.store.has(KEY_LOCAL_META), "localImportMeta must still be written");
});

test("vendor-crawl-data preserves existing vendor records (union, not replace)", async () => {
  stub.store.set(KEY_VENDOR, JSON.stringify({ "opencode:vendor-1": record("opencode:vendor-1", "m-b", { input: 222 }) }));

  const res = await send({
    type: "vendor-crawl-data",
    source: "opencode",
    records: [record("opencode:vendor-2", "m-d", { input: 444 })],
  });

  assert.equal(res.ok, true, JSON.stringify(res));
  const vendor = parse(stub.store.get(KEY_VENDOR));
  assert.deepEqual(Object.keys(vendor).sort(), ["opencode:vendor-1", "opencode:vendor-2"]);
  assert.equal(vendor["opencode:vendor-1"].input, 222, "pre-existing vendor record must survive");
  assert.equal(vendor["opencode:vendor-2"].input, 444);
});

test("open-dashboard reports a count, has no fromCache, and writes no cachedData", async () => {
  stub.store.set("cachedMeta", { count: 7, lastRecord: null, updatedAt: 1 });

  const res = await send({ type: "open-dashboard" });

  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(Object.prototype.hasOwnProperty.call(res, "fromCache"), false, "fromCache is retired (§5.3.1)");
  assert.equal(res.count, 7, "count comes from cachedMeta");
  assert.equal(
    stub.writes.some((keys) => keys.includes(KEY_CACHED)),
    false,
    "opening the dashboard must not rewrite the merged snapshot"
  );
});

test("import writes cachedMeta but no longer persists cachedData", async () => {
  const res = await send({
    type: "import-local-data",
    data: JSON.stringify({ msg_new: record("msg_new", "m-c", { input: 333 }) }),
  });

  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(stub.writes.some((keys) => keys.includes("cachedMeta")), "cachedMeta must still be refreshed");
  assert.ok(stub.writes.some((keys) => keys.includes(KEY_LOCAL_META)), "localImportMeta must still be written");
  assert.equal(
    stub.writes.some((keys) => keys.includes(KEY_CACHED)),
    false,
    "the merged snapshot must no longer be persisted"
  );
});

test("dashboard data is served in chunks that reassemble losslessly", async () => {
  const local = {};
  for (let i = 0; i < 40; i++) {
    local[`msg_${i}`] = record(`msg_${i}`, `m-${i}`, { input: i + 1, time: `2026-06-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z` });
  }
  stub.store.set(KEY_LOCAL, JSON.stringify(local));

  const chunks = [];
  let offset = 0;
  let transferId = null;
  let last = null;
  for (let guard = 0; guard < 500; guard++) {
    const res = await send({ type: "get-dashboard-data", chunked: true, offset, transferId, size: 97 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.offset, offset);
    if (transferId == null) transferId = res.transferId;
    else assert.equal(res.transferId, transferId, "one transfer keeps one snapshot");
    assert.ok(res.data.length <= 97, "each chunk must stay at the requested size");
    chunks.push(res.data);
    last = res;
    offset = res.nextOffset;
    if (res.done) break;
  }

  const joined = chunks.join("");
  assert.equal(last.done, true, "the last response must mark the transfer done");
  assert.equal(offset, joined.length);
  assert.equal(last.total, joined.length);
  assert.equal(last.count, 40);
  assert.equal(Object.keys(JSON.parse(joined)).length, 40, "no record may be lost between chunks");
  assert.equal(
    stub.writes.some((keys) => keys.includes(KEY_CACHED)),
    false,
    "chunked transfer must not persist cachedData"
  );
});

test("sharded reads merge legacy and shards with shards winning", async () => {
  stub.store.set(KEY_VENDOR, JSON.stringify({
    "opencode:old": record("opencode:old", "m-a", { input: 1 }),
    "opencode:both": record("opencode:both", "m-a", { input: 1 }),
  }));
  stub.store.set("opencodeImportData_2026-06_0000", JSON.stringify({
    "opencode:both": record("opencode:both", "m-a", { input: 2 }),
    "opencode:new": record("opencode:new", "m-a", { input: 3 }),
  }));
  stub.store.set("opencodeImportDataShards", { shards: ["opencodeImportData_2026-06_0000"], updatedAt: 1 });

  const res = await send({ type: "get-database" });
  assert.equal(res.ok, true, JSON.stringify(res));
  const vendor = res.stores.find((s) => s.key === "vendor:opencode");
  assert.equal(vendor.count, 3, "legacy + shard records merge");
  const both = vendor.rows.find((r) => r.id === "opencode:both");
  assert.equal(both.input, 2, "shard copy wins on id overlap");
});

test("oversized vendor store shards on write and drops the monolith", async () => {
  const big = {};
  for (let i = 0; i < 16000; i++) big[`opencode:r${i}`] = record(`opencode:r${i}`, "m-a", { input: i });
  stub.store.set(KEY_VENDOR, JSON.stringify(big));

  const res = await send({ type: "vendor-crawl-data", source: "opencode", records: [record("opencode:fresh", "m-a")] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.count, 16001);

  assert.equal(stub.store.has(KEY_VENDOR), false, "legacy monolith must go once shards are durable");
  const meta = stub.store.get("opencodeImportDataShards");
  assert.ok(meta && Array.isArray(meta.shards) && meta.shards.length > 1, "one big key becomes many shards");
  for (const k of meta.shards) {
    assert.ok(stub.store.get(k).length <= 3 * 1024 * 1024, `${k} must stay under the shard budget`);
  }
  const db = await send({ type: "get-database" });
  assert.equal(db.stores.find((s) => s.key === "vendor:opencode").count, 16001);
});

test("concurrent dashboard transfers do not interleave", async () => {
  const local = {};
  for (let i = 0; i < 40; i++) local[`msg_${i}`] = record(`msg_${i}`, `m-${i}`, { input: i + 1 });
  stub.store.set(KEY_LOCAL, JSON.stringify(local));

  const a0 = await send({ type: "get-dashboard-data", chunked: true, offset: 0, size: 500 });
  const b0 = await send({ type: "get-dashboard-data", chunked: true, offset: 0, size: 500 });
  assert.equal(a0.done, false, "size 500 must force multiple chunks");
  assert.notEqual(a0.transferId, b0.transferId, "each transfer gets its own snapshot");
  const a1 = await send({ type: "get-dashboard-data", chunked: true, offset: a0.nextOffset, transferId: a0.transferId, size: 500 });
  assert.equal(a1.transferId, a0.transferId);
  assert.equal(a0.total, a1.total, "a transfer keeps one generation");
});

test("a __proto__ record id stays a plain key", async () => {
  const res = await send({
    type: "vendor-crawl-data",
    source: "opencode",
    records: [{ id: "__proto__", source: "opencode", model: "m-a", time: "2026-06-01T10:00:00.000Z" }],
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  const db = await send({ type: "get-database" });
  const vendor = db.stores.find((s) => s.key === "vendor:opencode");
  assert.ok(vendor.rows.some((r) => r.id === "__proto__"), "the record must be listed, not swallowed by the prototype");
});

test("a content-script sender cannot clear or import data", async () => {
  stub.store.set(KEY_LOCAL, JSON.stringify({ msg_existing: record("msg_existing", "m-a") }));
  const pageSender = { id: "test", url: "https://opencode.ai/console", tab: { id: 1, url: "https://opencode.ai/console" } };
  const clear = await send({ type: "clear-local-data" }, pageSender);
  assert.equal(clear.ok, false);
  assert.equal(clear.error, "forbidden");
  assert.ok(stub.store.get(KEY_LOCAL), "the local store must survive a forged clear");
});

test("crawl data from a page outside the vendor origin is rejected", async () => {
  const evil = { id: "test", url: "https://evil.example/", tab: { id: 1, url: "https://evil.example/" } };
  const res = await send(
    {
      type: "vendor-crawl-data",
      source: "opencode",
      records: [{ id: "forged", source: "opencode", model: "m-a", time: "2026-06-01T10:00:00.000Z" }],
    },
    evil,
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /forbidden source/);
});

test("MEC-A01: groq-read-jwt requires a Groq sender", async () => {
  const evil = { id: "test", url: "https://evil.example/", tab: { id: 1, url: "https://evil.example/" } };
  const bad = await send({ type: "groq-read-jwt" }, evil);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /forbidden/);

  const groq = { id: "test", url: "https://console.groq.com/settings", tab: { id: 2, url: "https://console.groq.com/settings" } };
  const good = await send({ type: "groq-read-jwt" }, groq);
  assert.equal(good.ok, true, JSON.stringify(good));
});

test("MEC-A23: an unknown message type gets the standard error response", async () => {
  const res = await send({ type: "definitely-unknown-type" });
  assert.equal(res.ok, false);
  assert.match(res.error, /unknown message type/);
});

test("MEC-A22: a rejecting badge promise does not break message handling", async () => {
  const origSetText = stub.chrome.action.setBadgeText;
  stub.chrome.action.setBadgeText = async () => { throw new Error("badge unavailable"); };
  try {
    const sender = { id: "test", url: "https://opencode.ai/console", tab: { id: 1, url: "https://opencode.ai/console" } };
    const res = await send({ type: "crawl-start", workspace: "w" }, sender);
    assert.equal(res.ok, true, JSON.stringify(res));
  } finally {
    stub.chrome.action.setBadgeText = origSetText;
  }
});

test("MEC-A03: concurrent crawl batches for one source do not lose updates", async () => {
  const vendorSender = {
    id: "test",
    url: "https://opencode.ai/console",
    tab: { id: 1, url: "https://opencode.ai/console" },
  };
  const p1 = send({ type: "vendor-crawl-data", source: "opencode", records: [record("opencode:a1", "m-a")] }, vendorSender);
  const p2 = send({ type: "vendor-crawl-data", source: "opencode", records: [record("opencode:a2", "m-a")] }, vendorSender);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r2.ok, true, JSON.stringify(r2));

  const db = await send({ type: "get-database" });
  const vendor = db.stores.find((s) => s.key === "vendor:opencode");
  const ids = vendor.rows.map((r) => r.id);
  assert.ok(ids.includes("opencode:a1"), "first concurrent batch must survive");
  assert.ok(ids.includes("opencode:a2"), "second concurrent batch must survive");
});

test("MEC-A02: auto-sync tab id persists in storage and is removed on completion", async () => {
  stub.store.set("autoSyncEnabled", true);
  const removed = [];
  const origCreate = stub.chrome.tabs.create;
  const origGet = stub.chrome.tabs.get;
  const origRemove = stub.chrome.tabs.remove;
  const origSendMessage = stub.chrome.tabs.sendMessage;
  let crawlStarted = false;
  stub.chrome.tabs.create = async () => ({ id: 41, url: "https://opencode.ai/console" });
  stub.chrome.tabs.get = async () => ({ id: 41, url: "https://opencode.ai/console/org_x" });
  stub.chrome.tabs.remove = (id) => { removed.push(id); };
  stub.chrome.tabs.sendMessage = async () => { crawlStarted = true; return { ok: true }; };
  try {
    await Promise.allSettled(stub.listeners.alarm.map((fn) => fn({ name: "auto-sync" })));
    for (let i = 0; i < 200 && stub.store.get("autoSyncTabId") !== 41; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(stub.store.get("autoSyncTabId"), 41, "tab id must be persisted, not only in service-worker memory");

    await send({ type: "vendor-crawl-done", source: "opencode", newRecords: 0 });
    for (let i = 0; i < 100 && !removed.includes(41); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(removed.includes(41), "completion must close the persisted auto-sync tab");
    assert.equal(stub.store.get("autoSyncTabId"), undefined, "persisted tab id is cleared on close");
    // Let runAutoSync's redirect-wait loop finish (it ends by messaging the
    // tab) before restoring tabs.get — restoring early would strand the loop
    // polling a stub tab that never reaches a Console URL.
    for (let i = 0; i < 200 && !crawlStarted; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(crawlStarted, "auto-sync should message the opened tab");
  } finally {
    stub.chrome.tabs.create = origCreate;
    stub.chrome.tabs.get = origGet;
    stub.chrome.tabs.remove = origRemove;
    stub.chrome.tabs.sendMessage = origSendMessage;
  }
});

test("an extension page opened in a tab can still read the database", async () => {
  stub.store.set(KEY_LOCAL, JSON.stringify({ msg_existing: record("msg_existing", "m-a") }));
  const pageSender = {
    id: "test",
    url: "chrome-extension://test/dashboard/dashboard.html",
    tab: { id: 1, url: "chrome-extension://test/dashboard/dashboard.html" },
  };

  const res = await send({ type: "get-database" }, pageSender);

  assert.notEqual(res.error, "forbidden", "a sender with sender.tab must not be rejected (S2)");
  assert.equal(res.ok, true, JSON.stringify(res));
  const local = res.stores.find((s) => s.key === "local");
  assert.equal(local.count, 1, "the local store must be readable from an extension-page tab");
});

test("a vendor content script can write crawl data", async () => {
  const vendorSender = {
    id: "test",
    url: "https://opencode.ai/console",
    tab: { id: 1, url: "https://opencode.ai/console" },
  };

  const res = await send({ type: "vendor-crawl-data", source: "opencode", records: [] }, vendorSender);

  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.stored, 0, "an empty batch stores nothing but is accepted");
});

test("MEC-A04: vendor-crawl-done requires its vendor sender and numeric counts", async () => {
  const evil = { id: "test", url: "https://evil.example/", tab: { id: 1, url: "https://evil.example/" } };
  const forged = await send({ type: "vendor-crawl-done", source: "opencode", newRecords: 99 }, evil);
  assert.equal(forged.ok, false);
  assert.match(forged.error, /forbidden source/);
  assert.equal(stub.store.get("crawlState"), undefined, "a forged done must not write crawl state");

  const vendorSender = {
    id: "test",
    url: "https://opencode.ai/console",
    tab: { id: 1, url: "https://opencode.ai/console" },
  };
  const badCount = await send({ type: "vendor-crawl-done", source: "opencode", newRecords: "oops" }, vendorSender);
  assert.equal(badCount.ok, false);
  assert.match(badCount.error, /invalid newRecords/);
});

test("vendor-crawl-done with failures records a partial warning", async () => {
  const vendorSender = {
    id: "test",
    url: "https://opencode.ai/console",
    tab: { id: 1, url: "https://opencode.ai/console" },
  };
  // A stored record keeps count > 0 so the warning is the partial-data branch,
  // not the "returned no records" one.
  const write = await send(
    { type: "vendor-crawl-data", source: "opencode", records: [record("opencode:partial", "m-a")] },
    vendorSender,
  );
  assert.equal(write.ok, true, JSON.stringify(write));

  const res = await send(
    { type: "vendor-crawl-done", source: "opencode", newRecords: 1, failures: 1 },
    vendorSender,
  );
  assert.equal(res.ok, true, JSON.stringify(res));

  const state = stub.store.get("crawlState");
  assert.ok(state, "crawlState must be written");
  assert.equal(state.warning, true, "failures must raise the warning flag");
  assert.match(state.message, /partial/, "the message must call the data partial");
});

// NOTE (open decision, §5.4): background.js does NOT canonically normalize on
// read or write — only the vendor mappers / backup parser upstream do. The
// page-side normalize loop (§5.4 / Step 3) is therefore the ONLY reader-side
// guarantee, not redundant. Whether to move that guarantee to this boundary is
// pending confirmation; see the TDD plan Step 3.

