// A chat's state, folded from the wire one message at a time. Pure and
// shared: the extension host folds every line it reads, and each webview
// showing the chat folds the same lines after one snapshot, so a streamed
// delta crosses postMessage as one small event, not as the whole chat.
//
// Events are either lines from the CLI (wire.ts types) or the host's own,
// whose type starts with "_" (a message sent, a prompt answered, the process
// starting or closing, a control response folded in).

import type { AppliedSettings, ContentBlock, ContextUsage, DialogRequest, ElicitationRequest, ModelInfo, PermissionRequest, WireMessage } from "./types";
import { answerable, unansweredNote } from "./dialogs";
import type { ContextItem } from "./message";
import { originKind, readMessage, sameText } from "./message";
import type { PlanComment } from "./cards";
import type { LimitPrefs, LimitWait } from "../afterLimit";

export type ProcessState = "none" | "starting" | "running" | "closed" | "error";

export interface UserEntry {
  kind: "user";
  id: string;
  text: string;
  images: number;
  /** Sent by this panel and not yet echoed back by the CLI. */
  pending?: boolean;
  /** Held until the compaction before it finishes (decision 36). */
  held?: boolean;
  /** Held, then not sent: the compaction was stopped or failed; its text went back to the draft. */
  unsent?: boolean;
  /** Given back by a reload (63): no process runs for it until Continue, or the owner's next message, which it goes ahead of. */
  restored?: boolean;
  /** When it was sent, ms since the epoch (decision 68): the panel's clock, else the CLI's. */
  at?: number;
  /**
   * The message's own uuid, stamped by this panel as it sends it: the CLI's
   * queue knows it by it (cancel_async_message, Send now; port item 72), and
   * the CLI keeps it as the message's id in the transcript — what a rewind
   * or a fork names (decision 73). A message from elsewhere has the CLI's.
   */
  uuid?: string;
  /** What went with it (decisions 58, 60): the editor's selection or file, a terminal's output. */
  context?: ContextItem[];
}
export interface TextEntry {
  kind: "text";
  id: string;
  text: string;
  parent: string | null;
  at?: number;
}
export interface ThinkingEntry {
  kind: "thinking";
  id: string;
  text: string;
  parent: string | null;
  at?: number;
}
export interface ToolEntry {
  kind: "tool";
  id: string;
  name: string;
  input: Record<string, unknown>;
  parent: string | null;
  status: "running" | "awaiting" | "done" | "error" | "denied";
  result?: string;
  /** The CLI's `tool_use_result`: an Edit's patch, a Bash's stdout, ... */
  structured?: unknown;
  /** A subagent's own steps, by entry id (decision 8: nested under its call). */
  children: string[];
  progress?: string;
  background?: boolean;
  /** When the call came and when its result did (decision 68). */
  at?: number;
  doneAt?: number;
  /** The CLI's task for the call (task_started): a Bash or a subagent in the foreground can be moved to the background by it. */
  task?: string;
  /** How its task ended, and when; until then a call in the background still runs. */
  taskEnd?: "completed" | "failed" | "stopped";
  taskEndAt?: number;
  /**
   * Where a background agent's `result` came from once it is the subagent's
   * report, not the launch reply (decision 90): "handback", the line the CLI
   * sends Claude with it (`origin.handback`), or "text", the subagent's last
   * reply, which the wire carries under the card's id.
   */
  reportFrom?: "handback" | "text";
}
export interface NoteEntry {
  kind: "note";
  id: string;
  text: string;
  tone: "info" | "error" | "compact" | "interrupt" | "task" | "peer" | "handoff" | "label";
  /**
   * "task": the line the CLI sent Claude when a background task ended, as a
   * one-line row; `tool` is the call that started it, for the row's link.
   * "peer": another session's message, collapsed to its sender, `detail` its
   * text (decision 89). "handoff": the divider where an agent's handoff
   * (decision 103) began a fresh session, `detail` the prompt it started with.
   * "label": the atlas label of the answer above it, the label hook's own line.
   */
  tool?: string;
  detail?: string;
  /** The owner's message that was not sent, kept with the note to copy. */
  kept?: string;
  /** A compaction's summary, the line the CLI sends after its boundary (decision 76). */
  summary?: string;
  /** It offers to continue the step a reload interrupted (63): a button while `rerunOffer` names it. */
  offer?: "rerun";
}
export type Entry = UserEntry | TextEntry | ThinkingEntry | ToolEntry | NoteEntry;

export interface Pending {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  toolUseId?: string;
  description?: string;
  /** The words of the hook that asked, when one did. */
  reason?: string;
  suggestions?: unknown[];
  /**
   * How the panel shows it: a question form, a plan, or allow/deny — all
   * `can_use_tool`; or an MCP server's elicitation (`toolName` the server,
   * `input` the request) or one of the CLI's dialogs (`toolName` its kind,
   * `input` its payload), decision 66; or the agent's own handoff (103),
   * which the CLI never asked about: `input.prompt` is what the fresh session
   * would start with.
   */
  form: "question" | "plan" | "permission" | "elicitation" | "dialog" | "handoff";
  /** Some of an Edit's or Write's changes rejected in its diff tab (decision 64): how many are kept; `input` makes only those. */
  kept?: string;
  /** A plan's comments on its lines, made in its document tab (decision 77): sent with "keep planning". */
  comments?: PlanComment[];
}

/**
 * One MCP server of the chat's CLI, as `/mcp` shows it (Claude Code's MCP
 * dialog): from the init line, then from `mcp_status` when the owner looks.
 */
export interface McpServer {
  name: string;
  /** connected, failed, needs-auth, pending or disabled. */
  status: string;
  /** "sdk": served by this window over the chat's stdio (decision 65) — nothing to reconnect. */
  source?: string;
  error?: string;
  tools?: number;
}

/** Remote Control (Claude Code's `/remote-control`): the chat bridged to claude.ai/code, as the CLI reports it. */
export interface RemoteState {
  status: "connecting" | "connected" | "failed";
  /** The session on claude.ai/code. */
  url?: string;
  /** The bridge's epoch: a bridge_state of an older one says nothing of this. */
  epoch?: number;
  error?: string;
  /** Started at startup by Claude Code's `remoteControlAtStartup`, not by `/remote-control` here: the process held open only while the chat is (83, 100). */
  auto?: boolean;
}

