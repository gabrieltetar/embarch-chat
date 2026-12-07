import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const core = require("../test-out/core.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(here, "fake-atlas.mjs");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-card-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const INDEX = { atlas: "pl1@a1b2c3d4e5f6", addresses: { "hw:main:TP1": ["TP1", ""], "net:main:PH_BUF": ["PH_BUF", ""], "grp:main:probe-buffer": ["Probe input buffer", "?"] } };

function scratch({ near = true, flight = false } = {}) {
  const repo = fs.mkdtempSync(path.join(ROOT, "repo-"));
  const a = path.join(repo, "embarch", "atlas");
  const at = path.join(a, "atlases", "pl1@a1b2c3d4e5f6");
  fs.mkdirSync(path.join(a, "boards", "main"), { recursive: true });
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, "atlas.json"), "{}");
  fs.writeFileSync(path.join(at, "graph.json"), "{}");
  if (near) fs.writeFileSync(path.join(at, "near.json"), JSON.stringify({ rows: { "hw:main:TP1": { label: "TP1", mark: "" }, "grp:main:probe-buffer": { label: "Probe input buffer", mark: "?" }, product: { label: "PL-1" } } }));
  if (flight) fs.writeFileSync(path.join(at, "flight.json"), JSON.stringify({ near: { "code:fw:apps/pl1/src/log_sync.c": { label: "log_sync.c", flight: [] } }, refs: [{ id: "flight:feature-log-sync", ref: "feature/log-sync" }] }));
  return repo;
}

test("a map link is read with or without the UI's address, and a foreign host is not one", () => {
  const l = core.parseMapLink("#atlas?focus=hw%3Amain%3ATP1&mark=net:main:PH_BUF&atlas=pl1%40a1b2c3d4e5f6&note=probe%20here");
  assert.deepEqual(l, { focus: "hw:main:TP1", marks: ["net:main:PH_BUF"], atlas: "pl1@a1b2c3d4e5f6", note: "probe here" });
  assert.equal(core.parseMapLink("http://127.0.0.1:4890/#atlas?focus=hw:main:TP1").focus, "hw:main:TP1");
  assert.equal(core.parseMapLink("https://evil.example/#atlas?focus=hw:main:TP1"), null);
  assert.equal(core.parseMapLink("#atlas?mark=x"), null);
  assert.equal(core.parseMapLink(`#atlas?focus=a&note=${"x".repeat(300)}`).note.length, 200);
});

test("only addresses the atlas holds become chips; text that merely looks like one stays text", () => {
  const parts = core.scanProse("Probe hw:main:TP1, then see net:main:PH_BUF. Not hw:other:X nor grp:main:nope.", INDEX);
  const chips = parts.filter((p) => typeof p !== "string");
  assert.deepEqual(chips.map((c) => c.address), ["hw:main:TP1", "net:main:PH_BUF"]);
  assert.equal(parts.filter((p) => typeof p === "string").join(""), "Probe , then see . Not hw:other:X nor grp:main:nope.");
  const link = core.scanProse("Probe it (#atlas?focus=hw:main:TP1&mark=net:main:PH_BUF,net:main:NOPE&atlas=pl1@a1b2c3d4e5f6).", INDEX);
  const c = link.find((p) => typeof p !== "string");
  assert.deepEqual([c.address, c.marks], ["hw:main:TP1", ["net:main:PH_BUF"]]);
  assert.equal(core.chipLabel(c, INDEX), "TP1 · PH_BUF");
  assert.equal(core.scanProse("hw:main:TP1", null), null);
  assert.equal(core.scanProse("hw:main:TP1", { atlas: "x@1", addresses: {} }), null);
});

test("the address index is the current atlas's neighbour table, with in-flight addresses beside it", () => {
  const repo = scratch({ flight: true });
  const idx = core.indexFor(path.join(repo, "embarch"));
  assert.equal(idx.atlas, "pl1@a1b2c3d4e5f6");
  assert.deepEqual(idx.addresses["grp:main:probe-buffer"], ["Probe input buffer", "?"]);
  assert.equal(idx.addresses.product, undefined);
  assert.deepEqual(idx.addresses["code:fw:apps/pl1/src/log_sync.c"], ["log_sync.c", "⇡"]);
  assert.deepEqual(idx.addresses["flight:feature-log-sync"], ["feature/log-sync", "⇡"]);
  assert.equal(core.indexFor(scratch({ near: false })), null);
  assert.equal(core.indexFor(fs.mkdtempSync(path.join(ROOT, "plain-"))), null);
});

const ASK = { address: "hw:main:TP1", marks: ["net:main:PH_BUF"], atlas: "pl1@a1b2c3d4e5f6", note: null, theme: "dark" };

