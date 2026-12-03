// last_session: the previous session's last turns, read from synthetic transcripts in a temp projects/ tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";

const core = createRequire(import.meta.url)("../test-out/core.js");

const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";
const tmp = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "ls-"));
const line = (o) => JSON.stringify(o);
const user = (t) => line({ type: "user", message: { role: "user", content: t } });
const asst = (...blocks) => line({ type: "assistant", message: { role: "assistant", content: blocks } });
const write = (root, cwd, id, lines, ageMs) => {
  const dir = core.projectDir(cwd, root);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, lines.join("\n") + "\n");
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(f, t, t);
  return f;
};
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "ignore" });

test("the previous session's last turns, tool calls and pending background work, oldest first", () => {
  const root = tmp(), cwd = tmp();
  write(root, cwd, OLD, [
    user("first question"),
    asst({ type: "text", text: "first answer" }),
    user("run the build"),
    asst({ type: "tool_use", id: "t1", name: "Bash", input: { command: "make all " + "x".repeat(500), run_in_background: true } }),
    asst({ type: "tool_use", id: "t2", name: "Monitor", input: { description: "watch the log" } }),
    asst({ type: "tool_use", id: "t3", name: "Agent", input: { description: "side job", run_in_background: true } }),
    line({ type: "user", message: { role: "user", content: "<task-notification><tool-use-id>t3</tool-use-id><status>completed</status></task-notification>" } }),
    asst({ type: "text", text: "waiting on the build" }),
  ], 3_600_000);
  const s = core.lastSession({ cwd, turns: 2, root });
  assert.equal(s.sessionId, OLD);
  assert.deepEqual(s.items.map((i) => i.kind), ["user", "tool", "tool", "tool", "assistant"]);
  assert.ok(s.items[1].text.startsWith("Bash: ") && s.items[1].text.length < 400, "a tool call is its name and the start of its input");
  assert.ok(s.pending[0].startsWith("Bash: make all"));
  assert.equal(s.pending[1], "Monitor: watch the log");
  assert.equal(s.pending.length, 2, "the finished agent is not pending");
  assert.match(core.formatLastSession(s), /\[assistant\] waiting on the build/);
});

test("never the current session: by id when given", () => {
  const root = tmp(), cwd = tmp();
  write(root, cwd, OLD, [user("old one"), asst({ type: "text", text: "a" })], 3_600_000);
  write(root, cwd, NEW, [user("this session"), asst({ type: "text", text: "b" })], 1_000);
  const s = core.lastSession({ cwd, root, currentSessionId: NEW });
  assert.equal(s.sessionId, OLD);
  assert.equal(core.lastSession({ cwd, root, currentSessionId: OLD }).sessionId, NEW, "the id decides, not the age");
});

test("never the current session: without an id, a file still being written is refused", () => {
  const root = tmp(), cwd = tmp();
  write(root, cwd, OLD, [user("old one")], 3_600_000);
  write(root, cwd, NEW, [user("being written")], 1_000);
  assert.equal(core.lastSession({ cwd, root }).sessionId, OLD);
  const only = tmp();
  write(root, only, NEW, [user("being written")], 1_000);
  assert.equal(core.lastSession({ cwd: only, root }), null);
  assert.match(core.formatLastSession(null), /No previous session/);
});

test("from a worktree, a session filed under the main clone's folder is found; the worktree's own folder first", () => {
  const root = tmp(), main = tmp(), wt = path.join(tmp(), "wt");
  git(main, "init", "-q");
  git(main, "commit", "-q", "--allow-empty", "-m", "x");
  git(main, "worktree", "add", "-q", "-b", "b", wt);
  assert.equal(core.mainClone(wt), main);
  assert.equal(core.mainClone(main), null);
  write(root, main, OLD, [user("from the main clone")], 3_600_000);
  const s = core.lastSession({ cwd: wt, root });
  assert.equal(s.sessionId, OLD);
  assert.equal(s.folder, "main-clone");
  write(root, wt, NEW, [user("from the worktree")], 3_600_000);
  assert.equal(core.lastSession({ cwd: wt, root }).sessionId, NEW);
});

test("the MCP tool answers for the chat's folder, and never with the chat's own session", async () => {
  const root = tmp(), cwd = tmp();
  write(root, cwd, OLD, [user("hello"), asst({ type: "text", text: "hi there" })], 3_600_000);
  write(root, cwd, NEW, [user("live")], 1_000);
  const server = core.mcpServer({ name: "p", version: "0" }, [{ ...core.LAST_SESSION_TOOL, call: core.lastSessionCall(cwd, NEW, root) }]);
  const r = await server({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "last_session", arguments: { turns: 1 } } });
  const text = r.result.content[0].text;
  assert.match(text, /hi there/);
  assert.doesNotMatch(text, /live/);
});