/**
 * Claude Code's notice for a bridge its default turned on (its
 * `showRemoteControlAutoOnDisclosure`, 2.1.309), with where that setting
 * lives for a reader of this panel.
 */
export const REMOTE_DEFAULT_NOTICE =
  'Remote Control is on: Claude Code\'s default turned it on for this session. Keep working from anywhere: check progress or reply to this session from the mobile app, desktop app, or claude.ai. To keep sessions in this IDE only, turn off "Enable Remote Control for all sessions" in Claude settings (remoteControlAtStartup in ~/.claude/settings.json).';

/** The prompt cache the next message would read (decision 69): written at `at` for `ttl` ms; a compaction since leaves it behind. */
export interface CacheWindow {
  /** The reply that wrote or read it: its later lines keep the first one's time. */
  msgId: string;
  at: number;
  /** Null until a reply says how long it lives. */
  ttl: number | null;
  compactedAt?: number;
}

/** A side question (decision 57): asked beside the chat, never part of its conversation. */
export interface SideQuestion {
  id: string;
  question: string;
  pending: boolean;
  /** Claude's answer; null when it gave none. */
  response?: string | null;
  error?: string;
}

export interface StreamBlock {
  type: string;
  text: string;
  name?: string;
  id?: string;
}

export interface ChatState {
  sessionId: string;
  title: string | null;
  cwd: string | null;
  process: ProcessState;
  processError: string | null;
  busy: boolean;
  compacting: boolean;
  mode: string;
  model: string | null;
  version: string | null;
  slashCommands: string[];
  timeline: string[];
  entries: Record<string, Entry>;
  pending: Pending[];
  streaming: { msgId: string; blocks: StreamBlock[] } | null;
  /** Finalized block count per assistant message id: a streamed block at a lower index is already an entry. */
  finalized: Record<string, number>;
  /** Block signatures already folded, so a repeated assistant message adds nothing. */
  seen: Record<string, true>;
  background: Array<{ id: string; type: string; description: string }>;
  /** Task id to the tool call that started it, for the background tasks' rows. */
  tasks: Record<string, string>;
  /**
   * Top-level tasks that ended while no turn ran: the CLI starts one of its
   * own for each, and its reply gets their rows ahead of it (decision 89).
   */
  noticed?: Array<{ tool: string; text: string }>;
  /** This panel's messages the CLI has not echoed yet, oldest first (the `pending` user entries). */
  unconfirmed: string[];
  /** Messages sent while Claude worked and not yet taken: they wait at the bottom, not in the timeline, until Claude starts on them (port item 72). */
  queue: string[];
  /** What the CLI says it supports (init's `capabilities`): `interrupt_send_now_v1` is Send now. */
  capabilities: string[];
  context: ContextUsage | null;
  lastTurn: { ok: boolean; subtype: string; error?: string } | null;
  /** When the CLI last wrote a line, or the owner last sent one: the "Not responding" clock (decision 68). */
  lastLineAt: number | null;
  cache: CacheWindow | null;
  /** Side questions (decision 57), oldest first: kept beside the timeline, never in it. */
  side: SideQuestion[];
  /** The CLI's MCP servers, last known; null until a process says. */
  mcp: McpServer[] | null;
  /** The models the CLI offers and the effort levels each takes, from initialize; null until a process says. */
  models: ModelInfo[] | null;
  /** The owner's effort for this chat (null: the model's own default) and Ultracode, given to each process it starts. */
  effort: string | null;
  ultracode: boolean;
  /** What the running process runs at (`get_settings`); null while none runs. */
  applied: AppliedSettings | null;
  /** Remote Control while it is on or has failed; null when off. */
  remote: RemoteState | null;
  /** The epoch of the bridge the owner turned off: its own lines do not turn it on again. Until the process goes. */
  remoteOff?: number;
  /** initialize said Claude Code's default, not the owner's setting, turns the bridge on at startup. */
  remoteByDefault?: boolean;
  /** Claude Code's notice for such a bridge was shown in this chat: once is enough. */
  remoteDisclosed?: boolean;
  /**
   * Whether Remote Control starts with this chat's next process (100):
   * `setting` is Claude Code's word for it — this chat's process's
   * initialize, else the login's probe (EMB-164) — and `on` is what the chat
   * will do, the owner's pick for it first.
   */
  remoteStartup?: { setting: boolean; on: boolean };
  /** The rail's Limits menu (109): what a usage limit hit does in this chat, and the handoff's switch (103). */
  limitPrefs?: LimitPrefs;
  /** Whether the handoff tool is declared at all: `embarchChat.handoff` is not `off` (103). */
  handoffTool?: boolean;
  /** The usage limit hit this chat waits on, armed or not (109). */
  limitWait?: LimitWait | null;
  /** The note that offers to continue the step a reload interrupted (63), until a process starts. */
  rerunOffer: string | null;
  seq: number;
}

export function initialState(sessionId: string, mode = "auto"): ChatState {
  return {
    sessionId,
    title: null,
    cwd: null,
    process: "none",
    processError: null,
    busy: false,
    compacting: false,
    mode,
    model: null,
    version: null,
    slashCommands: [],
    timeline: [],
    entries: {},
    pending: [],
    streaming: null,
    finalized: {},
    seen: {},
    background: [],
    tasks: {},
    unconfirmed: [],
    queue: [],
    capabilities: [],
    context: null,
    lastTurn: null,
    lastLineAt: null,
    cache: null,
    side: [],
    mcp: null,
    models: null,
    effort: null,
    ultracode: false,
    applied: null,
    remote: null,
    rerunOffer: null,
    seq: 0,
  };
}

/** What the thread list shows for a chat. */
export function chatStatus(s: ChatState): "waiting" | "busy" | "idle" | "closed" {
  if (s.pending.length) return "waiting";
  if (s.busy || s.compacting) return "busy";
  if (s.process === "running" || s.process === "starting") return "idle";
  return "closed";
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function textOf(content: unknown): string {
  return textBlocks(content).join("\n");
}

/** A line's text blocks, the empty ones left out: what `textOf` joins. */
function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: string }).text ?? "") : "")).filter(Boolean);
}

function imagesOf(content: unknown): number {
  return Array.isArray(content) ? content.filter((b) => b && (b as { type?: string }).type === "image").length : 0;
}

