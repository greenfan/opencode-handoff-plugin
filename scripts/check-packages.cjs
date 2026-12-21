"use strict";

// Inspect the actual tarballs, not just the npm files configuration.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-pack-"));
const packages = [
  {
    dir: root,
    name: "opencode-handoff",
    files: ["LICENSE", "README.md", "gui-experimental.cjs", "legacy/LICENSE-desktop", "package.json"],
  },
  {
    dir: path.join(root, "web"),
    name: "opencode-handoff-web-adapter",
    files: [
      "LICENSE", "LICENSE-desktop", "README.md", "cli.cjs", "client/auth.js",
      "client/core.js", "client/ui.js", "config.cjs", "package.json",
      "save-handler.cjs", "server.cjs", "test/adapter.test.cjs", "test/browser_smoke.py",
    ],
  },
];

try {
  for (const pkg of packages) {
    const output = execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", temp], {
      cwd: pkg.dir, encoding: "utf8",
    });
    const [result] = JSON.parse(output);
    assert.equal(result.name, pkg.name);
    const archive = path.join(temp, result.filename);
    const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
      .trim().split("\n").map((entry) => {
        assert.ok(entry.startsWith("package/"), `unexpected tar entry: ${entry}`);
        return entry.slice("package/".length);
      });
    assert.deepEqual(entries.sort(), [...pkg.files].sort(), `${pkg.name} package contents`);
    const manifest = JSON.parse(execFileSync("tar", ["-xOzf", archive, "package/package.json"], { encoding: "utf8" }));
    if (pkg.name === "opencode-handoff") {
      assert.deepEqual(manifest.exports, { "./gui-experimental": "./gui-experimental.cjs" });
    } else {
      assert.equal(manifest.private, true);
    }
    console.log(`${pkg.name}: package contents verified`);
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
