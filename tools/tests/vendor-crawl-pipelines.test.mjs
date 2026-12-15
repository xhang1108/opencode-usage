import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createClock,
  createOpfs,
  createSandbox,
  loadScript,
  makeFetch,
  readExtensionFile,
  extensionModuleUrl,
  waitFor,
} from "./helpers/browser-harness.mjs";

// Boot a vendor content script in a sandbox and expose its message listener.
function bootContent(scriptRel, { route, sendMessage = () => ({}), extra = {} } = {}) {
  const clock = createClock();
  const opfs = createOpfs(clock);
  const sent = [];
  const requests = [];
  let runtimeListener = null;

  const fetch = makeFetch((req) => { requests.push(req); return route(req); });

  const chrome = {
    runtime: {
      sendMessage: (msg) => { sent.push(msg); return Promise.resolve(sendMessage(msg)); },
      onMessage: { addListener: (fn) => { runtimeListener = fn; }, removeListener() {} },
      getURL: (p) => extensionModuleUrl(p),
      getManifest: () => ({ version: "1.0.0" }),
    },
  };

  const { context, logs } = createSandbox({
    clock,
    opfs,
    fetch,
    extra: {
      window: { location: { pathname: "/" }, addEventListener() {}, postMessage() {} },
      document: { querySelector: () => null, querySelectorAll: () => [] },
      chrome,
      URLSearchParams,
      ...extra,
    },
  });
  loadScript(context, readExtensionFile(scriptRel), scriptRel, { dynamicImport: true });

  const emitRuntime = (msg) =>
    new Promise((resolve) => {
      let answered = false;
      const ret = runtimeListener(msg, {}, (r) => { answered = true; resolve(r); });
      if (ret !== true) queueMicrotask(() => { if (!answered) resolve(ret); });
    });

  return { clock, sent, requests, logs, emitRuntime };
}

// Trigger a vendor crawl and wait for its terminal notification.
async function startVendor(b, msg = {}) {
  const started = await b.emitRuntime({ type: "start-crawl", ...msg });
  const terminal = await waitFor(() => b.sent.find((m) => m.type === "vendor-crawl-done" || m.type === "error"));
  return { started, terminal };
}

// ================================================================= DeepSeek
const DS_SEC = Date.UTC(2026, 8, 14, 16, 0, 0) / 1000; // +08 midnight of 2026-09-15
const DS_DAY = 86400;

function deepseekRoute({ failScan429 = 0, hourlyStatus = 200 } = {}) {
  let scanCalls = 0;
  const series = (timeSec) => [{
    model: "deepseek-v4-flash",
    api_key: { tracking_id: "tr_1", name: "main" },
    buckets: [{ time: timeSec, usage: { PROMPT_CACHE_MISS_TOKEN: 100, PROMPT_CACHE_HIT_TOKEN: 20, RESPONSE_TOKEN: 30, REQUEST: 3 } }],
  }];
  const calls = { scan: 0, hourly: 0, cost: 0 };
  const route = (req) => {
    const start = Number(req.url.match(/start=(\d+)/)?.[1]);
    const end = Number(req.url.match(/end=(\d+)/)?.[1]);
    if (req.url.includes("/cost")) { calls.cost++; return { status: 200, text: JSON.stringify({ start, end, data: [] }) }; }
    if (req.url.includes("/amount")) {
      if (end - start === DS_DAY) {
        calls.hourly++;
        if (hourlyStatus !== 200) return { status: hourlyStatus, text: "busy" };
        return { status: 200, text: JSON.stringify({ start, end, bucket: 3600, series: series(start + 5 * 3600) }) };
      }
      calls.scan++; scanCalls++;
      if (scanCalls <= failScan429) return { status: 429, text: "rate limited" };
      return { status: 200, text: JSON.stringify({ start, end, bucket: 86400, series: series(DS_SEC) }) };
    }
    return undefined;
  };
  return { route, calls };
}