function formOf(toolName: string): Pending["form"] {
  if (toolName === "AskUserQuestion") return "question";
  if (toolName === "ExitPlanMode") return "plan";
  return "permission";
}

/**
 * When a line was written, ms since the epoch (decision 68): the CLI's own
 * `timestamp` (user and assistant lines, live and in a transcript), else the
 * host's arrival time, `_at`, which chat.ts stamps on every live line.
 */
function stamp(o: WireMessage): number | undefined {
  const t = typeof o.timestamp === "string" ? Date.parse(o.timestamp) : NaN;
  if (Number.isFinite(t)) return t;
  return typeof o._at === "number" ? o._at : undefined;
}

/** How long a reply's cache write lives, from its usage: an hour or five minutes; null when it wrote none (69). */
function cacheTtl(u: { cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number } }): number | null {
  if ((u.cache_creation?.ephemeral_1h_input_tokens ?? 0) > 0) return 3_600_000;
  if ((u.cache_creation?.ephemeral_5m_input_tokens ?? 0) > 0) return 300_000;
  return null;
}

/** What waits on the owner, from one of the CLI's requests `answerable` takes (decision 66). */
function pendingOf(requestId: string, r: PermissionRequest | ElicitationRequest | DialogRequest): Pending {
  if (r.subtype === "elicitation") {
    const { subtype: _, ...input } = r;
    return { requestId, toolName: r.mcp_server_name, input, form: "elicitation" };
  }
  if (r.subtype === "request_user_dialog") return { requestId, toolName: r.dialog_kind, input: r.payload ?? {}, toolUseId: r.tool_use_id || undefined, form: "dialog" };
  return {
    requestId,
    toolName: r.tool_name,
    input: r.input ?? {},
    toolUseId: r.tool_use_id,
    description: r.description,
    ...(r.decision_reason_type === "hook" && r.decision_reason ? { reason: r.decision_reason } : {}),
    suggestions: r.permission_suggestions,
    form: formOf(r.tool_name),
  };
}

/** The servers of an init line's `mcp_servers` or an `mcp_status` answer, trimmed to what the list shows (no commands or paths). */
export function mcpServers(list: unknown): McpServer[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as { name?: unknown }).name === "string")
    .map((x) => ({
      name: String(x.name),
      status: typeof x.status === "string" ? x.status : "pending",
      ...(typeof x.source === "string" ? { source: x.source } : {}),
      ...(typeof x.error === "string" && x.error ? { error: x.error } : {}),
      ...(Array.isArray(x.tools) ? { tools: x.tools.length } : {}),
    }));
}

/** A slash command's echo, `<command-name>/x</command-name><command-args>y</command-args>`, as the owner typed it. */
function commandText(text: string): string | null {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text)?.[1];
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? "";
  return `${name.startsWith("/") ? name : "/" + name}${args ? " " + args : ""}`;
}

// ----------------------------------------------------------------- helpers

/**
 * Folding a whole transcript (`reduceAll`) writes into containers it owns
 * instead of copying them per line: copying `entries` and `timeline` on
 * every line made a long chat cost O(n²) to open. Entries themselves are
 * still replaced, never changed, so a state handed out earlier stays as it
 * was.
 */
let owned: { entries: Record<string, Entry>; timeline: string[]; seen: Record<string, true>; finalized: Record<string, number> } | null = null;

const ownsEntries = (s: ChatState) => owned !== null && owned.entries === s.entries;

function put(s: ChatState, e: Entry, parent: string | null): ChatState {
  const host = parent ? s.entries[parent] : undefined;
  if (ownsEntries(s)) {
    s.entries[e.id] = e;
    if (host && host.kind === "tool") s.entries[parent!] = { ...host, children: [...host.children, e.id] };
    else s.timeline.push(e.id);
    return s;
  }
  const entries = { ...s.entries, [e.id]: e };
  if (host && host.kind === "tool") {
    entries[parent!] = { ...host, children: [...host.children, e.id] };
    return { ...s, entries };
  }
  return { ...s, entries, timeline: [...s.timeline, e.id] };
}

function patch<K extends Entry["kind"]>(s: ChatState, id: string, kind: K, f: (e: Extract<Entry, { kind: K }>) => Partial<Extract<Entry, { kind: K }>>): ChatState {
  const e = s.entries[id];
  if (!e || e.kind !== kind) return s;
  const typed = e as Extract<Entry, { kind: K }>;
  if (ownsEntries(s)) {
    s.entries[id] = { ...typed, ...f(typed) };
    return s;
  }
  return { ...s, entries: { ...s.entries, [id]: { ...typed, ...f(typed) } } };
}

/** Folds many lines at once — a transcript — in O(n); the result is the same as folding them one by one with `reduce`. */
export function reduceAll(s: ChatState, events: WireMessage[]): ChatState {
  const prev = owned;
  let st: ChatState = { ...s, entries: { ...s.entries }, timeline: s.timeline.slice(), seen: { ...s.seen }, finalized: { ...s.finalized } };
  owned = { entries: st.entries, timeline: st.timeline, seen: st.seen, finalized: st.finalized };
  try {
    for (const e of events) {
      st = reduce(st, e);
      // A branch that copied a container hands the copy over.
      owned = { entries: st.entries, timeline: st.timeline, seen: st.seen, finalized: st.finalized };
    }
  } finally {
    owned = prev;
  }
  return st;
}

/**
 * A message of this panel's the CLI took: no longer pending. One that
 * waited at the bottom joins the timeline here, where Claude started on it
 * (port item 72), as one not sent does, to say so where it was.
 */
function confirm(s: ChatState, id: string, extra: Partial<UserEntry> = {}): ChatState {
  s = patch(s, id, "user", () => ({ pending: false, ...extra }));
  s = { ...s, unconfirmed: (s.unconfirmed ?? []).filter((x) => x !== id) };
  if (!(s.queue ?? []).includes(id)) return s;
  s = { ...s, queue: s.queue.filter((x) => x !== id) };
  if (ownsEntries(s)) {
    s.timeline.push(id);
    return s;
  }
  return { ...s, timeline: [...s.timeline, id] };
}

/** The tool call a task was started by. */
function taskTool(s: ChatState, taskId: unknown): string | undefined {
  return typeof taskId === "string" ? s.tasks?.[taskId] : undefined;
}

