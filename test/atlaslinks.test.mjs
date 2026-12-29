// The atlas's links, label and relay card (its UI design §3–§5). The wire is a
// recording of the real CLI (2.1.358) with embarch-atlas 1.0's own server and
// hooks on the atlas's made-up store; only the model was a stand-in. In it a
// lookup is answered, an engineer's answer is relayed, and the reply names what
// was printed and what was not.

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
const RID = "pr-1dae14b09acc";
const RECORD = path.join(here, "fixtures", "atlas", `${RID}.json`);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-atlaslinks-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const wire = fs.readFileSync(path.join(here, "fixtures", "wire", "atlas-relay.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const out = wire.filter((l) => l.d === "out").map((l) => l.o);
const fold = (events) => core.reduceAll(core.initialState("s"), events);
const upTo = (pred) => fold(out.slice(0, out.findIndex(pred) + 1));
const REPLY = "U4 is an LPS22HB (`part:hull:U4`, hull-schematic-a p3).";
/** The hook's own line, as the recording's transcript kept it. */
const LINE = "atlas label: llm-unverified; cited but not printed by the atlas in this session: net:hull:NOT_PRINTED, hull-schematic-a p99";

function repo(record = true) {
  const r = fs.mkdtempSync(path.join(ROOT, "repo-"));
  execFileSync("git", ["-C", r, "init", "-q"]);
  const a = path.join(r, "embarch", "atlas");
  fs.mkdirSync(path.join(a, "session", "printed"), { recursive: true });
  fs.mkdirSync(path.join(a, "states"));
  if (record) fs.copyFileSync(RECORD, path.join(a, "session", "printed", `${RID}.json`));
  return r;
}
const linksOf = (r, state = fold(out)) => new core.PrintedRecords().links(r, state);

test("the record is the one the reply's last line names, never one a row holds", () => {
  assert.deepEqual(core.recordIds(fold(out)), [RID]);
  assert.equal(core.recordId("note | see pr-0123456789ab | x\n-- weakest: deterministic | no record"), null);
  assert.equal(core.recordId("a row\n-- weakest: deterministic | pr-0123456789ab\n"), "pr-0123456789ab");
});

test("links are what this chat's records printed: addresses with their state, pages with what was read there", () => {
  const l = linksOf(repo());
  const record = JSON.parse(fs.readFileSync(RECORD, "utf8"));
  assert.deepEqual(Object.keys(l.addresses).sort(), record.printed.map((e) => e.a).sort());
  assert.equal(l.addresses["part:hull:U4"], record.state);
  assert.ok(l.pages["hull-schematic-a p3"].includes("pad:hull:U4:7"));
  assert.deepEqual(l.pages["lps22hb-datasheet p1"], ["type:lps22hb"]);
});

test("no record, no link: a record that is gone, damaged or another chat's", () => {
  assert.equal(linksOf(repo(false)), null);
  const r = repo();
  fs.writeFileSync(path.join(r, "embarch", "atlas", "session", "printed", `${RID}.json`), '{"id":"pr-000000000000","printed":[]}');
  assert.equal(linksOf(r), null);
  assert.equal(linksOf(repo(), core.initialState("other")), null);
});

test("an address or page no reply printed stays text; a sentence's stop is not part of one", () => {
  const l = linksOf(repo());
  const linked = (s) => (core.atlasParts(s, l) ?? []).filter((p) => typeof p !== "string").map((p) => p.text);
  const text = "Its interrupt is pad:hull:U4:7, on net:hull:SENSE_INT. Compare net:hull:NOT_PRINTED, hull-schematic-a p99, hull-schematic-a p3.";
  assert.deepEqual(linked(text), ["pad:hull:U4:7", "net:hull:SENSE_INT", "hull-schematic-a p3"]);
  assert.equal(core.atlasParts(text, l).map((p) => (typeof p === "string" ? p : p.text)).join(""), text);
  // Nothing near a printed one is taken for it.
  for (const s of ["pad:hull:U4:77", "pad:hull:U4:7-9", "part:hull:U4x", "xpart:hull:U4", "src:part:hull:U4", "hull:U4", "U4", "hull-schematic-a p3-9", "my-hull-schematic-a p3", "hull-schematic-a p3.5", "finding:0bad0bad", "toString:x"]) assert.deepEqual(linked(s), [], s);
  assert.deepEqual(linked("part:hull:U4,net:hull:SENSE_INT"), ["part:hull:U4", "net:hull:SENSE_INT"]);
  assert.equal(core.atlasParts(text, null), null);
  assert.deepEqual(core.atlasSpan("part:hull:U4", l), { address: "part:hull:U4" });
  assert.equal(core.atlasSpan("about part:hull:U4", l), null);
  // A finding's id is an address like the rest, once a reply printed it.
  assert.deepEqual(core.atlasParts("see finding:4d272000.", { addresses: { "finding:4d272000": null }, pages: {} })[1].thing, { address: "finding:4d272000" });
});

test("with a fact store in the repo, decision 16's links by looks are off; a 0.x atlas keeps them", () => {
  const r = repo(false);
  fs.mkdirSync(path.join(r, "embarch", "atlas", "docs", "abc@A"), { recursive: true });
  assert.equal(core.atlasInfo(r).facts, true, "a record folder");
  const old = fs.mkdtempSync(path.join(ROOT, "old-"));
  fs.mkdirSync(path.join(old, "embarch", "atlas", "docs", "abc@A"), { recursive: true });
  assert.deepEqual([core.atlasInfo(old).facts, core.atlasInfo(old).docs], [false, ["abc@A"]]);
});

test("the preview is the server's own reply to about, asked once, in the chat's tree", async () => {
  const r = repo();
  process.env.FAKE_ATLAS_LOG = path.join(r, "calls.jsonl");
  try {
    const got = await core.askPreview(FAKE, r, "part:hull:U4");
    assert.ok(got.ok, got.error);
    assert.deepEqual(got.preview.rows[0], { address: "part:hull:U4", value: "U4 mpn=LPS22HBTR fitted type=type:lps22hb", prov: "deterministic", mark: "fresh", files: [], cites: ["hull-schematic-a p3"] });
    assert.equal(got.preview.rows.length, core.PREVIEW_ROWS);
    assert.ok(got.preview.total > core.PREVIEW_ROWS);
    assert.deepEqual([got.preview.end.state, got.preview.state], ["answered", "fs-99de40311c12"]);
  } finally {
    delete process.env.FAKE_ATLAS_LOG;
  }
  const [call, ...rest] = fs.readFileSync(path.join(r, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const top = fs.realpathSync(r);
  assert.deepEqual(call.args, ["serve", "--data", "--stores", path.join(r, "embarch", "atlas", "states"), "--repo", top]);
  assert.deepEqual(call.asked.params, { name: "about", arguments: { thing: "part:hull:U4" } });
  assert.equal(rest.length, 0);
});

test("no preview says why: a 0.x atlas, a failing one, none installed", async () => {
  const r = repo();
  process.env.FAKE_ATLAS_OLD = "1";
  assert.deepEqual(await core.askPreview(FAKE, r, "part:hull:U4"), { ok: false, error: "the installed embarch-atlas is older than 1.0 and has no preview" });
  delete process.env.FAKE_ATLAS_OLD;
  process.env.FAKE_ATLAS_FAIL = "broken store";
  assert.match((await core.askPreview(FAKE, r, "part:hull:U4")).error, /exit 3\): embarch-atlas: broken store/);
  delete process.env.FAKE_ATLAS_FAIL;
  assert.match((await core.askPreview(path.join(r, "none"), r, "part:hull:U4")).error, /not installed/);
});

test("the tab's link carries the call, the tree and the state, each escaped once", () => {
  const u = core.tabUrl("http://127.0.0.1:4890/", "prop:app:/soc#%23cells", "/work/a b", "fs-1");
  assert.equal(u, "http://127.0.0.1:4890/#atlas?ask=about&thing=prop%3Aapp%3A%2Fsoc%23%2523cells&tree=%2Fwork%2Fa%20b&state=fs-1");
  assert.equal(new URLSearchParams(u.split("?")[1]).get("thing"), "prop:app:/soc#%23cells");
});

test("the label under a reply is the hook's line, character for character, live and from a transcript", () => {
  const s = fold(out);
  const notes = s.timeline.map((id) => s.entries[id]).filter((e) => e.kind === "note");
  assert.deepEqual(notes.map((n) => [n.tone, n.text]), [["label", LINE]]);
  const at = s.timeline.findIndex((id) => s.entries[id].tone === "label");
  assert.ok(s.entries[s.timeline[at - 1]].text.startsWith(REPLY), "right under the answer it labels");
  const line = JSON.stringify({ type: "attachment", isSidechain: false, attachment: { type: "hook_system_message", hookName: "Stop", hookEvent: "Stop", content: LINE } });
  const past = fold(core.transcriptEvents(line).events);
  assert.deepEqual(Object.values(past.entries).map((n) => [n.tone, n.text]), [["label", LINE]]);
});

test("no other message is taken for the label, and the chat computes none", () => {
  for (const content of ["Stop says: build finished", "PreToolUse says: atlas label: deterministic", "atlas label: a\nb", "he says: atlas label: deterministic", null]) assert.equal(core.labelLine(content), null, String(content));
  const s = fold(out.filter((o) => o.subtype !== "informational"));
  assert.ok(!Object.values(s.entries).some((e) => e.tone === "label"));
});

test("a relayed answer's card has the hook's words: who, when, the verdict, the words, what it is about", () => {
  const s = upTo((o) => o.type === "control_request" && o.request.tool_name === "Bash");
  const p = s.pending.at(-1);
  assert.ok(core.isRelay(p));
  assert.match(p.reason, /^Store this as the engineer's own answer\? confirm, by Ada, 2031-05-06: "yes, that macro sets the alternate function"\n- idiom:loader:PIN_ALT: /);
  // The lookup's own prompt is an ordinary one.
  const [q] = upTo((o) => o.type === "control_request").pending;
  assert.deepEqual([q.toolName, q.reason, core.isRelay(q)], ["mcp__embarch-atlas__about", undefined, false]);
});

test("what is an answer in the engineer's name: the verb however it is called, or the hook's word for it", () => {
  const bash = (command, reason) => core.isRelay({ toolName: "Bash", input: { command }, reason });
  for (const c of ["embarch-atlas relay answer '{}'", "embarch-atlas --atlas-dir /x relay waive '{}'", "cd fw && embarch-atlas relay answer <<'E'\n{}\nE", "python3 -c 'from embarch_atlas import relay; relay.answer(1, 2)'"]) assert.ok(bash(c), c);
  for (const c of ["embarch-atlas relay open", "embarch-atlas relay draft '{}'", "git log"]) assert.ok(!bash(c), c);
  assert.ok(core.isRelay({ toolName: "Edit", input: {}, reason: "This writes the engineer's own answers by hand, past the checks of `embarch-atlas relay`." }));
  assert.ok(!core.isRelay({ toolName: "Edit", input: {}, reason: "This file is protected" }));
});
