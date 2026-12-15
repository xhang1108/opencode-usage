import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// MEC-G02: every shipped extension script and tools entrypoint must at least
// PARSE. Several top-level scripts (background, dashboard, popup, backfill)
// are not imported by any test, so a syntax error there previously survived
// a green suite until someone opened the page by hand. Parsing happens in a
// child process with vm.SourceTextModule (needs --experimental-vm-modules);
// the sources are parsed, never executed.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "tests" || entry.name === "node_modules") continue;
      walk(p, exts, out);
    } else if (exts.includes(path.extname(entry.name))) {
      out.push(p);
    }
  }
  return out;
}

test("MEC-G02: all extension .js and tools .mjs entrypoints parse", () => {
  const files = [...walk(path.join(root, "extension"), [".js"]), ...walk(path.join(root, "tools"), [".mjs"])].sort();
  assert.ok(files.length > 80, `inventory looks too small (${files.length}); walk is probably broken`);
  for (const must of ["extension/background.js", "extension/dashboard/dashboard.js", "extension/popup/popup.js", "tools/price-watch-backfill.mjs"]) {
    assert.ok(files.includes(path.join(root, must)), `inventory must include ${must}`);
  }

  const childSrc = [
    "import vm from 'node:vm';",
    "import fs from 'node:fs';",
    "const files = JSON.parse(process.env.COMPILE_FILES);",
    "const bad = [];",
    "for (const f of files) {",
    "  try { new vm.SourceTextModule(fs.readFileSync(f, 'utf8'), { identifier: f }); }",
    "  catch (e) { bad.push(f + ': ' + String(e.message).split('\\n')[0]); }",
    "}",
    "if (bad.length) { console.log(bad.join('\\n')); process.exit(1); }",
  ].join("\n");

  const res = spawnSync(process.execPath, ["--experimental-vm-modules", "--input-type=module", "-e", childSrc], {
    encoding: "utf8",
    env: { ...process.env, COMPILE_FILES: JSON.stringify(files) },
  });
  assert.equal(res.status, 0, `parse failures:\n${res.stdout}\n${res.stderr}`);
});