function note(s: ChatState, text: string, tone: NoteEntry["tone"], kept?: string, offer?: NoteEntry["offer"]): ChatState {
  const id = `n:${s.seq}`;
  const n = put(s, { kind: "note", id, text, tone, ...(kept ? { kept } : {}), ...(offer ? { offer } : {}) }, null);
  return offer === "rerun" ? { ...n, rerunOffer: id } : n;
}

function xmlTag(text: string, name: string): string | undefined {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1].trim();
}

const END_WORDS = ["completed", "failed", "stopped"];

/**
 * The row for a background task's end, worded like the CLI's own line:
 * `Agent "<what it was asked>" completed`; a shell task's summary as it comes.
 */
function taskText(status: string | undefined, summary: string | undefined, agent?: string): string {
  const word = END_WORDS.includes(status ?? "") ? status! : "completed";
  const named = /^Agent "([\s\S]*)" (?:completed|finished|failed|stopped|was stopped)$/.exec(summary ?? "")?.[1] ?? agent;
  if (named) return `Agent "${named}" ${word}`;
  return summary || `Task ${word}`;
}

/** Whether a task's end was already put in the timeline by the line the CLI replayed for it. */
function dropNoticed(s: ChatState, tool: string): ChatState {
  return s.noticed?.some((n) => n.tool === tool) ? { ...s, noticed: s.noticed.filter((n) => n.tool !== tool) } : s;
}

/** The rows of tasks that ended while idle, ahead of the turn the CLI started for them. */
function flushNoticed(s: ChatState): ChatState {
  const list = s.noticed ?? [];
  if (!list.length) return s;
  s = { ...s, noticed: [] };
  for (const n of list) s = put(s, { kind: "note", id: `n:${s.seq}:${n.tool}`, text: n.text, tone: "task", tool: n.tool }, null);
  return s;
}

/**
 * A `user` line the CLI sent Claude, not the owner (`origin.kind` is not
 * "human"): never a user entry, so never matched to a pending message,
 * edited or rewound to (decision 89). A background task's notification is a
 * row; another session's message a collapsed one; the rest says nothing here.
 */
function foldCliLine(s: ChatState, o: WireMessage, kind: string, raw: string): ChatState {
  if (kind === "task-notification") {
    const tool = xmlTag(raw, "tool-use-id");
    const text = taskText(xmlTag(raw, "status"), xmlTag(raw, "summary"));
    if (tool) s = dropNoticed(s, tool);
    return put(s, { kind: "note", id: `n:${s.seq}`, text, tone: "task", ...(tool ? { tool } : {}) }, null);
  }
  const origin = o.origin as { handback?: unknown } | undefined;
  if (kind === "peer" && !origin?.handback) {
    const m = /<agent-message\b([^>]*)>([\s\S]*?)(?:<\/agent-message>|$)/.exec(raw);
    const from = /\bfrom="([^"]*)"/.exec(m?.[1] ?? "")?.[1];
    return put(s, { kind: "note", id: `n:${s.seq}`, text: `Message from ${from || "another session"}`, tone: "peer", detail: (m ? m[2] : raw).trim() }, null);
  }
  return s;
}

/**
 * The subagent's report, from the hand-back line: `origin.body` whole, else
 * the `<agent-message>` text without its `[Subagent hand-back]` frame. It
 * becomes the Agent card's result, found by the task id in `origin.from`
 * (decision 90).
 */
function foldHandback(s: ChatState, o: WireMessage, raw: string): ChatState {
  const origin = o.origin as { from?: unknown; senderTaskId?: unknown; body?: unknown };
  const tool = taskTool(s, origin.from) ?? taskTool(s, origin.senderTaskId);
  const m = /<agent-message\b[^>]*>([\s\S]*?)(?:<\/agent-message>|$)/.exec(raw);
  const body = (typeof origin.body === "string" && origin.body.trim() ? origin.body : (m ? m[1] : "").replace(/^\s*\[Subagent hand-back\][^\n]*\n?/, "")).trim();
  if (!tool || !body || s.entries[tool]?.kind !== "tool") return s;
  return patch(s, tool, "tool", () => ({ result: body, reportFrom: "handback" }));
}

/** The last thing in the timeline, the owner's own messages aside, is a compaction's card. */
function justCompacted(s: ChatState): boolean {
  for (let i = s.timeline.length - 1; i >= 0; i--) {
    const e = s.entries[s.timeline[i]];
    if (e?.kind === "user") continue;
    return e?.kind === "note" && e.tone === "compact";
  }
  return false;
}

function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "")).join("\n");
  return "";
}

/** A tool call made inside a background task (a background subagent's step), at any depth. */
function inBackground(s: ChatState, toolId: string | undefined): boolean {
  for (let id = toolId, hops = 0; id && hops < 32; hops++) {
    const e = s.entries[id];
    if (!e || e.kind !== "tool") return false;
    if (e.background && id !== toolId) return true;
    id = e.parent ?? undefined;
  }
  return false;
}

// ----------------------------------------------------------------- folding

function foldAssistant(s: ChatState, o: WireMessage): ChatState {
  const msg = o.message as { id?: string; content?: ContentBlock[]; usage?: Record<string, number> & { cache_creation?: Record<string, number> } } | undefined;
  if (!msg || !Array.isArray(msg.content)) return s;
  const parent = (o.parent_tool_use_id as string | null | undefined) ?? null;
  const msgId = msg.id ?? `m:${s.seq}`;
  const at = stamp(o);
  if (!parent) s = flushNoticed(s);
  // The main thread's prompt cache, as Claude Code's panel reads it: from a
  // reply that wrote or read it, timed by its first line (69). A subagent's
  // prefix is its own; a reply without a lifetime keeps the last one known.
  const u = msg.usage;
  if (!parent && u && at !== undefined && s.cache?.msgId !== msgId && (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) > 0) {
    s = { ...s, cache: { msgId, at, ttl: cacheTtl(u) ?? s.cache?.ttl ?? null } };
  }
  for (const b of msg.content) {
    const sig =
      b.type === "tool_use" ? `${msgId}#u:${(b as { id: string }).id}` : `${msgId}#${b.type}:${hash(String((b as { text?: string; thinking?: string }).text ?? (b as { thinking?: string }).thinking ?? ""))}`;
    if (s.seen[sig]) continue;
    const n = s.finalized[msgId] ?? 0;
    if (owned !== null && owned.seen === s.seen && owned.finalized === s.finalized) {
      s.seen[sig] = true;
      s.finalized[msgId] = n + 1;
    } else {
      s = { ...s, seen: { ...s.seen, [sig]: true }, finalized: { ...s.finalized, [msgId]: n + 1 } };
    }
    if (b.type === "text") {
      const text = (b as { text: string }).text;
      if (text.trim()) s = put(s, { kind: "text", id: `${msgId}:${n}`, text, parent, at }, parent);
      // A background agent's last reply is its report until the hand-back says it (90).
      const host = parent ? s.entries[parent] : undefined;
      if (text.trim() && host?.kind === "tool" && host.parent === null && (host.name === "Agent" || host.name === "Task") && host.background && host.reportFrom !== "handback") {
        s = patch(s, host.id, "tool", () => ({ result: text, reportFrom: "text" }));
      }
    } else if (b.type === "thinking") {
      const text = (b as { thinking: string }).thinking ?? "";
      if (text.trim()) s = put(s, { kind: "thinking", id: `${msgId}:${n}`, text, parent, at }, parent);
    } else if (b.type === "tool_use") {
      const t = b as { id: string; name: string; input: Record<string, unknown> };
      if (!s.entries[t.id]) {
        s = put(s, { kind: "tool", id: t.id, name: t.name, input: t.input ?? {}, parent, status: "running", children: [], at }, parent);
      }
    }
  }
  return s;
}

