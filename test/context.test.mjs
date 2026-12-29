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
fs.chmodSync(FAKE, 0o755);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "embarch-chat-context-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const SAMPLE = {
  totalTokens: 32618,
  maxTokens: 1000000,
  percentage: 3,
  categories: [
    { name: "System prompt", tokens: 2551, kind: "used" },
    { name: "System tools", tokens: 1522, kind: "used" },
    { name: "MCP tools", tokens: 1614, kind: "used" },
    { name: "MCP server instructions", tokens: 2564, kind: "used" },
    { name: "MCP tools (deferred)", tokens: 141788, kind: "deferred" },
    { name: "Custom agents", tokens: 225, kind: "used" },
    { name: "Memory files", tokens: 15633, kind: "used" },
    { name: "Skills", tokens: 8375, kind: "used" },
    { name: "Messages", tokens: 134, kind: "used" },
    { name: "Autocompact buffer", tokens: 33000, kind: "buffer" },
    { name: "Free space", tokens: 934382, kind: "free" },
  ],
  memoryFiles: [
    { path: "/home/u/.claude/CLAUDE.md", type: "User", tokens: 3650 },
    { path: "/work/x/CLAUDE.md", type: "Project", tokens: 907 },
  ],
  mcpTools: [
    { name: "mcp__claude_ai_Notes__search", serverName: "claude_ai_Notes", tokens: 928, isLoaded: true },
    { name: "mcp__claude_ai_Notes__fetch", serverName: "claude_ai_Notes", tokens: 700, isLoaded: false },
    { name: "mcp__embarch-api__build", serverName: "embarch-api", tokens: 650, isLoaded: false },
    { name: "mcp__plugin_desk_desk__day", serverName: "plugin_desk_desk", tokens: 40, isLoaded: true },
  ],
  mcpInstructions: [
    { serverName: "claude.ai Notes", tokens: 589 },
    { serverName: "embarch-api", tokens: 105 },
  ],
  skills: {
    totalSkills: 2,
    includedSkills: 2,
    tokens: 248,
    skillFrontmatter: [
      { name: "atlas-build", source: "userSettings", path: "/home/u/.claude/skills/atlas-build/SKILL.md", tokens: 116 },
      { name: "atlas-update", source: "userSettings", path: "/home/u/.claude/skills/atlas-update/SKILL.md", tokens: 132 },
    ],
  },
  agents: [{ agentType: "reviewer", source: "plugin", path: "/home/u/.claude/plugins/x/agents/reviewer.md", tokens: 94 }],
  apiUsage: { input_tokens: 12, output_tokens: 300, cache_creation_input_tokens: 2000, cache_read_input_tokens: 30000 },
};

test("Claude Code's context usage keeps every file, skill, agent and MCP server with its tokens, and the last call's measured usage", () => {
  const c = core.contextUsageOf(SAMPLE, "chat");
  assert.deepEqual([c.totalTokens, c.maxTokens, c.source], [32618, 1000000, "chat"]);
  assert.equal(c.categories.length, 11);
  assert.deepEqual(c.memoryFiles, [
    { name: "CLAUDE.md", path: "/home/u/.claude/CLAUDE.md", type: "User", tokens: 3650 },
    { name: "CLAUDE.md", path: "/work/x/CLAUDE.md", type: "Project", tokens: 907 },
  ]);
  assert.deepEqual(c.skills.map((s) => [s.name, s.tokens, s.type]), [["atlas-build", 116, "userSettings"], ["atlas-update", 132, "userSettings"]]);
  assert.deepEqual(c.agents, [{ name: "reviewer", path: "/home/u/.claude/plugins/x/agents/reviewer.md", type: "plugin", tokens: 94 }]);
  assert.deepEqual(c.mcpServers, [
    { key: "claude_ai_Notes", name: "claude.ai Notes", tokens: 928 + 589, instructions: 589, loaded: 1, tools: 2, deferred: 700 },
    { key: "embarch-api", name: "embarch-api", tokens: 105, instructions: 105, loaded: 0, tools: 1, deferred: 650 },
    { key: "plugin_desk_desk", name: "plugin_desk_desk", tokens: 40, instructions: 0, loaded: 1, tools: 1, deferred: 0 },
  ], "a server's tools and instructions meet under the name its tools carry");
  assert.deepEqual(c.apiUsage, { input: 12, cacheRead: 30000, cacheWrite: 2000, output: 300 });
});

