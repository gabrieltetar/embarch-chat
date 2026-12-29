import type { ContextApiUsage, ContextFile, ContextMcpServer, ContextUsage } from "./types";

type Raw = Record<string, unknown>;

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const str = (x: unknown) => (typeof x === "string" ? x : "");
const baseName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
const list = (x: unknown): Raw[] => (Array.isArray(x) ? x.filter((v): v is Raw => !!v && typeof v === "object") : []);

export const mcpServerKey = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

function files(items: Raw[], nameOf: (r: Raw) => string): ContextFile[] {
  return items.map((r) => {
    const p = str(r.path);
    const type = str(r.type) || str(r.source);
    return { name: nameOf(r) || baseName(p), path: p, ...(type ? { type } : {}), tokens: num(r.tokens) };
  });
}

function mcpServers(raw: Raw): ContextMcpServer[] {
  const servers = new Map<string, ContextMcpServer>();
  const at = (key: string, name: string) => {
    const s = servers.get(key) ?? { key, name, tokens: 0, instructions: 0, loaded: 0, tools: 0, deferred: 0 };
    servers.set(key, s);
    return s;
  };
  for (const i of list(raw.mcpInstructions)) {
    const name = str(i.serverName);
    if (!name) continue;
    const s = at(mcpServerKey(name), name);
    s.name = name;
    s.instructions += num(i.tokens);
    s.tokens += num(i.tokens);
  }
  for (const t of list(raw.mcpTools)) {
    const key = str(t.serverName);
    if (!key) continue;
    const s = at(key, key);
    s.tools++;
    if (t.isLoaded === false) s.deferred += num(t.tokens);
    else {
      s.loaded++;
      s.tokens += num(t.tokens);
    }
  }
  return [...servers.values()];
}

function apiUsage(x: unknown): ContextApiUsage | null {
  if (!x || typeof x !== "object") return null;
  const u = x as Raw;
  return { input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens) };
}

export function contextUsageOf(raw: Raw, source: "chat" | "probe"): ContextUsage {
  const skills = Array.isArray(raw.skills) ? list(raw.skills) : list((raw.skills as Raw | undefined)?.skillFrontmatter);
  return {
    totalTokens: num(raw.totalTokens),
    maxTokens: num(raw.maxTokens),
    percentage: num(raw.percentage),
    categories: list(raw.categories).map((c) => ({ name: str(c.name), tokens: num(c.tokens), ...(typeof c.kind === "string" ? { kind: c.kind } : {}) })),
    memoryFiles: files(list(raw.memoryFiles), () => ""),
    skills: files(skills, (r) => str(r.name)),
    agents: files(list(raw.agents), (r) => str(r.agentType) || str(r.name)),
    mcpServers: mcpServers(raw),
    apiUsage: apiUsage(raw.apiUsage),
    source,
  };
}
