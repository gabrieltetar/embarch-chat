// A chat handed to another login with its whole history, through the
// extension (decision 126): two logins whose folder's transcripts are
// linked into one, the chip's data on the page, the hand-off from the page,
// the new session on the other login with the CLI's own fork of the whole
// conversation, the old chat's line, and the window's pick when asked.
// HOME is a scratch folder before anything loads: the window writes
// ~/.config/embarch-chat/logins.json with two logins, and never the real one.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-movehost-"));
const REAL_HOME = process.env.HOME;
process.env.HOME = path.join(SCRATCH, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });

const { PORT_BASE, ScratchDesk, haveDesk } = await import("./scratch-desk.mjs");
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const skip = haveDesk ? false : "EMBARCH_DESK_BIN not set";
const mock = require("./vscode-mock.cjs");
const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "vscode" ? mock.vscode : load.call(this, request, ...rest);
};
const FAKE = path.join(here, "fake-claude.mjs");
const PARENT_FIXTURE = path.join(here, "fixtures", "fork", "6c563cde-6794-42ea-b651-dbbcb0946fdc.jsonl");
const PORT = PORT_BASE + 7;

const waitFor = async (pred, ms = 8000, what = "condition") => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

let desk, ext, context, chatView, folder, WORK, PERSONAL;
const calls = () => fs.readFileSync(process.env.FAKE_CLAUDE_ARGS_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const lastSnapshot = () => [...chatView.webview.posted].reverse().find((m) => m.t === "snapshot");
const stateFile = () => path.join(process.env.HOME, ".config", "embarch-chat", "logins.json");

before(async () => {
  if (skip) return;
  folder = path.join(SCRATCH, "repo");
  fs.mkdirSync(folder);
  // Two logins whose projects/<folder> link to one shared folder, as claude-login links EmbArch's.
  WORK = path.join(SCRATCH, "home", ".claude-work");
  PERSONAL = path.join(SCRATCH, "home", ".claude-personal");
  const slug = folder.replace(/[^a-zA-Z0-9]/g, "-");
  const shared = path.join(SCRATCH, "shared", slug);
  fs.mkdirSync(shared, { recursive: true });
  for (const d of [WORK, PERSONAL]) {
    fs.mkdirSync(path.join(d, "projects"), { recursive: true });
    fs.symlinkSync(shared, path.join(d, "projects", slug));
  }
  process.env.CLAUDE_CONFIG_DIR = PERSONAL;
  process.env.FAKE_CLAUDE_ARGS_LOG = path.join(SCRATCH, "args.jsonl");
  desk = await new ScratchDesk(path.join(SCRATCH, "desk"), PORT, PERSONAL).start();
  fs.chmodSync(FAKE, 0o755);
  Object.assign(mock.state.config, {
    "embarchChat.claudePath": FAKE,
    "embarchChat.deskUrl": desk.url,
    "embarchChat.deskTokenPath": desk.tokenPath,
    "embarchUi.port": 1,
    "embarchChat.chatLocation": "sidebar",
    "embarchChat.promptuPath": path.join(SCRATCH, "no-promptu"),
    "embarchChat.startupProbe": false,
    "embarchChat.assistant": false,
    "embarchChat.logins": { work: { configDir: WORK, color: "charts.orange" }, personal: { configDir: PERSONAL, color: "charts.blue" } },
    "embarchChat.folderRules": [{ folder, login: "personal" }],
  });
  mock.state.folders = [folder];
  ext = require("../dist/extension.js");
  context = { subscriptions: [], extensionUri: mock.vscode.Uri.file(root), workspaceState: new mock.Memento(), globalState: new mock.Memento() };
  ext.activate(context);
  chatView = new mock.FakeView();
  mock.state.providers.get("embarchChat.chat").provider.resolveWebviewView(chatView);
  chatView.webview.fromPage({ t: "ready" });
});

after(async () => {
  if (ext) ext.deactivate();
  for (const d of context?.subscriptions ?? []) d.dispose?.();
  await desk?.stop();
  Module._load = load;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.FAKE_CLAUDE_ARGS_LOG;
  process.env.HOME = REAL_HOME;
  fs.rmSync(SCRATCH, { recursive: true, force: true });
});

test("a chat goes to the other login with its whole conversation, in its own panel; the old one stays on its login", { skip }, async () => {
  process.env.FAKE_CLAUDE_FIXTURE = path.join(here, "fixtures", "wire", "forkparent.jsonl");
  mock.state.quickPick = async (items) => items.find((i) => i.label.includes("Untracked"));
  await mock.state.commands.get("embarchChat.newChat")();
  const parent = await waitFor(() => lastSnapshot()?.header?.untracked && lastSnapshot().state.sessionId, 5000, "the chat");
  const first = lastSnapshot();
  assert.equal(first.view.login.label, "personal", "the folder rule's login");
  assert.equal(first.view.login.color, "charts.blue");
  assert.deepEqual(first.view.login.targets, [{ label: "work", color: "charts.orange" }], "the chip offers work");
  const n0 = chatView.webview.posted.length;
  const results = () => chatView.webview.posted.slice(n0).filter((m) => m.t === "event" && m.e.type === "result").length;
  chatView.webview.fromPage({ t: "send", text: "Remember the word PELICAN. Reply with just: noted" });
  await waitFor(() => results() >= 1, 5000, "the first turn");
  chatView.webview.fromPage({ t: "send", text: "Also remember the word OTTER. Reply with just: noted" });
  await waitFor(() => results() >= 2, 5000, "the second turn");
  assert.equal(calls().at(-1).env.CLAUDE_CONFIG_DIR, PERSONAL);
  // Claude's transcript of it, in the folder both logins share.
  const text = fs.readFileSync(PARENT_FIXTURE, "utf8").replaceAll("6c563cde-6794-42ea-b651-dbbcb0946fdc", parent).replaceAll("/work/rec/fork", folder);
  fs.writeFileSync(path.join(PERSONAL, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), `${parent}.jsonl`), text);
  const last = text.trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.uuid && (l.type === "user" || l.type === "assistant")).at(-1).uuid;

  process.env.FAKE_CLAUDE_FIXTURE = path.join(here, "fixtures", "wire", "fork.jsonl");
  const n1 = chatView.webview.posted.length;
  const since = (pred) => chatView.webview.posted.slice(n1).find(pred);
  chatView.webview.fromPage({ t: "moveLogin", to: "work", moveWindow: true });
  const snap = await waitFor(() => since((m) => m.t === "snapshot" && m.state.sessionId !== parent), 5000, "the new session in the panel");
  const moved = snap.state.sessionId;
  const texts = snap.state.timeline.map((id) => snap.state.entries[id]).filter((e) => e.kind === "user" || e.kind === "text").map((e) => e.text);
  assert.deepEqual(texts.slice(0, 2), ["Remember the word PELICAN. Reply with just: noted", "noted"], "the whole conversation above");
  assert.ok(texts.includes("Also remember the word OTTER. Reply with just: noted"));
  // The line was written before the panel turned to it: it comes in the snapshot.
  const notes = Object.values(snap.state.entries).filter((e) => e.kind === "note").map((e) => e.text);
  assert.ok(notes.some((t) => /^Handed off from personal to work, with the whole conversation\.$/.test(t)), notes.join("\n"));
  assert.equal(snap.view.login.label, "work", "its chip names work");
  assert.equal(JSON.parse(fs.readFileSync(stateFile(), "utf8")).sessions[moved], "work", "on record for every later resume");
  assert.equal(JSON.parse(fs.readFileSync(stateFile(), "utf8")).sessions[parent], "personal", "the old chat keeps its own");
  // The window's pick followed, as asked.
  const status = mock.state.statusItems?.find?.((s) => s.id === "embarchChat.login");
  if (status) assert.match(status.text, /work/);
  assert.equal(context.workspaceState.get("embarchChat.login"), "work");

  // Its first message runs the CLI's own fork of the whole conversation, on work.
  chatView.webview.fromPage({ t: "send", text: "Which words did I ask you to remember? Reply with the words only." });
  await waitFor(() => since((m) => m.t === "event" && m.e.type === "result"), 5000, "the new session's first turn");
  const run = calls().filter((c) => c.argv.includes("--fork-session")).at(-1);
  assert.ok(run.argv.includes(`--resume=${parent}`));
  assert.equal(run.argv[run.argv.indexOf("--session-id") + 1], moved);
  assert.equal(run.argv[run.argv.indexOf("--resume-session-at") + 1], last, "at the conversation's last message");
  assert.equal(run.env.CLAUDE_CONFIG_DIR, WORK, "on the other login");
});

test("a login the chat's view does not offer moves nothing", { skip }, async () => {
  const before = lastSnapshot().state.sessionId;
  const n = chatView.webview.posted.length;
  chatView.webview.fromPage({ t: "moveLogin", to: "nobody" });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!chatView.webview.posted.slice(n).some((m) => m.t === "snapshot" && m.state.sessionId !== before), "nothing started");
});
