// A login whose sign-in has expired (decision 125): the CLI's failure read
// from a warm-up's error and a chat turn's reply, the mark that stops the
// warm-ups and goes once the login's credentials are written again, and the
// message the expiry stopped, sent again once. signedout.jsonl is
// refreshlock.jsonl with the reply the CLI made up when the owner's second
// login could no longer be refreshed (CLI 2.1.322, `error:
// "authentication_failed"`), as its transcript holds it.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const core = require("../test-out/core.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(here, "fake-claude.mjs");
const fixture = (n) => path.join(here, "fixtures", "wire", `${n}.jsonl`);
fs.chmodSync(FAKE, 0o755);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-signin-"));
const tmp = (prefix) => fs.mkdtempSync(path.join(ROOT, prefix));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const MIN = 60_000;
const MEASURED = "Failed to authenticate: OAuth session expired and could not be refreshed";
const waitFor = async (pred, ms = 5000) => {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A fake login folder: its credentials' expiry and mtime as the test sets them. */
function fakeLogin(expiresAt, mtime = 1) {
  const l = { expiresAt, mtime };
  l.deps = { expiry: () => l.expiresAt, mtime: () => l.mtime, pollMs: 5 };
  return l;
}

// ------------------------------------------------------------ what counts as signed out

test("the CLI's words for an expired sign-in are read from a warm-up's error; the refresh lock's are not", () => {
  assert.equal(core.isSignedOutText(MEASURED), true);
  assert.equal(core.isSignedOutText("Not logged in · Please run /login"), true);
  assert.equal(core.isSignedOutText("Failed to refresh OAuth token: another Claude Code process is refreshing it or exited mid-refresh."), false);
  assert.equal(core.isSignedOutText("claude exited 1"), false);
  assert.equal(core.isSignedOutText(null), false);
});

test("a turn's reply is the sign-in failure by its error field, or by the words in a made-up reply only", () => {
  const reply = (text, extra = {}, model = "<synthetic>") => ({ type: "assistant", message: { model, content: [{ type: "text", text }] }, ...extra });
  assert.equal(core.isSignInError(reply(MEASURED, { error: "authentication_failed" })), true);
  assert.equal(core.isSignInError(reply("anything", { error: "authentication_failed" })), true);
  assert.equal(core.isSignInError(reply(MEASURED)), true, "the words in a made-up reply");
  assert.equal(core.isSignInError(reply(`The log says "${MEASURED}".`, {}, "claude-opus-4-1")), false, "Claude quoting them");
  assert.equal(core.isSignInError({ type: "user", message: { content: [{ type: "text", text: MEASURED }] } }), false, "the owner quoting them");
  assert.equal(core.isSignInError(reply("Failed to refresh OAuth token: another Claude Code process is refreshing it", { error: "server_error" })), false, "the refresh lock (105)");
});

// ------------------------------------------------------------ the mark

test("a marked login goes once its credentials are written again with a token not due, and says it signed in", async () => {
  const l = fakeLogin(0, 10);
  const s = new core.SignIns(l.deps);
  const changed = [];
  const signedIn = [];
  s.on("changed", (d) => changed.push(d));
  s.on("signedIn", (d) => signedIn.push(d));
  s.mark("/login/a", MEASURED);
  s.mark("/login/a", MEASURED);
  assert.equal(s.expired("/login/a"), true);
  assert.equal(s.expired("/login/b"), false);
  assert.deepEqual(changed, ["/login/a"], "marked once");
  // The failed refresh writes the file again, still due: still marked.
  l.mtime = 11;
  s.check();
  assert.equal(s.expired("/login/a"), true);
  // The sign-in writes a fresh token.
  l.mtime = 12;
  l.expiresAt = Date.now() + 8 * 60 * MIN;
  await waitFor(() => !s.expired("/login/a"));
  assert.deepEqual(signedIn, ["/login/a"]);
  assert.deepEqual(changed, ["/login/a", "/login/a"]);
  s.dispose();
});

test("a token the server refused before its expiry stays marked until the file is written again", () => {
  const l = fakeLogin(Date.now() + 60 * MIN, 10);
  const s = new core.SignIns(l.deps);
  s.mark("/login/a", MEASURED);
  s.check();
  assert.equal(s.expired("/login/a"), true, "fresh by its expiry, but not written since");
  l.mtime = 11;
  s.check();
  assert.equal(s.expired("/login/a"), false);
  s.dispose();
});

test("a turn on the login that answered clears the mark; a sign-in started from the menu waits on its terminal", () => {
  const l = fakeLogin(0, 10);
  const s = new core.SignIns(l.deps);
  const signedIn = [];
  s.on("signedIn", (d) => signedIn.push(d));
  s.answered("/login/a");
  assert.deepEqual(signedIn, [], "nothing marked: nothing to clear");
  s.mark("/login/a", MEASURED);
  s.answered("/login/a");
  assert.equal(s.expired("/login/a"), false);
  assert.deepEqual(signedIn, ["/login/a"]);
  // Signed in, but to the wrong account: Sign in again from the menu.
  l.expiresAt = Date.now() + 60 * MIN;
  s.started("/login/a");
  assert.equal(s.signing("/login/a"), true);
  assert.equal(s.expired("/login/a"), false);
  s.check();
  assert.equal(s.signing("/login/a"), true, "not written since it started");
  l.mtime = 11;
  s.check();
  assert.equal(s.signing("/login/a"), false);
  assert.deepEqual(signedIn, ["/login/a"], "a login that was not marked signs nothing in again");
  s.dispose();
});

test("the terminal's command quotes a path with spaces, and uses PowerShell's call operator on Windows", () => {
  assert.equal(core.signInCommand("claude", "linux"), "claude auth login");
  assert.equal(core.signInCommand("/opt/my tools/claude", "linux"), "'/opt/my tools/claude' auth login");
  assert.equal(core.signInCommand("C:\\Program Files\\claude.exe", "win32"), "& 'C:\\Program Files\\claude.exe' auth login");
});

// ------------------------------------------------------------ the gate (105)

test("a login whose sign-in has expired gets no warm-up: a chat does not wait, Haiku stays quiet", async () => {
  const dir = tmp("login-");
  fs.writeFileSync(path.join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { expiresAt: 0 } }));
  const env = { CLAUDE_CONFIG_DIR: dir };
  let warms = 0;
  const failed = [];
  const out = new Set();
  const gate = new core.LoginGate({
    warm: async () => (warms++, MEASURED),
    log: () => {},
    signedOut: (d) => out.has(d),
    failed: (d, err) => {
      failed.push([d, err]);
      if (core.isSignedOutText(err)) out.add(d);
    },
  });
  await gate.wait(env);
  assert.equal(warms, 1, "the first warm-up runs, and fails");
  assert.deepEqual(failed, [[dir, MEASURED]]);
  assert.equal(gate.wait(env), null, "then nothing waits");
  assert.equal(gate.quiet(env), true);
  await sleep(20);
  assert.equal(warms, 1, "and no warm-up starts again");
});