function foldUser(s: ChatState, o: WireMessage): ChatState {
  const msg = o.message as { content?: unknown } | undefined;
  if (!msg) return s;
  const content = msg.content;
  const parent = (o.parent_tool_use_id as string | null | undefined) ?? null;
  // Tool results, wherever they sit.
  if (Array.isArray(content)) {
    for (const b of content as ContentBlock[]) {
      if (b.type !== "tool_result") continue;
      const r = b as { tool_use_id: string; content?: unknown; is_error?: boolean };
      const structured = o.tool_use_result ?? o.toolUseResult;
      // A background agent's launch reply names its task: the key a hand-back reads, which a reload has no task_started for (90).
      const launched = structured as { isAsync?: unknown; agentId?: unknown } | undefined;
      if (launched?.isAsync === true && typeof launched.agentId === "string" && !s.tasks?.[launched.agentId]) s = { ...s, tasks: { ...(s.tasks ?? {}), [launched.agentId]: r.tool_use_id } };
      s = patch(s, r.tool_use_id, "tool", (t) => ({
        status: r.is_error ? (t.status === "denied" ? "denied" : "error") : "done",
        // The launch reply never replaces a report already in (90).
        ...(t.reportFrom && launched?.isAsync === true ? {} : { result: resultText(r.content) }),
        structured: structured ?? t.structured,
        doneAt: stamp(o) ?? t.doneAt,
      }));
    }
    if ((content as ContentBlock[]).every((b) => b.type === "tool_result")) return s;
  }
  // A compaction's summary, right after its boundary: `isCompactSummary` in a
  // transcript, a synthetic message of plain text live (Claude Code's rule), 76.
  if (!parent && (o.isCompactSummary || (o.isSynthetic && typeof content === "string"))) {
    const last = s.entries[s.timeline[s.timeline.length - 1]];
    if (last?.kind === "note" && last.tone === "compact" && last.summary === undefined) return patch(s, last.id, "note", () => ({ summary: textOf(content) }));
  }
  // A background agent's report, sent Claude as a meta line: read before the meta drop (90).
  if (!parent && o.isMeta && originKind(o) === "peer" && (o.origin as { handback?: unknown } | undefined)?.handback) return foldHandback(s, o, textOf(content));
  if (o.isSynthetic || o.isMeta || o.isCompactSummary || parent) return s;
  const raw = textOf(content);
  const kind = originKind(o);
  // The panel's own messages are written to a transcript with no `origin` and a `turnOrigin` of "sdk": the owner's, though the assistant's prefix match skips them.
  if (kind !== "human" && !(kind === "sdk" && o.origin === undefined)) return foldCliLine(s, o, kind, raw);
  if (s.noticed?.length) s = { ...s, noticed: [] };
  if (raw.startsWith("[Request interrupted by user")) return note(s, "Interrupted", "interrupt");
  const stdout = /^<local-command-stdout>([\s\S]*)<\/local-command-stdout>$/.exec(raw.trim());
  if (stdout) {
    // A local command (/compact, /cost, ...) echoes its output, not itself —
    // and `set_model` echoes one too: which message ran is its result's to
    // say (`local_command`), never the output's.
    // /compact's own "Compacted" says again what its card says (76).
    if (stdout[1].trim() === "Compacted" && justCompacted(s)) return s;
    return stdout[1].trim() ? note(s, stdout[1].trim(), "info") : s;
  }
  if (/^<local-command-stderr>/.test(raw.trim())) return note(s, raw.replace(/<\/?local-command-stderr>/g, "").trim(), "error");
  // The context blocks before the owner's words, each read whole, and a marked paste unwrapped (decisions 56, 58, 60).
  const own = readMessage(raw, Array.isArray(content) ? textBlocks(content) : undefined);
  const text = commandText(own.text) ?? own.text;
  const images = imagesOf(content);
  if (!text.trim() && !images && !own.context.length) return s;
  // The CLI echoing what this panel sent (`--replay-user-messages`), under
  // the uuid it was sent with; by its text, a message sent without one —
  // whitespace-blind, as a marked paste's echo moves its line breaks (56).
  const uuid = typeof o.uuid === "string" ? o.uuid : undefined;
  const mine =
    (uuid &&
      (s.unconfirmed ?? []).find((id) => {
        const e = s.entries[id];
        return e?.kind === "user" && e.pending && e.uuid === uuid;
      })) ||
    (s.unconfirmed ?? []).find((id) => {
      const e = s.entries[id];
      return e?.kind === "user" && e.pending && sameText(e.text, text);
    });
  // Taken: a /compact's rest held for after it is no longer held (review r6 L1).
  if (mine) return confirm(s, mine, { held: false, ...(uuid ? { uuid } : {}) });
  return put(s, { kind: "user", id: uuid ?? `u:${s.seq}`, text, images, at: stamp(o), ...(uuid ? { uuid } : {}), ...(own.context.length ? { context: own.context } : {}) }, null);
}