test("a chat on a configDir login reads that login's projects/ folder, not the host's", async () => {
  const login = tmp(), host = tmp(), cwd = tmp();
  const chat = new core.Chat({ sessionId: NEW, cwd, claudePath: "unused", existing: false, idleMs: 60000, env: { ...process.env, CLAUDE_CONFIG_DIR: login } });
  assert.equal(chat.projectsRoot, path.join(login, "projects"));
  write(chat.projectsRoot, cwd, OLD, [user("on the login"), asst({ type: "text", text: "login answer" })], 3_600_000);
  write(path.join(host, "projects"), cwd, "33333333-3333-4333-8333-333333333333", [user("on the host"), asst({ type: "text", text: "host answer" })], 3_600_000);
  const server = core.mcpServer({ name: "p", version: "0" }, [{ ...core.LAST_SESSION_TOOL, call: core.lastSessionCall(cwd, chat.sessionId, chat.projectsRoot) }]);
  const r = await server({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "last_session", arguments: {} } });
  const text = r.result.content[0].text;
  assert.match(text, /login answer/);
  assert.doesNotMatch(text, /host answer/);
});

const deskStub = (behaviour) => {
  const calls = [];
  return { calls, addLine: async (sid, text, kind) => { calls.push({ sid, text, kind }); return behaviour(); } };
};
const seeded = () => {
  const root = tmp(), cwd = tmp();
  write(root, cwd, OLD, [
    user("fix the parser"),
    asst({ type: "tool_use", id: "t1", name: "Bash", input: { command: "make", run_in_background: true } }),
    asst({ type: "text", text: "waiting on the build" }),
  ], 3_600_000);
  return { root, cwd };
};

test("handoff: true posts one handoff line on the session's item and prints the same reading", async () => {
  const { root, cwd } = seeded();
  const desk = deskStub(() => ({ tile: "t" }));
  const plain = await core.lastSessionCall(cwd, NEW, root)({});
  const text = await core.lastSessionCall(cwd, NEW, root, desk)({ handoff: true });
  assert.ok(text.startsWith(plain));
  assert.equal(desk.calls.length, 1);
  assert.equal(desk.calls[0].sid, NEW);
  assert.equal(desk.calls[0].kind, "handoff");
  assert.match(desk.calls[0].text, /fix the parser/);
  assert.match(desk.calls[0].text, /waiting on the build/);
  assert.match(desk.calls[0].text, /Pending: Bash: make/);
  assert.match(text, /Handoff line written/);
});

test("without handoff the tool posts nothing", async () => {
  const { root, cwd } = seeded();
  const desk = deskStub(() => ({}));
  await core.lastSessionCall(cwd, NEW, root, desk)({});
  await core.lastSessionCall(cwd, NEW, root, desk)({ handoff: false });
  assert.equal(desk.calls.length, 0);
});

test("a desk that is down or refuses the line leaves the reading and says so", async () => {
  const { root, cwd } = seeded();
  const plain = await core.lastSessionCall(cwd, NEW, root)({});
  const down = deskStub(() => { throw new core.DeskError("desk unreachable: ECONNREFUSED", 0); });
  const text = await core.lastSessionCall(cwd, NEW, root, down)({ handoff: true });
  assert.ok(text.startsWith(plain));
  assert.match(text, /Handoff line not written: desk unreachable/);
  const none = await core.lastSessionCall(cwd, NEW, root, undefined)({ handoff: true });
  assert.match(none, /Handoff line not written: no desk/);
});

test("a session with no item gets the desk's held answer reported back", async () => {
  const { root, cwd } = seeded();
  const desk = deskStub(() => ({ held: true }));
  assert.match(await core.lastSessionCall(cwd, NEW, root, desk)({ handoff: true }), /held by the desk/);
});

test("the handoff line goes to the desk the folder rule names, not the default", async () => {
  const { root, cwd } = seeded();
  const hits = [];
  const mk = (name) => http.createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { hits.push({ name, url: req.url, body: b }); res.setHeader("content-type", "application/json"); res.end("{}"); }); });
  const second = mk("second"), dflt = mk("default");
  await Promise.all([second, dflt].map((s) => new Promise((r) => s.listen(0, "127.0.0.1", r))));
  const tokenPath = path.join(tmp(), "token");
  fs.writeFileSync(tokenPath, "tok");
  const url = (s) => `http://127.0.0.1:${s.address().port}`;
  const rules = [{ folder: cwd, login: "work", desk: "other" }];
  const desks = { other: { url: url(second), tokenPath } };
  const ep = core.folderDeskEndpoint(rules, desks, [cwd], url(dflt), tokenPath, {});
  assert.equal(ep.url, url(second));
  await core.lastSessionCall(cwd, NEW, root, new core.DeskClient({ baseUrl: ep.url, tokenPath: ep.tokenPath }))({ handoff: true });
  assert.ok(hits.length >= 1);
  assert.ok(hits.every((h) => h.name === "second"));
  const none = core.folderDeskEndpoint(rules, desks, [tmp()], url(dflt), tokenPath, {});
  assert.equal(none.url, url(dflt));
  second.close();
  dflt.close();
});

test("last_session no longer claims to be read-only", () => {
  assert.equal(core.LAST_SESSION_TOOL.annotations.readOnlyHint, false);
  assert.match(core.LAST_SESSION_TOOL.description, /handoff/);
});
