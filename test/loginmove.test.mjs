// A chat handed to another login with its whole history (decision 126): the
// login a hand-off's new session goes on record with, the colour a login is
// drawn in, which logins a chat may move to (both keep the folder's
// transcripts in one place), and where the fork resumes.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const require = createRequire(import.meta.url);
const core = require("../test-out/core.js");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-move-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = path.join(ROOT, "claude");
const sid = () => crypto.randomUUID();
const empty = () => ({ logins: {}, folders: {}, sessions: {} });
const WORK = path.join(ROOT, "work");
const PERSONAL = path.join(ROOT, "personal");
const two = { work: { configDir: WORK }, personal: { configDir: PERSONAL } };

test("a hand-off's new session goes on its target, over the chat it carries on from; its own record still wins", () => {
  const [old, fresh] = [sid(), sid()];
  const s = { ...empty(), sessions: { [old]: "personal" } };
  assert.deepEqual(core.chatLogin(s, fresh, old, "personal", two, "work"), { login: "work", recorded: false });
  assert.deepEqual(core.chatLogin(s, old, null, "work", two, "work"), { login: "personal", recorded: true }, "a chat on record keeps its login");
  assert.deepEqual(core.chatLogin(s, fresh, old, "personal", two, "gone"), { login: "personal", recorded: false }, "a target no longer configured is no target");
  const file = path.join(ROOT, "state", "logins.json");
  assert.equal(core.resolveChatLogin(file, fresh, old, "personal", two, true, "work"), "work");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).sessions[fresh], "work", "on record, so a resume runs on it");
  assert.equal(core.resolveChatLogin(file, fresh, old, "personal", two, true), "work", "and stays there without the target");
});

test("ChatManager starts a hand-off's chat on its target's folder", () => {
  const file = path.join(ROOT, "state2", "logins.json");
  const settings = () => ({
    claudePath: "/bin/false",
    idleMs: 60_000,
    log: () => {},
    env: (id, from, keep, to) => core.loginEnv({}, two[core.resolveChatLogin(file, id, from, "personal", two, keep, to)], null),
  });
  const m = new core.ChatManager(settings);
  const old = m.create(sid(), ROOT, null, null);
  assert.equal(old.chat.opts.env.CLAUDE_CONFIG_DIR, PERSONAL);
  const moved = m.create(sid(), ROOT, null, null, { fork: { from: old.chat.sessionId, at: sid() }, login: "work" });
  assert.equal(moved.chat.opts.env.CLAUDE_CONFIG_DIR, WORK, "not the fork parent's");
  m.dispose();
});

test("a login's colour is a theme colour id or nothing, and maps to VS Code's CSS variable", () => {
  assert.equal(core.loginColor({ color: "charts.orange" }), "charts.orange");
  assert.equal(core.loginColor({ color: "terminal.ansiBrightBlue" }), "terminal.ansiBrightBlue");
  assert.equal(core.loginColor({ color: "red; background: url(x)" }), null, "never CSS of its own");
  assert.equal(core.loginColor({ color: "#ff0000" }), null);
  assert.equal(core.loginColor({}), null);
  assert.equal(core.loginColor(undefined), null);
  assert.equal(core.colorVar("charts.orange"), "--vscode-charts-orange");
});

/** Two login folders whose `projects/<folder>` for `cwd` both link to one shared folder, or each hold their own. */
function logins(shared) {
  const base = fs.mkdtempSync(path.join(ROOT, "l-"));
  const cwd = path.join(base, "repo");
  const w = path.join(base, ".claude-work");
  const p = path.join(base, ".claude-personal");
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  for (const d of [w, p]) fs.mkdirSync(path.join(d, "projects"), { recursive: true });
  if (shared) {
    const s = path.join(base, "shared", slug);
    fs.mkdirSync(s, { recursive: true });
    fs.symlinkSync(s, path.join(w, "projects", slug));
    fs.symlinkSync(s, path.join(p, "projects", slug));
  } else {
    fs.mkdirSync(path.join(w, "projects", slug));
    fs.mkdirSync(path.join(p, "projects", slug));
  }
  return { cwd, cfg: { work: { configDir: w }, personal: { configDir: p }, box: { container: { record: "/x/container.toml" } } } };
}

test("a chat may move only to a host login that keeps the folder's transcripts where its own does", () => {
  const shared = logins(true);
  assert.deepEqual(core.moveTargets("personal", shared.cwd, shared.cfg), ["work"], "the container login is never a target");
  assert.deepEqual(core.moveTargets("work", shared.cwd, shared.cfg), ["personal"]);
  const apart = logins(false);
  assert.deepEqual(core.moveTargets("personal", apart.cwd, apart.cfg), [], "a client repo's transcripts are kept apart");
  assert.deepEqual(core.moveTargets("box", shared.cwd, shared.cfg), [], "a container chat moves nowhere");
  assert.deepEqual(core.moveTargets("default", shared.cwd, shared.cfg), [], "a login no setting names");
  assert.deepEqual(core.moveTargets("personal", path.join(shared.cwd, "never-run"), shared.cfg), [], "a folder neither login has linked yet");
  assert.equal(core.moveTargets("personal", shared.cwd, { personal: shared.cfg.personal }).length, 0, "one login: nothing to move to");
});

test("the fork resumes at the main conversation's last message, a limit's made-up reply included", () => {
  const f = path.join(ROOT, "t.jsonl");
  const [u1, a1, side, u2, lim] = [sid(), sid(), sid(), sid(), sid()];
  const rows = [
    { type: "summary", summary: "x" },
    { type: "user", uuid: u1, parentUuid: null, message: { role: "user", content: "hi" } },
    { type: "assistant", uuid: a1, parentUuid: u1, message: { role: "assistant", content: [{ type: "text", text: "hello" }] } },
    { type: "user", uuid: u2, parentUuid: a1, message: { role: "user", content: "more" } },
    { type: "assistant", uuid: lim, parentUuid: u2, error: "rate_limit", isApiErrorMessage: true, message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "You've hit your 5-hour limit" }] } },
    { type: "assistant", uuid: side, parentUuid: lim, isSidechain: true, message: { role: "assistant", content: [] } },
    { type: "system", uuid: sid(), parentUuid: lim, subtype: "x" },
  ];
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(core.endPoint(f), lim);
  fs.writeFileSync(f, JSON.stringify(rows[0]) + "\n");
  assert.equal(core.endPoint(f), null, "no message yet");
});