/**
 * The atlas label hook's line (the atlas's UI design §4), from what the CLI
 * passes on of a Stop hook's `systemMessage` [measured on 2.1.322 and
 * 2.1.358]: live `Stop says: <line>`, in a transcript the line alone. The line
 * itself, not a character changed; null for any other hook's words.
 */
export function labelLine(content: unknown): string | null {
  return typeof content === "string" ? (/^(?:Stop\b[^\n]*? says: )?(atlas label: [^\n]*)$/.exec(content)?.[1] ?? null) : null;
}

function foldSystem(s: ChatState, o: WireMessage): ChatState {
  switch (o.subtype) {
    case "init":
      return {
        ...s,
        cwd: (o.cwd as string) ?? s.cwd,
        model: (o.model as string) ?? s.model,
        mode: (o.permissionMode as string) ?? s.mode,
        version: (o.claude_code_version as string) ?? s.version,
        slashCommands: Array.isArray(o.slash_commands) ? (o.slash_commands as string[]) : s.slashCommands,
        capabilities: Array.isArray(o.capabilities) ? (o.capabilities as string[]) : (s.capabilities ?? []),
        mcp: Array.isArray(o.mcp_servers) ? mcpServers(o.mcp_servers) : s.mcp,
      };
    case "status": {
      let n = s;
      if (o.status === "requesting") n = { ...n, busy: true };
      if (o.status === "compacting") n = { ...n, compacting: true, busy: true };
      if (o.status === null && n.compacting) n = { ...n, compacting: false };
      if (typeof o.permissionMode === "string") n = { ...n, mode: o.permissionMode };
      return n;
    }
    case "compact_boundary": {
      // Live `compact_metadata`, in a transcript `compactMetadata`.
      const m = (o.compact_metadata ?? o.compactMetadata) as { pre_tokens?: number; preTokens?: number; trigger?: string } | undefined;
      const pre = m?.pre_tokens ?? m?.preTokens ?? 0;
      // The cache held the conversation before it; the next message writes a new one (69).
      const cache = s.cache ? { ...s.cache, compactedAt: stamp(o) ?? s.cache.at } : null;
      // Claude Code's card line, its "freed" being the size before (76); the summary comes next.
      return note({ ...s, compacting: false, cache }, `Compacted chat · ${m?.trigger === "manual" ? "manual" : "auto"} · ${Math.round(pre / 1000)}k tokens freed`, "compact");
    }
    case "informational": {
      const line = labelLine(o.content);
      return line ? note(s, line, "label") : s;
    }
    case "session_title_changed":
      return typeof o.title === "string" ? { ...s, title: o.title } : s;
    // The bridge to claude.ai/code: "ready" comes with every process and says nothing of it.
    case "bridge_state": {
      const r = s.remote;
      // One the panel did not start — no measured CLI starts one for a host,
      // but a later one may — is on all the same (review r4 L6): the pill
      // shows it, though it keeps the process past the idle close only while
      // the chat is open (100); when Claude Code's default turned it on, its
      // notice says so, once. The bridge the owner just turned off is not.
      if (!r) {
        if (o.state !== "connected") return s;
        const epoch = typeof o.bridge_epoch === "number" ? o.bridge_epoch : undefined;
        if (s.remoteOff !== undefined && (epoch === undefined || epoch <= s.remoteOff)) return s;
        const on: ChatState = { ...s, remote: { status: "connected", auto: true, ...(epoch !== undefined ? { epoch } : {}) } };
        return s.remoteByDefault && !s.remoteDisclosed ? note({ ...on, remoteDisclosed: true }, REMOTE_DEFAULT_NOTICE, "info") : on;
      }
      if (typeof o.bridge_epoch === "number" && r.epoch !== undefined && o.bridge_epoch !== r.epoch) return s;
      if (o.state === "connected") {
        const on: ChatState = { ...s, remote: { ...r, status: "connected", ...(typeof o.bridge_epoch === "number" ? { epoch: o.bridge_epoch } : {}) } };
        // The panel's own bridge at startup (100) shows Claude Code's notice as the CLI's would.
        return r.auto && s.remoteByDefault && !s.remoteDisclosed ? note({ ...on, remoteDisclosed: true }, REMOTE_DEFAULT_NOTICE, "info") : on;
      }
      if (o.state === "failed" || o.state === "policy_disabled") return { ...s, remote: { ...r, status: "failed", error: typeof o.detail === "string" && o.detail ? o.detail : String(o.state) } };
      return s;
    }
    case "background_tasks_changed":
      return {
        ...s,
        background: Array.isArray(o.tasks)
          ? (o.tasks as Array<{ task_id: string; task_type: string; description: string }>).map((t) => ({ id: t.task_id, type: t.task_type, description: t.description }))
          : s.background,
      };
    case "task_started":
    case "task_progress":
    case "task_notification": {
      const id = o.tool_use_id as string | undefined;
      if (!id) return s;
      const text = (o.subtype === "task_notification" ? o.summary : o.description) as string | undefined;
      const task = typeof o.task_id === "string" ? o.task_id : undefined;
      if (o.subtype === "task_started" && task) s = { ...s, tasks: { ...(s.tasks ?? {}), [task]: id } };
      const end = o.subtype === "task_notification" && ["completed", "failed", "stopped"].includes(o.status as string) ? (o.status as ToolEntry["taskEnd"]) : undefined;
      // A call of the main thread's ending while no turn runs: the CLI starts one for it (decision 89).
      const host = s.entries[id];
      if (end && !s.busy && host?.kind === "tool" && host.parent === null) {
        s = { ...s, noticed: [...(s.noticed ?? []).filter((n) => n.tool !== id), { tool: id, text: taskText(end, text, (host.name === "Agent" || host.name === "Task") && typeof host.input.description === "string" ? host.input.description : undefined) }] };
      }
      return patch(s, id, "tool", () => ({
        progress: text,
        ...(o.subtype === "task_started" ? { background: Boolean(o.is_backgrounded), task } : {}),
        ...(end ? { taskEnd: end, taskEndAt: stamp(o) } : {}),
      }));
    }
    case "task_updated": {
      // Moved to the background ("Run in background", port item 70), or ended.
      const id = taskTool(s, o.task_id);
      const p = o.patch as { is_backgrounded?: boolean; status?: string } | undefined;
      if (!id || !p) return s;
      const end = p.status === "completed" || p.status === "failed" ? p.status : p.status === "killed" ? "stopped" : undefined;
      return patch(s, id, "tool", () => ({ ...(p.is_backgrounded ? { background: true } : {}), ...(end ? { taskEnd: end, taskEndAt: stamp(o) } : {}) }));
    }
    default:
      return s;
  }
}

