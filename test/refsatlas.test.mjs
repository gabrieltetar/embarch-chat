// The linker's atlas sources (decisions 114, 115) over `names --json`, against
// a fake `embarch-atlas` (fake-atlas.mjs) and a scratch repo with a store.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const core = require("../test-out/core.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(here, "fake-atlas.mjs");
fs.chmodSync(FAKE, 0o755);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-refsatlas-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const git = (r, ...a) => execFileSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" });
function repo(withAtlas = true) {
  const r = fs.mkdtempSync(path.join(ROOT, "repo-"));
  git(r, "init", "-q");
  git(r, "commit", "-q", "--allow-empty", "-m", "x");
  if (withAtlas) {
    fs.mkdirSync(path.join(r, "embarch", "atlas", "states", "app@1"), { recursive: true });
    fs.writeFileSync(path.join(r, "embarch", "atlas", "states", "app@1", "store.json"), "{}");
  }
  return r;
}

/** Reads the repo with the fake, then the block's references for a draft over the three atlas sources. */
async function all(folder, draft, reader = new core.AtlasRefs(), logs = []) {
  process.env.FAKE_ATLAS_LOG = path.join(folder, "calls.jsonl");
  await reader.refresh(folder, FAKE, (s) => logs.push(s));
  const rows = reader.get(folder);
  return core.linkReferences([core.atlasSource(rows, draft), core.kconfigSource(rows), core.dtSource(rows)], draft);
}
const lines = async (...a) => (await all(...a)).map((r) => r.line);
const LIMIT = 'limit:tps2595:short-circuit-protection "short circuit protection" (tps2595-datasheet p14 Table 6)';
const BUS = 'limit:nrf54l15:bus-protection-delay "bus protection delay" (nrf54l15-rm p131 Table 9)';

test("a cue word and a word of its name offer a document's fact, written with its address, name and page", async () => {
  const r = repo();
  assert.deepEqual(await lines(r, "check the protection table of the switch datasheet"), [BUS, LIMIT]);
  const calls = fs.readFileSync(path.join(r, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => c.args), [["names", "--json"]]);
  assert.equal(fs.realpathSync(calls[0].cwd), fs.realpathSync(r));
});

test("the card writes the whole line, and what it writes starts with an address the list holds", async () => {
  const draft = "the tps2595 short circuit protection";
  const reader = new core.AtlasRefs();
  const r = repo();
  const refs = await all(r, draft, reader);
  const text = core.referenceText(refs[0], draft);
  assert.equal(text, LIMIT);
  assert.ok(reader.get(r).some((x) => x.address === text.split(" ")[0]));
});

test("a part named in the draft opens the gate for that part's facts alone", async () => {
  assert.deepEqual(await lines(repo(), "the TPS2595 protection"), [LIMIT]);
});

test("no cue word and no part name: no fact, though its words are there", async () => {
  assert.deepEqual(await lines(repo(), "tune the protection and the turn-on delay for the board"), []);
});

test("a schematic's net is a fact with a page; a pad is not offered, nor a fact with no page", async () => {
  assert.deepEqual(await lines(repo(), "the VBUS_SW net of the schematic"), ['net:main:VBUS_SW "VBUS_SW" (main-schematic p2)'].map((l) => l.replace(' "VBUS_SW"', "")));
  assert.ok(!(await lines(repo(), "the protect pad in the schematic, and I2C1 protection")).some((l) => /^(pad|use):/.test(l)));
});

test("no binary, an atlas-less folder, a failing run and no list each give no line and one log line", async () => {
  const draft = "check the protection table of the datasheet";
  const r = repo();
  let logs = [];
  const reader = new core.AtlasRefs();
  await reader.refresh(r, path.join(r, "missing-bin"), (s) => logs.push(s));
  await reader.refresh(r, path.join(r, "missing-bin"), (s) => logs.push(s));
  assert.equal(logs.length, 1, logs.join("|"));
  assert.equal(reader.get(r), null);
  assert.equal(reader.missing(r), null);

  logs = [];
  const bare = repo(false);
  const r2 = new core.AtlasRefs();
  assert.deepEqual(await lines(bare, draft, r2, logs), []);
  await lines(bare, draft, r2, logs);
  assert.equal(logs.length, 1, logs.join("|"));

  try {
    logs = [];
    process.env.FAKE_ATLAS_FAIL = "no such thing";
    assert.deepEqual(await lines(r, draft, new core.AtlasRefs(), logs), []);
    assert.equal(logs.length, 1, logs.join("|"));
    assert.match(logs[0], /failed \(exit 3\): embarch-atlas: no such thing/);
    delete process.env.FAKE_ATLAS_FAIL;
    process.env.FAKE_ATLAS_JUNK = "1";
    logs = [];
    assert.deepEqual(await lines(r, draft, new core.AtlasRefs(), logs), []);
    assert.equal(logs.length, 1);
  } finally {
    delete process.env.FAKE_ATLAS_FAIL;
    delete process.env.FAKE_ATLAS_JUNK;
  }
});

