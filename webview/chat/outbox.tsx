import type { ChatState, McpServer } from "../../src/wire/reducer";
import type { ContextFile, ContextMcpServer, ContextUsage } from "../../src/wire/types";
import { cacheClock } from "../../src/wire/limits";
import { mcpServerKey } from "../../src/wire/contextUsage";
import { CHARS_PER_TOKEN, Outbox, OutboxKind, OutboxRow, tokensText } from "../../src/wire/outbox";
import { vscodeApi } from "../shared/vscode";
import { useNow } from "./clock";
import { RailPop } from "./rail";

const post = (m: unknown) => vscodeApi.postMessage(m);

const KIND_LABEL: Record<OutboxKind, string> = { selection: "Selection", file: "Open file", terminal: "Terminal", image: "Image", mention: "@ file" };

const approx = (n: number) => `≈ ${tokensText(n)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function outboxSummary(o: Outbox, carried: number | null = null): string {
  const all = carried === null ? "" : `; ${approx(carried + o.tokens)} in all with what every message carries`;
  if (!o.going && !o.words) return `nothing goes yet${all}`;
  const items = o.going ? plural(o.going, "item") : "no items";
  return `${items}, ${approx(o.tokens)} tokens${o.unknown ? `, ${o.unknown} more counted once sent` : ""}${all}`;
}

export function draftNote(o: Outbox, promptu: boolean, busy: boolean): string | null {
  switch (o.draft) {
    case "aside":
      return "A side question goes aside, alone: what is listed waits for the next message.";
    case "page":
      return "The panel answers this command itself: nothing goes to Claude, and what is listed waits.";
    case "command":
      return "A command goes alone: the selection and terminals wait for the next message; images and @ files go with it.";
  }
  if (promptu) return "Enter runs Promptu first: what is listed goes with the prompt it writes.";
  if (busy) return "Claude is working: the message waits above the input until Claude takes it, and what is listed goes with it.";
  return null;
}

function costText(r: OutboxRow): string {
  if (r.status === "sent") return "—";
  if (r.tokens === null) return r.status === "goes" ? "once sent" : "";
  return approx(r.tokens);
}

function statusText(r: OutboxRow): string | null {
  switch (r.status) {
    case "waits":
      return "waits";
    case "sent":
      return "sent earlier";
    case "off":
      return "off";
    default:
      return null;
  }
}

const shortPath = (p: string, cwd: string) => (cwd && p.startsWith(cwd + "/") ? p.slice(cwd.length + 1) : p.replace(/^\/home\/[^/]+\//, "~/"));

const MEMORY_FILES = "Memory files";
const SKILLS = "Skills";
const AGENTS = "Custom agents";
const MCP_TOOLS = "MCP tools";
const MCP_INSTRUCTIONS = "MCP server instructions";
const MESSAGES = "Messages";
const CATEGORY_LABEL: Record<string, string> = { [MESSAGES]: "The conversation so far" };

export interface McpLine {
  key: string;
  name: string;
  tokens: number;
  instructions: number;
  loaded: number;
  tools: number;
  deferred: number;
  status: string | null;
  own: boolean;
}

export function mcpLines(usage: ContextMcpServer[], status: McpServer[]): McpLine[] {
  const byKey = new Map<string, McpLine>();
  for (const u of usage) byKey.set(u.key, { ...u, status: null, own: false });
  for (const m of status) {
    const key = mcpServerKey(m.name);
    const line = byKey.get(key) ?? { key, name: m.name, tokens: 0, instructions: 0, loaded: 0, tools: m.tools ?? 0, deferred: 0, status: null, own: false };
    byKey.set(key, { ...line, name: m.name, status: m.status, own: m.source === "sdk" });
  }
  return [...byKey.values()].sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
}

export function carriedTotal(c: ContextUsage): number {
  return c.totalTokens || c.categories.filter((x) => x.kind === "used").reduce((n, x) => n + x.tokens, 0);
}

function FileRow({ f, cwd }: { f: ContextFile; cwd: string }) {
  return (
    <button class="ob-item link" title={`${f.path}\nOpen it beside the chat`} disabled={!f.path} onClick={() => post({ t: "openFile", path: f.path })}>
      <span class="ob-label">{f.name === f.path || !f.name ? shortPath(f.path, cwd) : f.name}</span>
      <span class="muted ob-detail">{[f.type, f.name && f.name !== f.path && f.path ? shortPath(f.path, cwd) : ""].filter(Boolean).join(" · ")}</span>
      <span class="ob-cost">{tokensText(f.tokens)}</span>
    </button>
  );
}

function McpRow({ m, live, ours }: { m: McpLine; live: boolean; ours: boolean }) {
  const off = m.status === "disabled";
  const can = ours && live && !m.own && m.status !== null && m.status !== "pending";
  const why = !ours ? "Only the window that runs this chat can switch its servers" : !live ? "Claude is not running: switch servers once it runs" : m.own ? "This window's own server, over the chat's stdio" : m.status === "pending" ? "Still connecting" : `${off ? "Turn on" : "Turn off"} ${m.name} for this chat: it changes this and every later message, and the conversation is cached again once`;
  return (
    <label class={`ob-item mcp ${off ? "off" : ""}`} title={why}>
      <input type="checkbox" checked={!off} disabled={!can} onChange={() => post({ t: "mcp", name: m.name, action: off ? "enable" : "disable" })} />
      <span class="ob-label">{m.name}</span>
      <span class="muted ob-detail">
        {off ? "off" : [m.tools ? `${m.loaded} of ${m.tools} tools loaded` : m.status === "connected" ? "no tools" : (m.status ?? ""), m.instructions ? `instructions ${tokensText(m.instructions)}` : "", m.deferred ? `${tokensText(m.deferred)} more if loaded` : ""].filter(Boolean).join(" · ")}
      </span>
      <span class="ob-cost">{tokensText(m.tokens)}</span>
    </label>
  );
}

function Category(p: { label: string; tokens: number; detail?: string; children?: preact.ComponentChildren }) {
  if (!p.children)
    return (
      <div class="ob-cat plain">
        <span class="ob-label">{p.label}</span>
        <span class="muted ob-detail">{p.detail ?? ""}</span>
        <span class="ob-cost">{tokensText(p.tokens)}</span>
      </div>
    );
  return (
    <details class="ob-cat">
      <summary>
        <span class="ob-label">{p.label}</span>
        <span class="muted ob-detail">{p.detail ?? ""}</span>
        <span class="ob-cost">{tokensText(p.tokens)}</span>
      </summary>
      <div class="ob-items">{p.children}</div>
    </details>
  );
}

const plural2 = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function CarriedSection({ state, ours, busy }: { state: ChatState; ours: boolean; busy: boolean }) {
  const now = useNow(30_000, !!state.cache);
  const c = state.context;
  const clock = busy ? null : cacheClock(state.cache, now);
  const live = state.process === "running";
  const cwd = state.cwd ?? "";
  if (!c)
    return (
      <section class="ob-carried" aria-label="Sent with every message">
        <div class="pop-head">Every message also carries</div>
        <div class="pop-note">The system prompt, tools, memory files, skills and the conversation so far: Claude Code reports their size once it has started in this folder.</div>
      </section>
    );
  const cat = (name: string) => c.categories.find((x) => x.name === name && x.kind !== "deferred");
  const servers = mcpLines(c.mcpServers ?? [], state.mcp ?? []);
  const mcpTokens = (cat(MCP_TOOLS)?.tokens ?? 0) + (cat(MCP_INSTRUCTIONS)?.tokens ?? 0);
  const deferred = c.categories.filter((x) => x.kind === "deferred" && x.tokens > 0);
  const api = c.source === "chat" ? c.apiUsage : null;
  const mcpRow = (
    <Category key="mcp" label="MCP servers" tokens={mcpTokens} detail={plural2(servers.length, "server")}>
      {servers.length ? servers.map((m) => <McpRow key={m.key} m={m} live={live} ours={ours} />) : undefined}
    </Category>
  );
  const itemsOf: Record<string, { items?: ContextFile[]; one: string }> = {
    [MEMORY_FILES]: { items: c.memoryFiles, one: "file" },
    [SKILLS]: { items: c.skills, one: "skill" },
    [AGENTS]: { items: c.agents, one: "agent" },
  };
  const rows: preact.ComponentChildren[] = [];
  let mcpPlaced = false;
  for (const x of c.categories) {
    if (x.kind !== "used" && x.kind !== undefined) continue;
    if (x.name === MCP_TOOLS || x.name === MCP_INSTRUCTIONS) {
      if (!mcpPlaced) rows.push(mcpRow);
      mcpPlaced = true;
      continue;
    }
    const own = itemsOf[x.name];
    const items = own?.items?.length ? [...own.items].sort((a, b) => b.tokens - a.tokens) : null;
    rows.push(
      <Category key={x.name} label={CATEGORY_LABEL[x.name] ?? x.name} tokens={x.tokens} detail={own?.items ? plural2(own.items.length, own.one) : undefined}>
        {items ? items.map((f) => <FileRow key={`${f.path}:${f.name}`} f={f} cwd={cwd} />) : undefined}
      </Category>,
    );
  }
  if (!mcpPlaced && servers.length) rows.push(mcpRow);
  return (
    <section class="ob-carried" aria-label="Sent with every message">
      <div class="pop-head ob-carried-head">
        <span>Every message also carries</span>
        <span class="ob-cost">{tokensText(carriedTotal(c))}</span>
      </div>
      {c.source === "probe" && <div class="pop-note">Counted before this chat's claude started: its hooks' context and the conversation are counted once it runs.</div>}
      <div class="ob-cats">{rows}</div>
      {deferred.length > 0 && (
        <div class="pop-note ob-deferred">
          Not sent until Claude loads them: {deferred.map((d) => `${d.name.replace(/ \(deferred\)$/, "")} ${tokensText(d.tokens)}`).join(", ")}.
        </div>
      )}
      <div class="pop-note ob-conv">
        {tokensText(carriedTotal(c))} of {tokensText(c.maxTokens)} tokens of context, by Claude Code's own count.
        {clock && (
          <span class={`cache ${clock.kind}`} title={clock.detail}>
            {" "}
            {clock.text}.
          </span>
        )}
      </div>
      {api && (
        <div class="pop-note ob-measured" title="Measured: what Claude Code's last call to the model reported">
          Claude's last call read {tokensText(api.input + api.cacheRead + api.cacheWrite)} tokens: {tokensText(api.cacheRead)} from the cache, {tokensText(api.cacheWrite)} written to it, {tokensText(api.input)} new; it wrote {tokensText(api.output)}.
        </div>
      )}
    </section>
  );
}

export function OutboxPanel(p: { outbox: Outbox; state: ChatState; ours: boolean; promptu: boolean; busy: boolean; focusIn: boolean; onClose: () => void; onToggle: (r: OutboxRow) => void }) {
  const o = p.outbox;
  const note = draftNote(o, p.promptu, p.busy);
  const carried = p.state.context ? carriedTotal(p.state.context) : null;
  return (
    <RailPop cls="outbox-pop" label="Outgoing" focusIn={p.focusIn} onClose={p.onClose}>
      <div class="mem-head">
        <b>Outgoing</b>
        <span class="muted"> · with the next message</span>
        <span class="ob-total" title={carried === null ? "What the message adds; the rest shows once Claude Code reports it" : `${tokensText(carried)} carried by every message, ${tokensText(o.tokens)} added by this one`}>
          {approx((carried ?? 0) + o.tokens)} tokens{o.unknown ? ` + ${o.unknown} once sent` : ""}
        </span>
      </div>
      <div class="pop-note ob-split">
        This message adds {approx(o.tokens)}
        {carried === null ? "; the rest it carries shows once Claude Code reports it" : ` to the ${tokensText(carried)} every message carries`}.
      </div>
      {note && <div class="pop-note ob-note">{note}</div>}
      {!o.rows.length && !o.words && <div class="pop-note ob-empty">Nothing goes yet: type a message, paste an image, or pick a file or a terminal with @.</div>}
      {o.rows.length > 0 && (
        <div class="ob-rows" role="group" aria-label="What goes with the message">
          {o.rows.map((r) => (
            <label key={r.key} class={`ob-row ${r.status}`} title={r.title}>
              <input type="checkbox" checked={r.on && r.status !== "sent"} disabled={r.status === "sent"} onChange={() => p.onToggle(r)} />
              <span class="ctx-kind">{KIND_LABEL[r.kind]}</span>
              <span class="ob-label">{r.label}</span>
              <span class="muted ob-detail">{[r.detail, statusText(r)].filter(Boolean).join(" · ")}</span>
              <span class="ob-cost">{costText(r)}</span>
            </label>
          ))}
        </div>
      )}
      {o.words && (
        <div class="ob-row words">
          <span class="ob-box" aria-hidden="true" />
          <span class="ctx-kind">Your words</span>
          <span class="muted ob-detail">{o.words.pastes ? plural(o.words.pastes, "long paste") : ""}</span>
          <span class="ob-cost">{approx(o.words.tokens)}</span>
        </div>
      )}
      <CarriedSection state={p.state} ours={p.ours} busy={p.busy} />
      <div class="pop-note muted ob-est">
        Estimates: text at about {CHARS_PER_TOKEN} characters a token, an image by its size; Claude Code's own count can differ. What is off does not go, and is dropped when the message goes; the editor's file or selection stays off until it changes.
      </div>
    </RailPop>
  );
}