function bootDeepSeek(opts = {}, sendMessage) {
  const { route, calls } = deepseekRoute(opts);
  const b = bootContent("vendors/deepseek-official/content.js", {
    route,
    sendMessage: sendMessage || ((msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {})),
    extra: { localStorage: { getItem: (k) => (k === "userToken" ? JSON.stringify({ value: "tok" }) : null) } },
  });
  return { b, calls };
}

test("deepseek: scans for usage days, then fetches hourly rows + cost", async () => {
  const { b, calls } = bootDeepSeek();
  const { terminal } = await startVendor(b, { vendor: "deepseek-official", days: 2 });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.records, 1);
  assert.equal(terminal.newRecords, 1);
  assert.deepEqual(calls, { scan: 1, hourly: 1, cost: 1 });

  const data = b.sent.find((m) => m.type === "vendor-crawl-data");
  assert.equal(data.source, "deepseek-official");
  assert.equal(data.records.length, 1);
  assert.equal(data.records[0].input, 100);
  assert.equal(data.records[0].cacheRead, 20);
  assert.equal(data.records[0].output, 30);
  assert.equal(data.records[0].requests, 3);
});

test("deepseek: retries a 429 scan before succeeding", async () => {
  const { b, calls } = bootDeepSeek({ failScan429: 2 });
  const { terminal } = await startVendor(b, { vendor: "deepseek-official", days: 2 });
  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(calls.scan, 3); // two 429s then the successful scan
  assert.equal(calls.hourly, 1);
});

test("deepseek: reports partial data when an hourly fetch exhausts its retries", async () => {
  const { b, calls } = bootDeepSeek({ hourlyStatus: 500 });
  const { terminal } = await startVendor(b, { vendor: "deepseek-official", days: 2 });
  // Partial data is kept: the run finishes with a failure count instead of
  // pretending the whole sync was lost.
  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.failures, 1);
  assert.equal(calls.hourly, 5); // 1 attempt + 4 retries
  const info = b.sent.find((m) => m.type === "info");
  assert.ok(info, "a partial-failure info message must be sent");
  assert.match(info.message, /failed after retries/);
});

test("deepseek: days:2 scans through today with an exclusive +08 midnight end", async () => {
  // The harness clock is fixed at 2026-09-16T12:00Z (20:00 +08), so today is
  // 2026-09-16 and the scan must end at +08 midnight of 2026-09-17.
  const { b } = bootDeepSeek();
  const { terminal } = await startVendor(b, { vendor: "deepseek-official", days: 2 });
  assert.equal(terminal.type, "vendor-crawl-done");

  const amounts = b.requests.map((r) => new URL(r.url, "https://api.deepseek.com"));
  const scan = amounts.find((u) => {
    if (!u.pathname.endsWith("/amount")) return false;
    const start = Number(u.searchParams.get("start"));
    const end = Number(u.searchParams.get("end"));
    return end - start !== DS_DAY; // hourly fetches are exactly one day wide
  });
  assert.ok(scan, "the daily scan request must be present");
  assert.equal(Number(scan.searchParams.get("start")), DS_SEC);
  assert.equal(Number(scan.searchParams.get("end")), DS_SEC + 2 * DS_DAY);
});

// ================================================================ CommandCode
const CC_DAY_BUCKET = {
  model: "deepseek/deepseek-v4.1-flash",
  provider: "vercel-ai-gateway",
  timeBucket: "2026-09-13 06:45:00",
  requests: 3,
  totalCost: 0.006867804,
  tokensIn: 1000,
  tokensOut: 50,
  cacheReadInputTokens: 900,
  cacheCreationInputTokens: 0,
};