test("a 0.x atlas, with no names verb: nothing is offered, and what is missing is said in plain words", async () => {
  const r = repo();
  const logs = [];
  const reader = new core.AtlasRefs();
  process.env.FAKE_ATLAS_OLD = "1";
  try {
    assert.deepEqual(await lines(r, "the datasheet's protection, CONFIG_SHELL_HISTORY and &i2c1", reader, logs), []);
    await lines(r, "again, the datasheet", reader, logs);
  } finally {
    delete process.env.FAKE_ATLAS_OLD;
  }
  assert.deepEqual(logs, ["references: the installed embarch-atlas is older than 1.0; nothing from the atlas is offered"]);
  assert.match(reader.missing(r), /^References from the atlas are off: the installed embarch-atlas is older than 1\.0\. Update/);
});

test("a run past the limit is a failure", async () => {
  const slow = path.join(ROOT, "slow.sh");
  fs.writeFileSync(slow, "#!/bin/sh\nexec sleep 5\n", { mode: 0o755 });
  const r = repo();
  const logs = [];
  const reader = new core.AtlasRefs();
  await reader.refresh(r, slow, (s) => logs.push(s), 200);
  assert.equal(reader.get(r), null);
  assert.match(logs[0], /took over/);
});

test("the verb runs again only when a store or HEAD changed", async () => {
  const r = repo();
  const reader = new core.AtlasRefs();
  const again = async () => (await lines(r, "the datasheet table", reader), reader.spawns);
  assert.equal(await again(), 1);
  fs.writeFileSync(path.join(r, "note.txt"), "an edit\n");
  assert.equal(await again(), 1, "neither changed");
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(r, "embarch", "atlas", "states", "app@1", "store.json"), later, later);
  assert.equal(await again(), 2, "a store loaded again");
  fs.mkdirSync(path.join(r, "embarch", "atlas", "states", "app@2"));
  fs.writeFileSync(path.join(r, "embarch", "atlas", "states", "app@2", "store.json"), "{}");
  assert.equal(await again(), 3, "another store");
  git(r, "commit", "-q", "--allow-empty", "-m", "y");
  assert.equal(await again(), 4, "HEAD moved");
});

test("the shell history option offers the symbol by its name's words, once for its images", async () => {
  const r = repo();
  const refs = await all(r, "turn on the shell history option");
  assert.deepEqual([refs[0].kind, refs[0].line], ["symbol", "CONFIG_SHELL_HISTORY"]);
  assert.equal(refs.filter((x) => x.line === "CONFIG_SHELL_HISTORY").length, 1);
  assert.equal(fs.readFileSync(path.join(r, "calls.jsonl"), "utf8").trim().split("\n").length, 1, "facts, symbols and nodes are one run");
});

test("a symbol named exactly gets its line with no cue word: CONFIG_<NAME>, and the bare capitals with an underscore", async () => {
  const r = repo();
  assert.deepEqual(await lines(r, "see CONFIG_SHELL_HISTORY here"), ["CONFIG_SHELL_HISTORY"]);
  assert.deepEqual(await lines(r, "SHELL_CMD_BUFF_SIZE is too small"), ["CONFIG_SHELL_CMD_BUFF_SIZE"]);
  assert.deepEqual(await lines(r, "the shell_history thing"), []);
  assert.deepEqual(await lines(r, "enable shell history"), []);
});

test("a node by words, by label, by alias and by path, once for its images", async () => {
  const r = repo();
  const i2c1 = "/soc/i2c@40004000 (i2c1, press-sensor, nordic,nrf-twim)";
  const i2c0 = "/soc/i2c@40003000 (i2c0, nordic,nrf-twim)";
  assert.deepEqual(await lines(r, "the second I2C bus node"), [i2c0, i2c1]);
  assert.deepEqual(await lines(r, "pull-up on &i2c1"), [i2c1]);
  assert.deepEqual(await lines(r, "use press-sensor for it"), [i2c1]);
  assert.deepEqual(await lines(r, "see /soc/i2c@40004000"), [i2c1]);
  assert.deepEqual(await lines(r, "the gpio leds node"), ["/leds/led_0 (gpio-leds)"]);
  assert.deepEqual(await lines(r, "the i2c bus"), []);
});