function foldStream(s: ChatState, o: WireMessage): ChatState {
  if (o.parent_tool_use_id) return s;
  const ev = o.event as { type: string; index?: number; message?: { id?: string }; content_block?: { type: string; text?: string; name?: string; id?: string; thinking?: string }; delta?: { type: string; text?: string; thinking?: string; partial_json?: string } };
  if (!ev) return s;
  switch (ev.type) {
    case "message_start":
      return { ...s, busy: true, streaming: { msgId: ev.message?.id ?? `m:${s.seq}`, blocks: [] } };
    case "content_block_start": {
      if (!s.streaming || ev.index === undefined || !ev.content_block) return s;
      const blocks = s.streaming.blocks.slice();
      const cb = ev.content_block;
      blocks[ev.index] = { type: cb.type, text: cb.text ?? cb.thinking ?? "", name: cb.name, id: cb.id };
      return { ...s, streaming: { ...s.streaming, blocks } };
    }
    case "content_block_delta": {
      if (!s.streaming || ev.index === undefined || !ev.delta) return s;
      const b = s.streaming.blocks[ev.index];
      if (!b) return s;
      const add = ev.delta.text ?? ev.delta.thinking ?? ev.delta.partial_json ?? "";
      if (!add) return s;
      const blocks = s.streaming.blocks.slice();
      blocks[ev.index] = { ...b, text: b.text + add };
      return { ...s, streaming: { ...s.streaming, blocks } };
    }
    default:
      return s;
  }
}

/** The blocks still streaming, not yet folded into entries. */
export function liveBlocks(s: ChatState): StreamBlock[] {
  if (!s.streaming) return [];
  const done = s.finalized[s.streaming.msgId] ?? 0;
  return s.streaming.blocks.slice(done).filter(Boolean);
}