// ------------------------------------------------------------ the chat

function makeChat(name, opts = {}) {
  const dir = tmp("chat-");
  const argsLog = path.join(dir, "args.jsonl");
  const inputLog = path.join(dir, "input.jsonl");
  const log = [];
  const chat = new core.Chat({
    sessionId: "11111111-2222-4333-8444-555555555555",
    cwd: dir,
    claudePath: FAKE,
    existing: false,
    idleMs: 60000,
    env: { ...process.env, FAKE_CLAUDE_FIXTURE: fixture(name), FAKE_CLAUDE_ARGS_LOG: argsLog, FAKE_CLAUDE_INPUT_LOG: inputLog },
    log: (l) => log.push(l),
    signedOut: opts.signedOut,
  });
  const notes = () => Object.values(chat.state.entries).filter((e) => e.kind === "note").map((e) => e.text);
  return { chat, inputs: () => lines(inputLog).map((l) => l.o), log, notes };
}

test("a turn that ends on the expired sign-in marks the login; signed in, the message goes again, once", async () => {
  let marked = 0;
  const { chat, inputs, notes, log } = makeChat("signedout", { signedOut: () => marked++ });
  const ended = [];
  chat.on("turn", (o) => ended.push(o));
  chat.send("Reply with just: ok");
  await waitFor(() => ended.length === 1);
  assert.equal(marked, 1);
  assert.equal(chat.waitsOnSignIn, true);
  assert.ok(notes().includes(core.SIGNED_OUT_RESEND_NOTE));
  assert.equal(inputs().filter((l) => l.type === "user").length, 1, "nothing goes before the sign-in");
  chat.afterSignIn("personal is someone@example.com");
  await waitFor(() => ended.length === 2);
  const users = inputs().filter((l) => l.type === "user");
  assert.equal(users.length, 2);
  assert.deepEqual(users[1].message, users[0].message, "the same message");
  assert.notEqual(users[1].uuid, users[0].uuid, "under its own uuid");
  assert.ok(notes().includes(core.signedInNote("personal is someone@example.com", true)));
  assert.equal(chat.waitsOnSignIn, false);
  assert.ok(log.some((l) => /sent again after the sign-in/.test(l)));
  // A second sign-in sends nothing.
  chat.afterSignIn("personal is someone@example.com");
  await sleep(100);
  assert.equal(inputs().filter((l) => l.type === "user").length, 2);
  chat.dispose();
});

test("the owner sent again after the failure: the sign-in sends nothing again, and says so", async () => {
  const { chat, inputs, notes, log } = makeChat("signedout", { signedOut: () => {} });
  chat.send("Reply with just: ok");
  await new Promise((r) => chat.once("turn", r));
  chat.send("Reply with just: ok");
  await new Promise((r) => chat.once("turn", r));
  const before = inputs().filter((l) => l.type === "user").length;
  chat.afterSignIn("personal is someone@example.com");
  await sleep(100);
  assert.equal(inputs().filter((l) => l.type === "user").length, before);
  assert.ok(notes().includes(core.signedInNote("personal is someone@example.com", false)));
  assert.ok(log.some((l) => /not sent again after the sign-in: the owner sent since/.test(l)));
  chat.dispose();
});