test("an MCP server's name becomes the key its tools are listed under", () => {
  assert.equal(core.mcpServerKey("claude.ai Notes"), "claude_ai_Notes");
  assert.equal(core.mcpServerKey("plugin:desk:desk"), "plugin_desk_desk");
  assert.equal(core.mcpServerKey("embarch-api"), "embarch-api");
});

test("a recorded answer with no files or servers maps to empty lists, and an answer missing its fields to zeros", () => {
  const line = fs
    .readFileSync(path.join(here, "fixtures", "wire", "controls.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((e) => e.o?.response?.response?.categories);
  const c = core.contextUsageOf(line.o.response.response, "chat");
  assert.deepEqual([c.memoryFiles, c.skills, c.agents, c.mcpServers], [[], [], [], []]);
  assert.equal(c.totalTokens, line.o.response.response.totalTokens);
  assert.deepEqual(c.apiUsage, { input: 534, cacheRead: 0, cacheWrite: 0, output: 6 });
  const bare = core.contextUsageOf({}, "probe");
  assert.deepEqual(bare, { totalTokens: 0, maxTokens: 0, percentage: 0, categories: [], memoryFiles: [], skills: [], agents: [], mcpServers: [], apiUsage: null, source: "probe" });
  assert.deepEqual(core.contextUsageOf({ skills: [{ name: "s", path: "/a/SKILL.md", tokens: 3 }] }, "chat").skills, [{ name: "s", path: "/a/SKILL.md", tokens: 3 }], "skills as a plain list too");
});

function probeFixture(dir) {
  const models = [{ value: "default", resolvedModel: "claude-opus-5-5", supportsEffort: true, supportedEffortLevels: ["low", "high"] }];
  const lines = [
    { d: "in", o: { type: "control_request", request_id: "init-1", request: { subtype: "initialize" } } },
    { d: "out", o: { type: "control_response", response: { subtype: "success", request_id: "init-1", response: { models } } } },
    { d: "in", o: { type: "control_request", request_id: "m-1", request: { subtype: "mcp_status" } } },
    { d: "out", o: { type: "control_response", response: { subtype: "success", request_id: "m-1", response: { mcpServers: [{ name: "embarch-api", status: "connected" }] } } } },
  ];
  const file = path.join(dir, "probe.jsonl");
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

test("the startup probe asks what a message would carry once its servers are up, still sending no message, and hands it over as the probe's", async () => {
  const dir = fs.mkdtempSync(path.join(ROOT, "probe-"));
  const inputLog = path.join(dir, "input.jsonl");
  const env = { ...process.env, FAKE_CLAUDE_FIXTURE: probeFixture(dir), FAKE_CLAUDE_INPUT_LOG: inputLog };
  delete env.EMBARCH_DESK_INTERNAL;
  const logs = [];
  const probes = new core.StartupProbes(() => ({ claudePath: FAKE, log: (l) => logs.push(l) }));
  const got = [];
  probes.get(env, dir, (i) => got.push(i));
  const t0 = Date.now();
  while (!logs.some((l) => l.startsWith("startup probe")) && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 20));
  const last = got.at(-1);
  assert.equal(last.context.source, "probe");
  assert.equal(last.context.totalTokens, 1000);
  assert.deepEqual(last.mcp, [{ name: "embarch-api", status: "connected" }]);
  const inputs = fs.readFileSync(inputLog, "utf8").trim().split("\n").map((l) => JSON.parse(l).o);
  assert.deepEqual(inputs.map((o) => o.request?.subtype ?? o.type), ["initialize", "mcp_status", "get_context_usage"]);
  assert.ok(!inputs.some((o) => o.type === "user"), "no message: no tokens");
  assert.ok(logs.some((l) => /1000 tokens carried/.test(l)), logs.join("\n"));
});

test("a probe's context fills a chat with no process, marked as the probe's", () => {
  const dir = fs.mkdtempSync(path.join(ROOT, "chat-"));
  const chat = new core.Chat({ sessionId: "11111111-2222-4333-8444-555555555556", cwd: dir, claudePath: FAKE, existing: false, idleMs: 60000, env: { ...process.env } });
  const context = core.contextUsageOf(SAMPLE, "probe");
  chat.seedStartup({ models: [], mcp: [], remote: false, remoteByDefault: false, context });
  assert.equal(chat.state.context.source, "probe");
  assert.equal(chat.state.context.memoryFiles.length, 2);
  chat.dispose?.();
});
