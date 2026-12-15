import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ext = path.join(root, "extension");
const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const exists = (rel) => fs.existsSync(path.join(ext, rel));

function loadVendors() {
  const dir = path.join(ext, "vendors");
  return fs
    .readdirSync(dir)
    .filter((d) => fs.existsSync(path.join(dir, d, "vendor.json")))
    .map((d) => readJSON(path.join(dir, d, "vendor.json")));
}

test("manifest permissions and content scripts match vendor.json (B1/B2)", () => {
  const manifest = readJSON(path.join(ext, "manifest.json"));
  const registry = readJSON(path.join(ext, "shared/vendors.json"));
  const staticScripts = manifest.content_scripts.map((c) => c.js[0]);

  for (const v of loadVendors()) {
    for (const origin of v.origins || []) {
      const required = manifest.host_permissions.includes(origin);
      const optional = manifest.optional_host_permissions.includes(origin);
      if (v.defaultEnabled === true) {
        assert.ok(required, `${v.source} default origin must be required: ${origin}`);
        assert.ok(!optional, `${v.source} default origin must not be optional: ${origin}`);
      } else {
        assert.ok(optional, `${v.source} non-default origin must be optional: ${origin}`);
        assert.ok(!required, `${v.source} non-default origin must not be required: ${origin}`);
      }
    }

    const script = v.crawl && v.crawl.contentScript;
    if (script) {
      assert.ok(exists(script), `${v.source} content script missing on disk: ${script}`);
      if (v.defaultEnabled === true) {
        assert.ok(staticScripts.includes(script), `${v.source} default content script must be static`);
      } else {
        assert.ok(!staticScripts.includes(script), `${v.source} non-default content script must be runtime-registered`);
      }
    }

    const reg = registry.vendors.find((x) => x.source === v.source);
    assert.ok(reg, `registry missing vendor ${v.source}`);
    assert.equal(reg.defaultEnabled, v.defaultEnabled === true, `${v.source} defaultEnabled drift`);
    if (script) {
      assert.equal(reg.crawlScript, script, `${v.source} crawlScript drift`);
      assert.ok(reg.crawlRunAt, `${v.source} crawlRunAt missing`);
    }
  }
});

test("manifest pins a stable extension ID and a plain semver", () => {
  const manifest = readJSON(path.join(ext, "manifest.json"));
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "version must be plain semver");
  // The key is what makes the extension ID stable across folder moves; losing
  // it silently re-introduces the one-time storage reset for every upgrade.
  assert.equal(typeof manifest.key, "string");
  const der = Buffer.from(manifest.key, "base64");
  assert.ok(der.length > 100, "key must be a DER-encoded public key");
});

test("no web_accessible_resource opts into a dynamic URL (H4)", () => {
  const manifest = readJSON(path.join(ext, "manifest.json"));
  for (const entry of manifest.web_accessible_resources || []) {
    assert.ok(
      !("use_dynamic_url" in entry),
      `use_dynamic_url must not be set on: ${(entry.resources || []).join(", ")}`,
    );
  }
});

test("extension pages pin the strict CSP", () => {
  const manifest = readJSON(path.join(ext, "manifest.json"));
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'none'");
});

test("MEC-A21: background worker, run_at and WAR entries stay locked to vendor.json", () => {
  const manifest = readJSON(path.join(ext, "manifest.json"));
  const registry = readJSON(path.join(ext, "shared/vendors.json"));
  assert.equal(manifest.background.service_worker, "background.js");
  assert.equal(manifest.background.type, "module");

  const warResources = new Set((manifest.web_accessible_resources || []).flatMap((e) => e.resources || []));
  for (const v of loadVendors()) {
    const reg = registry.vendors.find((x) => x.source === v.source);
    const script = v.crawl && v.crawl.contentScript;
    const declared = [...((v.crawl && v.crawl.webAccessible) || []), ...((v.crawl && v.crawl.worker) ? [v.crawl.worker] : [])];
    for (const r of declared) {
      assert.ok(warResources.has(r), `${v.source} declared WAR resource must be registered: ${r}`);
    }
    if (script && v.defaultEnabled === true) {
      const entry = manifest.content_scripts.find((c) => (c.js || []).includes(script));
      assert.ok(entry, `${v.source} static content script entry must exist`);
      assert.equal(entry.run_at, reg.crawlRunAt, `${v.source} run_at must match the registry`);
    }
  }
});

test("MEC-D05: dashboard import file picker accepts backup .zip files", () => {
  const html = fs.readFileSync(path.join(ext, "dashboard/dashboard.html"), "utf8");
  const accept = /id="importExportFile" accept="([^"]+)"/.exec(html)?.[1] || "";
  assert.ok(accept.split(",").includes(".zip"), `accept="${accept}" must include .zip (backup exports are zips)`);
});

test("MEC-F06: build-manifest --check passes regardless of on-disk line endings", () => {
  const res = spawnSync(process.execPath, [path.join(root, "tools/build-manifest.mjs"), "--check"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("every web_accessible_resource file exists", () => {
  const manifest = readJSON(path.join(ext, "manifest.json"));
  for (const entry of manifest.web_accessible_resources || []) {
    for (const r of entry.resources || []) {
      assert.ok(exists(r), `missing web_accessible_resource: ${r}`);
    }
  }
});