function commandcodeRoute({ failFirstProbe = false } = {}) {
  let probes = 0;
  const requests = [];
  const route = (req) => {
    requests.push(req.url);
    const u = new URL(req.url);
    if (u.searchParams.get("granularity") === "day") {
      probes++;
      if (failFirstProbe && probes === 1) return { status: 422, text: "range too wide" };
      return { status: 200, text: JSON.stringify({ data: [CC_DAY_BUCKET] }) };
    }
    return { status: 200, text: JSON.stringify({ data: [{ ...CC_DAY_BUCKET, timeBucket: "2026-09-13 00:05:00" }] }) };
  };
  return { route, requests };
}

test("commandcode: probes days then fetches per-day buckets, reporting added", async () => {
  const { route, requests } = commandcodeRoute();
  const b = bootContent("vendors/commandcode/content.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
  });
  const { terminal } = await startVendor(b, { vendor: "commandcode" });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.records, 1);
  assert.equal(terminal.newRecords, 1);
  assert.equal(requests.length, 2); // one day probe + one per-day window
  assert.match(requests[0], /granularity=day/);
  assert.doesNotMatch(requests[1], /granularity=day/);
});

test("commandcode: falls back to a conservative window when the wide probe is rejected", async () => {
  const { route, requests } = commandcodeRoute({ failFirstProbe: true });
  const b = bootContent("vendors/commandcode/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "commandcode" });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(requests.length, 3); // rejected probe + fallback probe + per-day
  const firstFrom = new URL(requests[0]).searchParams.get("from");
  const secondFrom = new URL(requests[1]).searchParams.get("from");
  assert.notEqual(firstFrom, secondFrom);
});

// Scripted route: successive day probes use probeStatuses (the last entry
// repeats); per-day fetches answer through perDayStatus(day).
function commandcodeScriptedRoute({ probeStatuses = [200], probeBuckets = [CC_DAY_BUCKET], perDayStatus = () => 200 } = {}) {
  let probes = 0;
  const requests = [];
  const route = (req) => {
    requests.push(req.url);
    const u = new URL(req.url);
    if (u.searchParams.get("granularity") === "day") {
      const status = probeStatuses[Math.min(probes, probeStatuses.length - 1)];
      probes++;
      if (status !== 200) return { status, text: `probe ${status}` };
      return { status: 200, text: JSON.stringify({ data: probeBuckets }) };
    }
    const day = new Date(u.searchParams.get("from")).toISOString().slice(0, 10);
    const status = perDayStatus(day);
    if (status !== 200) return { status, text: `per-day ${status}` };
    return { status: 200, text: JSON.stringify({ data: [{ ...CC_DAY_BUCKET, timeBucket: `${day} 00:05:00` }] }) };
  };
  return { route, requests };
}

test("commandcode: retries a 429 day probe before crawling", async () => {
  const { route, requests } = commandcodeScriptedRoute({ probeStatuses: [429, 200] });
  const b = bootContent("vendors/commandcode/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "commandcode" });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.records, 1);
  const dayProbes = requests.filter((u) => /granularity=day/.test(u));
  const perDay = requests.filter((u) => !/granularity=day/.test(u));
  assert.equal(dayProbes.length, 2); // one 429, then the successful retry
  assert.equal(perDay.length, 1); // the retry count does not multiply per-day work
});

test("commandcode: a 401 day probe reports not-logged-in without a fallback", async () => {
  const { route, requests } = commandcodeScriptedRoute({ probeStatuses: [401] });
  const b = bootContent("vendors/commandcode/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "commandcode" });

  assert.equal(terminal.type, "error");
  assert.match(terminal.message, /not logged in/);
  assert.equal(requests.length, 1); // no 400-day fallback probe, no per-day fetch
});

test("commandcode: keeps the successful days when one per-day fetch keeps failing", async () => {
  const { route, requests } = commandcodeScriptedRoute({
    probeBuckets: [
      { ...CC_DAY_BUCKET, timeBucket: "2026-09-12 06:45:00" },
      { ...CC_DAY_BUCKET, timeBucket: "2026-09-13 06:45:00" },
    ],
    perDayStatus: (day) => (day === "2026-09-12" ? 500 : 200),
  });
  const b = bootContent("vendors/commandcode/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "commandcode" });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.failures, 1);
  const data = b.sent.filter((m) => m.type === "vendor-crawl-data");
  assert.equal(data.length, 1); // only the day that succeeded
  assert.equal(data[0].source, "commandcode");
  const perDayDays = requests
    .filter((u) => !/granularity=day/.test(u))
    .map((u) => new URL(u).searchParams.get("from").slice(0, 10));
  assert.ok(perDayDays.includes("2026-09-13"));
});

test("commandcode: since skips days before the requested start", async () => {
  const { route, requests } = commandcodeScriptedRoute({
    probeBuckets: [
      { ...CC_DAY_BUCKET, timeBucket: "2026-09-12 06:45:00" },
      { ...CC_DAY_BUCKET, timeBucket: "2026-09-13 06:45:00" },
    ],
  });
  const b = bootContent("vendors/commandcode/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "commandcode", since: "2026-09-13" });

  assert.equal(terminal.type, "vendor-crawl-done");
  const perDay = requests.filter((u) => !/granularity=day/.test(u));
  assert.equal(perDay.length, 1);
  assert.equal(new URL(perDay[0]).searchParams.get("from").slice(0, 10), "2026-09-13");
  assert.ok(perDay.every((u) => !new URL(u).searchParams.get("from").startsWith("2026-09-12")));
});

// ================================================================= OpenRouter
const OR_ROW = {
  created_at__day: "2026-09-10",
  model: "deepseek/deepseek-chat",
  provider: "deepseek",
  tokens_prompt: 100,
  tokens_completion: 50,
  reasoning_tokens: 10,
  cached_tokens: 20,
  request_count: 2,
  total_usage: 0.5,
};

function openrouterRoute({ truncateFirst = false, failFirst429 = false } = {}) {
  let truncate = truncateFirst;
  let failed429 = false;
  const requests = [];
  const route = (req) => {
    const body = JSON.parse(req.body);
    requests.push(body);
    if (failFirst429 && !failed429) {
      failed429 = true;
      return { status: 429, text: "rate limited" };
    }
    const span = new Date(body.time_range.end) - new Date(body.time_range.start);
    const metadata = { truncated: false };
    if (truncate && span > 86400000) { metadata.truncated = true; truncate = false; }
    return { status: 200, text: JSON.stringify({ data: { data: [OR_ROW], metadata } }) };
  };
  return { route, requests };
}

test("openrouter: slices the range and streams mapped rows, reporting added", async () => {
  const { route, requests } = openrouterRoute();
  const b = bootContent("vendors/openrouter/content.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
  });
  const { terminal } = await startVendor(b, { vendor: "openrouter", days: 1 });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.windows, 1);
  assert.equal(terminal.records, 1);
  assert.equal(terminal.newRecords, 1);
  assert.deepEqual(requests[0].dimensions, ["model", "provider"]);

  const data = b.sent.find((m) => m.type === "vendor-crawl-data");
  assert.equal(data.records[0].input, 80); // 100 prompt - 20 cached
  assert.equal(data.records[0].cacheRead, 20);
  assert.equal(data.records[0].output, 40); // 50 completion - 10 reasoning
  assert.equal(data.records[0].reasoning, 10);
});

test("MEC-E41: openrouter retries a 429 window instead of aborting the crawl", async () => {
  const { route, requests } = openrouterRoute({ failFirst429: true });
  const b = bootContent("vendors/openrouter/content.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
  });
  const { terminal } = await startVendor(b, { vendor: "openrouter", days: 1 });
  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(requests.length, 2, "the 429 window is retried once and then succeeds");
  assert.equal(terminal.records, 1);
});

// ==================================================================== opencode
const OC_ROW = {
  id: "r1",
  category: "inference",
  outcome: "succeeded",
  startedAt: Date.UTC(2026, 8, 10),
  model: "muse-test",
  inputTokens: 100,
  outputTokens: 50,
  reasoningTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cost: 0,
};

function opencodeRoute({ always409 = false } = {}) {
  const requests = [];
  let calls = 0;
  const route = (req) => {
    requests.push(req);
    calls++;
    if (always409 || calls === 1) {
      return { status: 409, text: JSON.stringify({ _tag: "RequestLogCursorRestartRequired", message: "cursor expired" }) };
    }
    return { status: 200, text: JSON.stringify({ items: [OC_ROW], nextCursor: null, until: 123 }) };
  };
  return { route, requests };
}

function bootOpencode(route) {
  return bootContent("vendors/opencode/api.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
    extra: {
      window: {
        location: { pathname: "/console/org_test" },
        addEventListener() {},
        postMessage() {},
      },
    },
  });
}

test("MEC-R03: opencode restarts with a cleared cursor after a 409 instead of aborting", async () => {
  const { route, requests } = opencodeRoute();
  const b = bootOpencode(route);
  const { terminal } = await startVendor(b, { vendor: "opencode", full: true });
  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(requests.length, 2);
  assert.ok(!/[?&]cursor=/.test(requests[1].url), "restart request carries no cursor");
  assert.equal(b.sent.filter((m) => m.type === "vendor-crawl-data").length, 1);
});

test("MEC-R03: opencode gives up after bounded cursor restarts on a persistent 409", async () => {
  const { route, requests } = opencodeRoute({ always409: true });
  const b = bootOpencode(route);
  const { terminal } = await startVendor(b, { vendor: "opencode", full: true });
  assert.equal(terminal.type, "error");
  assert.match(terminal.message, /cursor expired/i);
  assert.equal(requests.length, 4, "initial attempt + 3 bounded restarts");
});

test("openrouter: dedupes ids that appear in more than one window", async () => {
  const { route } = openrouterRoute();
  const b = bootContent("vendors/openrouter/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "openrouter", days: 60 });

  assert.equal(terminal.windows, 2); // 60 days -> two 30-day windows
  assert.equal(terminal.records, 1); // the duplicate row is dropped by the seen set
  assert.equal(b.sent.filter((m) => m.type === "vendor-crawl-data").length, 1);
});

test("openrouter: splits a window the server reports as truncated", async () => {
  const { route } = openrouterRoute({ truncateFirst: true });
  const b = bootContent("vendors/openrouter/content.js", { route, sendMessage: () => ({ added: 1 }) });
  const { terminal } = await startVendor(b, { vendor: "openrouter", days: 60 });

  assert.equal(terminal.windows, 4); // 2 windows, first split into 2 halves
  assert.equal(terminal.records, 1);
});

// ==================================================================== Groq
const GROQ_ROW = {
  organization_id: "org_a",
  organization_name: "Personal",
  n_context_tokens_total: 1000,
  n_non_cached_context_tokens_total: 700,
  n_generated_tokens_total: 50,
  project_id: "project_a",
  api_key_id: "key_a",
  api_key_name: "open",
  api_key_redacted: "gsk_************************************************XXXX",
  model: "whisper-large-v3",
  timestamp: 1789171200,
  user_id: "",
  user: "",
  num_requests: 2,
  num_seconds: 10,
  num_seconds_billed: 20,
  plan_id: "",
  subscription_id: "",
  service_tier: "on_demand",
  cost: 0.5,
};

function groqRoute() {
  const requests = [];
  const route = (req) => {
    requests.push(req);
    if (req.url.includes("/user/profile")) {
      return { status: 200, text: JSON.stringify({ user: { orgs: { data: [{ id: "org_a" }] } } }) };
    }
    if (req.url.includes("/activity")) {
      const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
      assert.match(auth || "", /^Bearer /);
      assert.equal(req.headers["groq-organization"], "org_a");
      return { status: 200, text: JSON.stringify({ object: "list", data: [GROQ_ROW] }) };
    }
    return undefined;
  };
  return { route, requests };
}

test("groq: discovers orgs, slices the range and streams mapped rows", async () => {
  const { route, requests } = groqRoute();
  const b = bootContent("vendors/groq-official/content.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
    extra: { document: { cookie: "stytch_session_jwt=jwt-test-value-that-is-long-enough-to-pass-the-length-guard-0123456789-abcdefghijklmnopqrstuvwxyz-0123456789-abcdefghijklmnopqrstuvwxyz", querySelector: () => null, querySelectorAll: () => [] } },
  });
  const { terminal } = await startVendor(b, { vendor: "groq-official", days: 62 });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.windows, 2); // 62 days -> two 31-day windows
  assert.equal(terminal.records, 1); // duplicate row across windows deduped by id
  assert.equal(terminal.newRecords, 1);
  assert.equal(requests.filter((r) => r.url.includes("/user/profile")).length, 1);
  assert.equal(requests.filter((r) => r.url.includes("/activity")).length, 2);

  const data = b.sent.find((m) => m.type === "vendor-crawl-data");
  assert.equal(data.source, "groq-official");
  assert.equal(data.records[0].input, 700);
  assert.equal(data.records[0].cacheRead, 300);
  assert.equal(data.records[0].output, 50);
  assert.equal(data.records[0].requests, 2);
  assert.equal(data.records[0].vendorCost, 0.5);
});