async function withEnv(env, f) {
  const old = {};
  for (const [k, v] of Object.entries(env)) {
    old[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    return await f();
  } finally {
    for (const k of Object.keys(env)) if (old[k] === undefined) delete process.env[k];
    else process.env[k] = old[k];
  }
}

test("the first click runs the card command once per atlas, address and theme, and keeps it in memory", async () => {
  fs.chmodSync(FAKE, 0o755);
  const repo = scratch();
  const cache = new core.CardCache();
  const log = path.join(ROOT, "card.log");
  const r = await withEnv({ FAKE_ATLAS_CARD: "ok", FAKE_ATLAS_LOG: log }, () => cache.get(FAKE, repo, ASK));
  assert.ok(r.ok);
  assert.equal(r.card.probe.firmware[0].pin, "pin:PA0");
  assert.ok(r.card.svg.startsWith("<svg"));
  const again = await withEnv({ FAKE_ATLAS_CARD: "ok", FAKE_ATLAS_LOG: log }, () => cache.get(FAKE, repo, ASK));
  assert.equal(again, r);
  assert.equal(cache.runs, 1);
  const call = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n")[0]);
  assert.deepEqual(call.args, ["card", "hw:main:TP1", "--json", "--theme", "dark", "--mark", "net:main:PH_BUF", "--for-atlas", "pl1@a1b2c3d4e5f6"]);
  assert.equal(call.cwd, fs.realpathSync(repo));
  await withEnv({ FAKE_ATLAS_CARD: "ok" }, () => cache.get(FAKE, repo, { ...ASK, theme: "light" }));
  assert.equal(cache.runs, 2);
});

test("a slow, failing, old or missing command says why in one line", async () => {
  const repo = scratch();
  const run = (mode, timeout) => withEnv({ FAKE_ATLAS_CARD: mode }, () => core.runCard(FAKE, repo, ASK, timeout));
  assert.deepEqual(await run("slow", 600), { ok: false, error: "the atlas took too long" });
  const fail = await run("fail");
  assert.equal(fail.ok, false);
  assert.match(fail.error, /^the atlas failed \(exit 1\): KeyError: 'nodes'$/);
  assert.deepEqual(await run("old"), { ok: false, error: "the installed embarch-atlas has no card verb (too old)" });
  assert.deepEqual(await run("missing"), { ok: false, error: "hw:main:TP1 is not in this atlas" });
  assert.deepEqual(await new core.CardCache().get("/nope/embarch-atlas", repo, ASK), { ok: false, error: "embarch-atlas is not installed here (/nope/embarch-atlas)" });
  assert.equal(core.validAsk({ address: "javascript:alert(1)" }), null);
  assert.deepEqual(core.validAsk({ address: "hw:main:TP1", marks: ["x", "net:main:A"], atlas: "../../etc", theme: "evil" }),
    { address: "hw:main:TP1", marks: ["net:main:A"], atlas: null, note: null, theme: "dark" });
});

test("the second click builds the address itself and opens only when the UI lists the atlas", async () => {
  const ui = "http://127.0.0.1:4931/";
  const a = { address: "hw:main:TP1", marks: ["net:main:PH_BUF"], atlas: "pl1@99ff00aa11bb", note: "probe <here>" };
  assert.equal(core.openUrl(ui, a), "http://127.0.0.1:4931/#atlas?focus=hw%3Amain%3ATP1&mark=net%3Amain%3APH_BUF&note=probe%20%3Chere%3E".replace("&note", "&atlas=pl1%4099ff00aa11bb&note"));
  const up = async () => ({ up: true, ids: ["pl1@a1b2c3d4e5f6"] });
  const other = async () => ({ up: true, ids: ["chg@0123456789ab"] });
  const never = async () => "should not start";
  assert.deepEqual(await core.decideOpen(ui, a, "pl1@a1b2c3d4e5f6", never, up), { opened: core.openUrl(ui, { ...a, atlas: "pl1@a1b2c3d4e5f6" }) });
  assert.deepEqual(await core.decideOpen(ui, a, "pl1@a1b2c3d4e5f6", never, other), { refused: "embarch-ui has another project open" });
  let calls = 0;
  const downThenUp = async () => (calls++ ? { up: true, ids: ["pl1@a1b2c3d4e5f6"] } : { up: false, error: "embarch-ui is not running" });
  let started = false;
  const out = await core.decideOpen(ui, a, "pl1@a1b2c3d4e5f6", async () => ((started = true), null), downThenUp);
  assert.ok(started && "opened" in out);
  const down = async () => ({ up: false, error: "embarch-ui is not running" });
  assert.deepEqual(await core.decideOpen(ui, a, "pl1@a1b2c3d4e5f6", async () => "unit missing", down), { refused: "embarch-ui did not start: unit missing" });
});

test("the UI's atlas list is read from GET /api/atlas, and a closed port is down", async () => {
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ project: "/x", atlases: [{ id: "pl1@a1b2c3d4e5f6" }, { id: "pl1@0011223344aa" }] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    assert.deepEqual(await core.uiAtlases(`http://127.0.0.1:${port}/`), { up: true, ids: ["pl1@a1b2c3d4e5f6", "pl1@0011223344aa"] });
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal((await core.uiAtlases(`http://127.0.0.1:${port}/`)).up, false);
});
