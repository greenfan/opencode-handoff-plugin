"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "gui-experimental.cjs"), "utf8");

function loadPlugin() {
  const Command = {};
  const ComposerPill = {};
  const Style = {};
  const dependencies = {
    "solid-js": {
      createSignal(initial) {
        let value = initial;
        return [() => value, (next) => { value = next; }];
      },
    },
    "solid-js/web": {},
    effect: { Schema: { String: {}, Struct: (value) => value } },
    "@opencode/plugin/gui": {
      Command, ComposerPill, Style,
      Ipc: { define: (value) => value },
      Plugin: { define: (value) => value },
    },
  };
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require(name) { return dependencies[name] || require(name); },
  }, { filename: "gui-experimental.cjs" });
  return { plugin: exports.default, Command, ComposerPill, Style };
}

test("package exposes the unchanged legacy GUI entrypoint", () => {
  const pkg = require("../package.json");
  assert.equal(pkg.exports["./gui-experimental"], "./gui-experimental.cjs");
  const { plugin, Command, ComposerPill, Style } = loadPlugin();
  const contributions = [];
  plugin.setup({
    main: () => ({}),
    add: (type, value) => contributions.push([type, value]),
    t: (key) => key,
  });
  assert.ok(contributions.some(([type]) => type === Style));
  const command = contributions.find(([type]) => type === Command)[1]();
  assert.equal(command.slash.name, "handoff");
  assert.ok(contributions.some(([type]) => type === ComposerPill));
});

test("desktop IPC writes handoff and archive inside the selected project", (t) => {
  let parent = "/tmp/opencode";
  try { fs.accessSync(parent, fs.constants.W_OK); } catch { parent = os.tmpdir(); }
  const dir = fs.mkdtempSync(path.join(parent, "handoff-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let methods;
  loadPlugin().plugin.main({
    provide: (_definition, implementation) => { methods = implementation; },
    log: { write() {} },
  });
  const handoff = methods.write({ directory: dir, filename: "../note.md", content: "draft" });
  const archive = methods.writeArchive({ directory: dir, filename: "session.txt", content: "transcript" });
  assert.equal(handoff.path, path.join(dir, ".opencode", "handoffs", "note.md"));
  assert.equal(archive.path, path.join(dir, ".opencode", "archives", "session.txt"));
  assert.equal(fs.readFileSync(handoff.path, "utf8"), "draft");
  assert.equal(fs.readFileSync(archive.path, "utf8"), "transcript");
});