export function reduce(s: ChatState, o: WireMessage): ChatState {
  s = { ...s, seq: s.seq + 1 };
  // A live line from the CLI: the "Not responding" clock starts again (68).
  if (typeof o._at === "number" && !o.type.startsWith("_")) s.lastLineAt = o._at;
  switch (o.type) {
    case "assistant":
      return foldAssistant(s, o);
    case "user":
      return foldUser(s, o);
    case "system":
      return foldSystem(s, o);
    case "stream_event":
      return foldStream(s, o);
    case "control_request": {
      const r = o.request as PermissionRequest | ElicitationRequest | DialogRequest | undefined;
      // Any other request was refused on arrival (chat.ts): one line says so, and nothing waits (66).
      if (!answerable(r)) return note(s, unansweredNote(r), "info");
      const p = pendingOf(o.request_id as string, r!);
      if (s.pending.some((x) => x.requestId === p.requestId)) return s;
      let n: ChatState = { ...s, pending: [...s.pending, p] };
      if (p.toolUseId) n = patch(n, p.toolUseId, "tool", () => ({ status: "awaiting" }));
      return n;
    }
    // The account's usage is the window's, not a chat's: the host reads the
    // CLI's rate_limit_event for the rail's Usage icon (99; 67 retired).
    case "control_cancel_request": {
      const id = o.request_id as string;
      return { ...s, pending: s.pending.filter((p) => p.requestId !== id) };
    }
    case "result": {
      const ok = !o.is_error && o.subtype === "success";
      const interrupted = s.timeline.length > 0 && s.entries[s.timeline[s.timeline.length - 1]]?.kind === "note" && (s.entries[s.timeline[s.timeline.length - 1]] as NoteEntry).tone === "interrupt";
      // The turn's own prompts end with it; a background task's go on asking
      // after the main turn ends, and wait until answered or cancelled. An
      // elicitation or a dialog names no tool call: while a task runs in the
      // background it may be that task's, which the CLI keeps waiting on (66).
      const keep = (p: Pending) => inBackground(s, p.toolUseId) || (!p.toolUseId && (p.form === "elicitation" || p.form === "dialog") && s.background.length > 0);
      const pending = s.pending.some(keep) ? s.pending.filter(keep) : [];
      let n: ChatState = { ...s, busy: false, compacting: false, streaming: null, pending, noticed: [], lastTurn: { ok, subtype: String(o.subtype ?? "") } };
      // A local command (/context, /cost, /model …) echoes nothing back: its
      // result, which names it, is what says the CLI took it — else it would
      // wait on Claude for good, and a crash hours later would hand it back.
      if (typeof o.local_command === "string") {
        const ran = `/${o.local_command}`;
        const id = (n.unconfirmed ?? []).find((x) => {
          const e = n.entries[x];
          return e?.kind === "user" && e.pending && !e.held && e.text.trim().split(/\s/, 1)[0] === ran;
        });
        if (id) n = confirm(n, id);
      }
      if (!ok && !interrupted) {
        const errs = Array.isArray(o.errors) ? (o.errors as string[]).join("; ") : "";
        const text = errs || (typeof o.result === "string" && o.result) || `The turn ended with ${o.subtype}`;
        n = note({ ...n, lastTurn: { ok, subtype: String(o.subtype ?? ""), error: text } }, text, "error");
      }
      return n;
    }
    // ---- the host's own events
    case "_sent": {
      // Sent: the time above it, and the "Not responding" clock starts (68).
      // `restored`: one a reload cut off before Claude took it (63), waiting
      // again at the bottom with no process yet — nothing runs for it.
      const at = typeof o.at === "number" ? o.at : undefined;
      const e: UserEntry = {
        kind: "user",
        id: `s:${o.n}`,
        text: String(o.text ?? ""),
        images: Number(o.images ?? 0),
        pending: true,
        ...(o.held ? { held: true } : {}),
        ...(o.restored ? { restored: true } : {}),
        ...(at !== undefined ? { at } : {}),
        ...(typeof o.uuid === "string" ? { uuid: o.uuid } : {}),
        ...(Array.isArray(o.context) && o.context.length ? { context: o.context as ContextItem[] } : {}),
      };
      const n: ChatState = o.restored
        ? { ...s, unconfirmed: [...(s.unconfirmed ?? []), e.id] }
        : { ...s, busy: true, unconfirmed: [...(s.unconfirmed ?? []), e.id], ...(at !== undefined ? { lastLineAt: at } : {}) };
      // Sent while Claude works, or waits on a card: it waits at the bottom
      // until Claude takes it (port item 72; decision 55), not among the steps.
      if (s.busy || s.compacting || s.pending.length || o.held || o.restored || (s.queue ?? []).length) return { ...n, entries: { ...n.entries, [e.id]: e }, queue: [...(s.queue ?? []), e.id] };
      return put(n, e, null);
    }
    case "_dequeued": {
      // Taken back before Claude took it (cancel_async_message): gone, its text back in the draft.
      const id = String(o.id);
      if (!(s.queue ?? []).includes(id)) return s;
      const entries = { ...s.entries };
      delete entries[id];
      return { ...s, entries, queue: s.queue.filter((x) => x !== id), unconfirmed: (s.unconfirmed ?? []).filter((x) => x !== id) };
    }
    case "_process": {
      const gone = o.state === "closed" || o.state === "error";
      let n: ChatState = {
        ...s,
        process: o.state as ProcessState,
        processError: (o.error as string) ?? null,
        ...(gone ? { busy: false, streaming: null, pending: [], compacting: false, applied: null, remote: null, remoteOff: undefined, background: [] } : {}),
        // Any process ends the offer to continue a step (63): the owner went on another way, or took it.
        ...(o.state === "starting" ? { rerunOffer: null } : {}),
      };
      // Its background tasks went with it (a crash sends no background_tasks_changed): their rows end, nothing holds the next process (41, 71).
      if (gone) {
        const at = typeof o.at === "number" ? o.at : undefined;
        for (const e of Object.values(s.entries)) if (e.kind === "tool" && e.background && !e.taskEnd) n = patch(n, e.id, "tool", () => ({ taskEnd: "stopped", ...(at !== undefined ? { taskEndAt: at } : {}) }));
      }
      return n;
    }
    case "_answered": {
      const p = s.pending.find((x) => x.requestId === o.requestId);
      let n: ChatState = { ...s, pending: s.pending.filter((x) => x.requestId !== o.requestId) };
      if (p?.toolUseId) n = patch(n, p.toolUseId, "tool", () => ({ status: o.behavior === "deny" ? "denied" : "running" }));
      return n;
    }
    case "_proposed":
      return {
        ...s,
        pending: s.pending.map((p) => (p.requestId === o.requestId ? { ...p, input: o.input as Record<string, unknown>, kept: typeof o.kept === "string" ? o.kept : undefined } : p)),
      };
    case "_planComments":
      return { ...s, pending: s.pending.map((p) => (p.requestId === o.requestId ? { ...p, comments: o.comments as PlanComment[] } : p)) };
    case "_unsent":
      return confirm(s, String(o.id), { held: false, unsent: true });
    // The offer to continue a step, ended with no process: past Claude Code's limits when the owner clicked (63).
    case "_offerEnd":
      return { ...s, rerunOffer: null };
    case "_context":
      return { ...s, context: o.usage as ContextUsage };
    case "_mcp":
      return { ...s, mcp: mcpServers(o.servers) };
    case "_models":
      return { ...s, models: o.models as ModelInfo[] };
    case "_applied":
      return { ...s, applied: o.applied as AppliedSettings };
    case "_remote": {
      // Turned off by the owner: `off` is the epoch of the bridge that went.
      const remote = (o.remote as RemoteState | null) ?? null;
      return { ...s, remote, remoteOff: !remote && typeof o.off === "number" ? o.off : undefined };
    }
    case "_remoteDefault":
      return { ...s, remoteByDefault: o.on === true };
    case "_limitPrefs":
      return { ...s, limitPrefs: o.prefs as LimitPrefs };
    case "_limitWait":
      return { ...s, limitWait: (o.wait as LimitWait | null) ?? null };
    case "_remoteStartup":
      return { ...s, remoteStartup: { setting: o.setting === true, on: o.on === true } };
    case "_effort":
      return { ...s, effort: typeof o.effort === "string" ? o.effort : null, ultracode: o.ultracode === true };
    case "_model":
      return { ...s, model: String(o.model) };
    case "_mode":
      return { ...s, mode: String(o.mode) };
    case "_title":
      return { ...s, title: String(o.title) };
    case "_side": {
      const id = String(o.id);
      const side = s.side ?? [];
      if (typeof o.question === "string") return { ...s, side: [...side, { id, question: o.question, pending: true }] };
      return {
        ...s,
        side: side.map((q) => (q.id === id ? { ...q, pending: false, ...(typeof o.error === "string" ? { error: o.error } : { response: typeof o.response === "string" ? o.response : null }) } : q)),
      };
    }
    case "_sideClear":
      return { ...s, side: (s.side ?? []).filter((q) => q.pending) };
    case "_handoff":
      return s.pending.some((x) => x.requestId === o.requestId) ? s : { ...s, pending: [...s.pending, { requestId: String(o.requestId), toolName: "handoff", input: { prompt: String(o.prompt ?? "") }, form: "handoff" }] };
    case "_note":
      return note(s, String(o.text), (o.tone as NoteEntry["tone"]) ?? "info", typeof o.kept === "string" ? o.kept : undefined, o.offer === "rerun" ? "rerun" : undefined);
    default:
      return s;
  }
}

/**
 * The chat a handoff starts (decision 103), in the same panel: `prev`'s whole
 * visible history above a divider naming the handoff, and the prompt in the
 * divider. What was live in it — a step still running, a question — ended with
 * its process, so it shows as done; the counter carries on from `prev`'s, so
 * no new entry takes an old one's id.
 */
export function carryTimeline(prev: ChatState, next: ChatState, prompt: string): ChatState {
  const entries: Record<string, Entry> = {};
  for (const [id, e] of Object.entries(prev.entries)) entries[id] = e.kind === "tool" && (e.status === "running" || e.status === "awaiting") ? { ...e, status: "done" } : e;
  const id = `n:${prev.seq}:handoff`;
  entries[id] = { kind: "note", id, text: "Handed off to a fresh session", tone: "handoff", detail: prompt };
  return { ...next, timeline: [...prev.timeline, id], entries, seq: prev.seq + 1 };
}