const JWT = (tag) => `${tag}-${"j".repeat(120)}`;

// A just-opened console tab still holds the previous (now rejected) JWT while the
// page provisions a fresh one; the crawl must wait for the rotation, not fail.
test("groq: waits for the rotated session JWT instead of failing the first sync", async () => {
  const OLD = JWT("old");
  const NEW = JWT("new");
  let cookie = `stytch_session_jwt=${OLD}`;
  let profileCalls = 0;
  const auths = [];
  const route = (req) => {
    if (req.url.includes("/user/profile")) {
      profileCalls++;
      auths.push(req.headers.authorization);
      if (req.headers.authorization === `Bearer ${OLD}`) {
        cookie = `stytch_session_jwt=${NEW}`; // the console refreshes its key after load
        return { status: 401, text: "expired" };
      }
      return { status: 200, text: JSON.stringify({ user: { orgs: { data: [{ id: "org_a" }] } } }) };
    }
    if (req.url.includes("/activity")) {
      auths.push(req.headers.authorization);
      return { status: 200, text: JSON.stringify({ object: "list", data: [GROQ_ROW] }) };
    }
    return undefined;
  };
  const b = bootContent("vendors/groq-official/content.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
    extra: {
      document: {
        get cookie() { return cookie; },
        querySelector: () => null,
        querySelectorAll: () => [],
      },
    },
  });
  const { terminal } = await startVendor(b, { vendor: "groq-official", days: 2 });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(profileCalls, 2); // rejected once with the old key, then retried
  assert.equal(auths[0], `Bearer ${OLD}`);
  assert.equal(auths.at(-1), `Bearer ${NEW}`);
});

// The content script can be injected before the console has written the cookie
// at all; that is a wait, not an error.
test("groq: waits for the session cookie when the tab has just opened", async () => {
  const LATE = JWT("late");
  let reads = 0;
  const { route } = groqRoute();
  const b = bootContent("vendors/groq-official/content.js", {
    route,
    sendMessage: (msg) => (msg.type === "vendor-crawl-data" ? { added: 1 } : {}),
    extra: {
      document: {
        get cookie() { return reads++ < 2 ? "" : `stytch_session_jwt=${LATE}`; },
        querySelector: () => null,
        querySelectorAll: () => [],
      },
    },
  });
  const { terminal } = await startVendor(b, { vendor: "groq-official", days: 2 });

  assert.equal(terminal.type, "vendor-crawl-done");
  assert.equal(terminal.records, 1);
});
