// One chat: its state, and the `claude` process behind it while it is in use.
// A chat's process does not outlive its use (decision 41): it closes a set
// time after the last input or reply — Claude's default prompt-cache
// lifetime — unless a background task runs or it waits on the owner, and the
// next message resumes it.

import { randomUUID } from "crypto";
import { EventEmitter } from "events";
import * as fs from "fs";
import { ClaudeProcess, SpawnSpec, chatEnv } from "./process";
import { HostHooks, answererFor, initializeRequest } from "./host";
import { findTranscript, holdsMessage, projectsRoot } from "./transcript";
import { appendTitle } from "./history";
import { ChatState, Pending, carryTimeline, chatStatus, initialState, reduce, reduceAll } from "./reducer";
import { HANDOFF_DONE, HANDOFF_STAY, HandoffPort } from "../handoff";
import { anyMovable, soonMovable } from "./tasks";
import { Attachment, ContextItem, Outgoing, outgoing, stripInvisible } from "./message";
import type { AppliedSettings, ContextUsage, ModelInfo, PermissionDecision, WireMessage } from "./types";
import { DIALOG_CANCELLED, answerable, unansweredNote } from "./dialogs";
import { Destination, PlanComment, alwaysPermissions, planFeedback } from "./cards";
import { isRefreshLockError } from "../loginGate";
import { isSignInError } from "../signIn";
import { ContainerLogin, containerDownLine, containerEnv, containerProjectsRoot, containerWorkdir } from "../containerLogin";
import { DEFAULT_LIMIT_PREFS, LimitPrefs, LimitWait, MAX_FRUITLESS, RESET_SLACK_MS, RateLimitInfo, WAIT_TICK_MS, continueText, limitHitOf, limitName, limitReply, rateLimitOf, sendAt } from "../afterLimit";

export interface ChatOptions {
  sessionId: string;
  cwd: string;
  claudePath: string;
  /** True when the session already has a transcript, so the first process resumes it. */
  existing: boolean;
  idleMs: number;
  mode?: string;
  env?: NodeJS.ProcessEnv;
  /** A container login (decision 122): `claude` runs in the agent container, and its transcripts are on the exchange folder. */
  container?: ContainerLogin;
  /** Extra CLI flags, for tests (a stripped model, no MCP, ...). */
  extraArgs?: string[];
  /** A fork (decision 73): the first process copies `from`'s conversation up to its entry `at`. */
  fork?: { from: string; at: string };
  log?: (line: string) => void;
  /** What the panel does for the CLI (decisions 61, 65), read as each process starts: settings may have changed. Given the chat's folder. */
  hooks?: (cwd: string, chat: HandoffPort) => HostHooks;
  /** An agent's handoff (103) goes on: starts the fresh session with the prompt in this chat's panel; false when it could not start. */
  switchTo?: (prompt: string) => Promise<boolean>;
  /**
   * Back after a reload with no conversation on record (63): a process of
   * it may have left a transcript of queue lines, so its first process
   * looks, as one after a crash in the first turn does.
   */
  settle?: boolean;
  /** Why something outside the process keeps it up — a Promptu dialog or prompt still the owner's (96) — or null. */
  hold?: () => string | null;
  /** Whether the chat is open — a tab, or the sidebar's chat: a bridge started at startup holds the process only then (100). */
  open?: () => boolean;
  /** What a process waits on before it spawns: the login's warm-up while its token is due (105), else null. */
  gate?: () => Promise<void> | null;
  /** After a turn ended on the CLI's refresh lock (105): warms the login up until it is fresh. Whether it is. */
  recover?: () => Promise<boolean>;
  /** A turn ended on the CLI's sign-in failure (125): the window marks the chat's login, and its chats show the card. */
  signedOut?: () => void;
  /** What a usage limit hit does (109): the menu's switches as the machine's settings start them, and whether the handoff tool is declared at all (103). */
  limits?: { prefs: LimitPrefs; handoffTool: boolean };
  /** After a limit's reset, before the message goes (109); tests shorten it. */
  limitSlackMs?: number;
}

/** The owner's message as it went: sent again after the refresh lock (105) or a sign-in (125). */
interface SentMessage {
  uuid: string;
  out: Outgoing;
  text: string;
  images: number;
  context: ContextItem[];
}

/**
 * One of the owner's messages the CLI had not taken, as a reload writes it
 * down (decision 63): its words and what went with it, never its images —
 * those it only counts.
 */
export interface Untaken {
  text: string;
  uuid?: string;
  /** Held for a compaction that will not come now. */
  held?: boolean;
  images?: number;
  context?: ContextItem[];
}

/** `rewind_files`' answer, as the CLI gives it. */
export interface RewindResult {
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
  /** Paths left alone because they are links. */
  skippedLinks?: number;
}

/** What goes with a message besides its text and images (decisions 56, 58, 60). */
export interface SendExtra {
  /** The editor's selection or open file, a terminal's output: blocks before the text. */
  context?: ContextItem[];
  /** Long pastes the owner made, marked by the CLI where the message still holds them. */
  pastes?: string[];
}

/** Claude Code's own words for a step rerun after a reload, and for one that will not be (decision 63). */
export const RERUN_NOTE = "Continuing the step that was interrupted when the window reloaded.";
export const NO_REPLY_NOTE = "No reply was recorded for this message before the session was reloaded.";
/** A step a reload cut off is continued only on the owner's word (63): the note that offers it, with its button. */
export const RERUN_OFFER_NOTE = "The window reloaded while Claude was working: the interrupted step was not continued.";
/** A step a real close cut off is not offered (111): the chat says so, and no reply follows. */
export const CLOSED_MID_TURN_NOTE = "The window closed while Claude was working: the interrupted step was not continued, and no reply follows.";
/** How old a step the CLI reruns, as Claude Code sets it (an hour). */
export const RERUN_MAX_AGE_MS = 3_600_000;
/** A turn ended on the CLI's refresh lock (105): what the chat does next, then how it went. */
export const LOCK_RESEND_NOTE = "Claude Code could not refresh the login: another of its processes held the refresh. Your message goes again once the login is refreshed.";
export const LOCK_REFRESH_NOTE = "Claude Code could not refresh the login: another of its processes held the refresh. Refreshing it now.";
export const LOCK_FRESH_NOTE = "The login is refreshed: send again to go on.";
export const LOCK_STALE_NOTE = "The login is still not refreshed. Send again in a minute; if it keeps failing, sign in again with /login in Claude Code.";
/** A turn ended on the login's expired sign-in (125): its message goes again once the login is signed in. */
export const SIGNED_OUT_RESEND_NOTE = "The login's sign-in has expired. Your message goes again once you sign in.";
/** The login is signed in again (125): `who` names the login and the account it now holds. */
export const signedInNote = (who: string, resent: boolean): string => `Signed in again: ${who}.${resent ? " Your message goes again." : ""}`;

/** initialize's `models`, trimmed to what the model pill reads: each alias and the effort levels it takes. */
export function modelInfos(list: unknown): ModelInfo[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m): m is Record<string, unknown> => !!m && typeof m === "object" && typeof (m as { value?: unknown }).value === "string")
    .map((m) => ({
      value: String(m.value),
      ...(typeof m.resolvedModel === "string" ? { resolved: m.resolvedModel } : {}),
      levels: m.supportsEffort && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.map(String) : [],
    }));
}

/**
 * Whether initialize's answer says the host starts the bridge at startup
 * (100), by Claude Code's panel's own test: Remote Control at startup is on
 * and available, and on by the owner's setting — or, on only by Claude
 * Code's default, with its IDE gate open. The CLI starts none for a host
 * [measured 2.1.287, 2.1.322].
 */
export function bridgesAtStartup(r: Record<string, unknown>): boolean {
  if (r.remote_control_auto_enable !== true || r.remote_control_available === false) return false;
  return r.remote_control_auto_on_by_default === false || r.ide_rc_auto_enable_gate === true;
}

/** What a chat shows of its login and folder before a process of its own runs (startupProbe.ts, EMB-164). */
export interface StartupInfo {
  models: ModelInfo[];
  /** `mcp_status`'s `mcpServers`, as the CLI sent them. */
  mcp: unknown[];
  /** Remote Control starts with a chat's process (`bridgesAtStartup`, 100). */
  remote: boolean;
  /** ...because Claude Code's default, not the owner's setting, turned it on: its notice. */
  remoteByDefault: boolean;
}

/** How long a side question may take, as Claude Code's panel allows (its SIDE_QUESTION_TIMEOUT_MS). */
const SIDE_MS = 300_000;

/** How many lines a followed transcript passes on to the page one by one; more go as a snapshot. */
const FOLLOW_AS_EVENTS = 50;

/** A line that says a compaction has run: its boundary. Any local command's output (`set_model`'s "Set model to …") says nothing of it. */
function isCompactEnd(o: WireMessage): boolean {
  return o.type === "system" && o.subtype === "compact_boundary";
}

/**
 * Events: `event` (one folded line or host event, for webviews to fold too),
 * `status` (the list-visible status changed), `closed` (the process went
 * away), `turn` (a turn ended: the result, and how many turns this chat has
 * had in this window), `suggestion` (the CLI's own guess at the next prompt,
 * decision 25), `unsent` (text that will not be sent — held for a
 * compaction that will not come, or not taken by a process that died — for
 * the draft).
 */
/** After the handoff's answer is written, the old process ends: closing at once could drop the answer. */
const HANDOFF_CLOSE_MS = 500;

export class Chat extends EventEmitter implements HandoffPort {
  state: ChatState;
  private proc: ClaudeProcess | undefined;
  private hasSession: boolean;
  private model: string | undefined;
  private sent = 0;
  private lastActivity = Date.now();
  private idleTimer: NodeJS.Timeout | undefined;
  private closing = false;
  private lastStatus: string;
  /**
   * The rest of a draft that waits for its /compact line's compaction to
   * finish (decision 36), then what was written while it waited, which goes
   * after it: each with its text for the draft and its entry, shown as
   * waiting for the compaction.
   */
  private held: Array<{ out: Outgoing; text: string; entry: string }> = [];
  /** A compaction ran since the last result: the /compact's own result then lets the held messages go. */
  private compactRan = false;
  private disposed = false;
  private ended = false;
  /** Turns ended in this window, compactions aside: naming runs after the first (decision 12). */
  turns = 0;
  /** Named with rename_session here: Claude's own ai-title no longer applies. */
  renamed = false;
  /** The next process reruns a step a window reload cut off (decision 63). */
  private rerun = false;
  /** Named by the owner (decision 75): Haiku's name does not come (decision 12). */
  handNamed = false;
  /** A name for a chat with no session yet, given once its first turn has ended. */
  private pendingTitle: string | null = null;
  /** The owner's last message as it went (105): sent again after a turn that ended on the login's refresh lock. */
  private lastSent: SentMessage | null = null;
  /** The message the running turn answers (its echo's uuid); whether a step of Claude's ran in it; whether it hit the lock. */
  private turnUuid: string | undefined;
  private turnRan = false;
  private turnLocked = false;
  /** The running turn ended on the CLI's sign-in failure (125). */
  private turnSignedOut = false;
  /** A turn ended on the login's expired sign-in, and it has not been signed in since (125): the message to send again, if any, and `sent` at that time. */
  private signInRetry: { again: SentMessage | null; sent: number } | null = null;
  /**
   * The owner's pick for a bridge at this chat's next process start (100,
   * EMB-164): false once turned off here, true once turned on, null to follow
   * Claude Code's setting.
   */
  private remoteWish: boolean | null = null;
  /** Claude Code's setting for a bridge at startup: this chat's process's initialize, else the login's probe (EMB-164). */
  private remoteSetting: boolean | null = null;
  /** A process of this chat's answered initialize: a probe's answer no longer applies (EMB-164). */
  private ownInit = false;
  /** The rail's Limits menu (109): what a usage limit hit does in this chat, and the handoff's switch (103). */
  private limitPrefs: LimitPrefs;
  /** The limit hit this chat waits on, and the timer that looks at the clock while it is armed (109). */
  private wait: LimitWait | null = null;
  private waitTimer: NodeJS.Timeout | undefined;
  /** This process's newest `rate_limit_event`, and the CLI's made-up limit reply in the running turn (109). */
  private rateLimit: RateLimitInfo | null = null;
  private turnLimit: string | null = null;
  /** Continues sent in a row whose turn the limit turned back before any step ran (109); the running turn answers one. */
  private fruitless = 0;
  private autoTurn = false;
  /** The last turn ended on its login, a usage limit or an expired sign-in (126): a hand-off to another login sends the continue first. */
  private stoppedByLogin = false;
  /** A hand-off to another login waiting for the running turn (126), and the messages that wait with it for the new session. */
  private moveTo: string | null = null;
  private moveHeld: Array<{ text: string; entry: string }> = [];

  /** The owner's name still waiting for the chat's first turn: what a reload must carry (decision 63). */
  get pendingName(): string | null {
    return this.pendingTitle;
  }

  /** The model the owner picked for this chat, undefined for the default (22): a reload and a fork carry it (review r4 N1). */
  get pickedModel(): string | undefined {
    return this.model;
  }

  /** A fork whose first process has not run yet (decision 73): where it starts from, for a reload to carry. */
  get pendingFork(): { from: string; at: string } | null {
    return this.hasSession ? null : (this.opts.fork ?? null);
  }

  constructor(readonly opts: ChatOptions) {
    super();
    this.state = initialState(opts.sessionId, opts.mode ?? "auto");
    this.limitPrefs = { ...(opts.limits?.prefs ?? DEFAULT_LIMIT_PREFS) };
    this.state = { ...this.state, cwd: opts.cwd, limitPrefs: this.limitPrefs, handoffTool: opts.limits?.handoffTool ?? true, limitWait: null };
    this.hasSession = opts.existing;
    this.lastStatus = chatStatus(this.state);
  }

  get sessionId(): string {
    return this.opts.sessionId;
  }

  /** The chat's own login's `projects/` folder (decision 101), where `last_session` reads. */
  get projectsRoot(): string {
    return this.rootFor(this.opts.env ?? chatEnv());
  }

  private rootFor(env: NodeJS.ProcessEnv): string {
    return this.opts.container ? containerProjectsRoot(this.opts.container) : projectsRoot(env);
  }

  /** The folder the transcript's project folder is named for: the container's working path, not the host folder the chat is shown in. */
  get transcriptCwd(): string {
    return this.opts.container ? containerWorkdir(this.opts.container) : this.opts.cwd;
  }

  get container(): ContainerLogin | undefined {
    return this.opts.container;
  }

  get running(): boolean {
    return !!this.proc && !this.proc.exited;
  }

  /** Running and not closing: a control request now reaches the CLI. */
  private get live(): boolean {
    return this.running && !this.closing && !this.proc!.closing;
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** The session exists: a process of it has taken a message, or the chat came from a transcript. */
  get started(): boolean {
    return this.hasSession;
  }

  /** Folds history (from a transcript) without a process. */
  preload(events: WireMessage[]): void {
    this.state = reduceAll(this.state, events);
    this.emit("event", { type: "_snapshot" });
  }

  /**
   * Lines a transcript gained (a thread run elsewhere, every 3 s while it is
   * on screen): folded here as one batch — a line-by-line fold copies a long
   * chat's entries for every line, on the extension host — and passed on as
   * they are for the page to fold, or past a few dozen as one snapshot.
   */
  follow(events: WireMessage[]): void {
    this.state = reduceAll(this.state, events);
    if (events.length > FOLLOW_AS_EVENTS) {
      this.emit("event", { type: "_snapshot" });
      return;
    }
    for (const e of events) this.emit("event", e);
  }

  private dispatch(o: WireMessage): void {
    this.state = reduce(this.state, o);
    this.emit("event", o);
    const st = chatStatus(this.state);
    if (st !== this.lastStatus) {
      this.lastStatus = st;
      this.emit("status", st);
    }
  }

  private log(line: string): void {
    this.opts.log?.(`[${this.sessionId.slice(0, 8)}] ${line}`);
  }

  /** Messages written while the process was closing (an idle close under way): they go to the resumed one, once it has exited. */
  private queued: Array<Outgoing & { uuid?: string }> = [];
  /** Messages a reload cut off before the CLI took them (63): they go with Continue, or ahead of the owner's next message — never on their own. */
  private restored: Array<Outgoing & { uuid?: string }> = [];

  /**
   * Before a new chat's process starts again: one that died in its first
   * turn, before the reply that says the session exists, may have left a
   * transcript, and the CLI refuses `--session-id` for an id that has one
   * ("already in use") — every later message would fail the same way. A
   * transcript with the first message in it is resumed. One with only the
   * CLI's queue lines cannot be resumed either ("No conversation found"):
   * it holds no conversation, so it is set aside and the id starts afresh.
   */
  private settleSession(env: NodeJS.ProcessEnv): void {
    // A brand-new id has no transcript until a process of this chat's ran.
    if (this.hasSession || (!this.proc && !this.opts.settle)) return;
    const file = findTranscript(this.sessionId, this.transcriptCwd || undefined, this.rootFor(env));
    if (!file) return;
    if (holdsMessage(file)) {
      this.hasSession = true;
      this.log("a transcript from a process that died in the first turn: resumed");
      return;
    }
    const aside = `${file}.unstarted-${Date.now()}`;
    try {
      fs.renameSync(file, aside);
      this.log(`a transcript with no message, from a process that died in the first turn: set aside as ${aside}`);
    } catch (e) {
      this.log(`could not set aside ${file}: ${(e as Error).message}`);
    }
  }

  private ensureProcess(): ClaudeProcess {
    if (this.proc && !this.proc.exited) return this.proc;
    // File checkpoints, as Claude Code's panel runs the CLI
    // (`enableFileCheckpointing`): what a rewind of a message's files needs
    // (decision 73) — for every process, a rerun after a reload too (63).
    let env: NodeJS.ProcessEnv = { ...(this.opts.env ?? chatEnv()), CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "true" };
    this.settleSession(env);
    // The CLI's own rerun of an interrupted step, as Claude Code spawns it (63): this process only.
    const rerun = this.rerun;
    this.rerun = false;
    if (rerun) env = { ...env, CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1", CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS: String(RERUN_MAX_AGE_MS) };
    let label = rerun;
    // The panel's own hooks and MCP servers (61, 65), read as each process starts, in its one initialize.
    const declared = this.opts.hooks?.(this.opts.cwd, this) ?? {};
    // A container login declares no hook that acts on the host (122): its paths are the container's, not the editor's.
    const { beforeFileTool: _hostHook, ...inContainer } = declared;
    const hooks = this.opts.container ? inContainer : declared;
    const init = initializeRequest(hooks);
    // A due token is refreshed by one warm-up first (105): the spawn waits, what is sent meanwhile is held for it.
    const ready = this.opts.gate?.() ?? null;
    if (ready) this.log("the login's token is due: the process starts after its warm-up");
    const spec: SpawnSpec = {
      claudePath: this.opts.container ? this.opts.container.runtime : this.opts.claudePath,
      cwd: this.opts.cwd,
      ...(this.opts.container ? { container: this.opts.container } : {}),
      sessionId: this.sessionId,
      resume: this.hasSession,
      permissionMode: this.state.mode,
      model: this.model,
      env: this.opts.container ? containerEnv(env) : env,
      extraArgs: this.opts.extraArgs,
      ...(init ? { initialize: init } : {}),
      fork: this.hasSession ? undefined : this.opts.fork,
      // The chat's effort and Ultracode, in the process's own flag settings: never written to the owner's settings.
      settings: {
        ...(this.state.effort ? { effortLevel: this.state.effort } : {}),
        ...(this.state.ultracode ? { ultracode: true } : {}),
      },
      ...(ready ? { ready } : {}),
    };
    const proc = new ClaudeProcess(spec);
    // The models and the levels each takes; then what this process runs at.
    proc.on("initialized", (r: Record<string, unknown>) => {
      if (this.proc !== proc) return;
      if (Array.isArray(r.models)) this.dispatch({ type: "_models", models: modelInfos(r.models) });
      // Whether the bridge at startup is Claude Code's default's doing, not the owner's setting: its notice then says so (83; review r4 L6).
      const byDefault = r.remote_control_auto_enable === true && r.remote_control_auto_on_by_default === true;
      if (byDefault !== !!this.state.remoteByDefault) this.dispatch({ type: "_remoteDefault", on: byDefault });
      this.ownInit = true;
      this.remoteSetting = bridgesAtStartup(r);
      this.showRemoteStartup();
      // The CLI never starts that bridge for a host: the host does, as Claude Code's panel does (100).
      if ((this.remoteWish ?? this.remoteSetting) && !this.state.remote) void this.bridge(proc, true);
      void this.readSettings();
    });
    // Their callbacks are answered in process.ts and never reach the refusal below (66).
    if (init) proc.answerer = answererFor(hooks, (l) => this.log(l));
    this.proc = proc;
    this.closing = false;
    this.dispatch({ type: "_process", state: "starting" });
    proc.on("message", (o: WireMessage) => {
      if (this.proc !== proc) return;
      // When it came, on the host's clock: the pages fold the same time (decision 68).
      o._at = Date.now();
      if (this.state.process !== "running") this.dispatch({ type: "_process", state: "running" });
      // A request nothing here can show is refused at once, never left to wait (decision 66).
      if (o.type === "control_request" && !answerable(o.request as { subtype?: string } | undefined)) {
        const r = o.request as { subtype?: string; dialog_kind?: string } | undefined;
        this.log(`refused ${r?.subtype}${r?.dialog_kind ? ` (${r.dialog_kind})` : ""}`);
        // An undeclared dialog is cancelled, as Claude Code's own panel answers one; anything else is an error.
        if (r?.subtype === "request_user_dialog") proc.answer(String(o.request_id), DIALOG_CANCELLED);
        else proc.refuse(String(o.request_id), unansweredNote(r));
      }
      if (o.type === "prompt_suggestion") {
        if (typeof o.suggestion === "string") this.emit("suggestion", o.suggestion);
        return;
      }
      if ((o.type === "user" && o.isReplay) || o.type === "result") this.hasSession = true;
      // What a turn that ends on the refresh lock may send again (105): the message it answers, if no step of Claude's ran.
      if (o.type === "user" && o.isReplay) {
        this.turnUuid = typeof o.uuid === "string" ? o.uuid : undefined;
        this.turnRan = false;
        this.turnLimit = null;
        // A turn under way — the owner's, a continue of ours, the CLI's own after a reset — is what the wait was for (109).
        if (this.wait) this.clearWait("a turn started");
      } else if (o.type === "assistant" && !o.parent_tool_use_id) {
        const hit = limitReply(o);
        if (isRefreshLockError(o)) this.turnLocked = true;
        else if (isSignInError(o)) this.turnSignedOut = true;
        else if (hit !== null) this.turnLimit = hit;
        else this.turnRan = true;
      } else if (o.type === "rate_limit_event") {
        this.rateLimit = rateLimitOf(o.rate_limit_info) ?? this.rateLimit;
      }
      // The rerun's first frame says so (`resume_reason`): the label goes before it.
      if (label && typeof o.resume_reason === "string") {
        label = false;
        this.dispatch({ type: "_note", text: RERUN_NOTE, tone: "info" });
      }
      this.dispatch(o);
      if (this.held.length && isCompactEnd(o)) this.compactRan = true;
      if (o.type === "result") {
        this.touch();
        const ok = !o.is_error && o.subtype === "success";
        // The /compact's own result names it (CLI 2.1.287) — or, unnamed, ran no turn after a boundary; any other is a turn's, and a boundary in it an auto-compaction.
        const ran = this.compactRan;
        const own = o.local_command === "compact" || (o.local_command === undefined && ran && o.num_turns === 0);
        this.compactRan = false;
        // A turn that failed or was stopped before the held /compact ran, or
        // a compaction that ended without its boundary: it will not finish,
        // so what waits on it never goes on its own.
        if (this.held.length && (own ? !(ok && ran) : !ok)) this.releaseHeld();
        if (this.held.length && own) {
          // The compaction finished: now the rest of the draft, and what came after it, in order.
          const held = this.held;
          this.held = [];
          for (const h of held) this.deliver(h.out, this.uuidOf(h.entry));
        } else {
          this.turns++;
          this.emit("turn", o, this.turns);
        }
        if (this.pendingTitle !== null) {
          const t = this.pendingTitle;
          this.pendingTitle = null;
          void this.rename(t);
        }
        if (this.turnLocked) {
          this.turnLocked = false;
          void this.afterRefreshLock(this.turnRan ? undefined : this.turnUuid);
        }
        if (!own) this.stoppedByLogin = this.turnSignedOut || this.turnLimit !== null;
        if (this.turnSignedOut) {
          this.turnSignedOut = false;
          this.afterSignedOut(this.turnRan ? undefined : this.turnUuid);
        }
        if (!own) this.afterTurnLimit();
        void this.refreshContext();
        // A hand-off waiting for this turn goes now (126).
        if (this.moveTo !== null && !own) this.emit("moveDue", this.moveTo);
      } else if (o.type === "system" && (o.subtype === "background_tasks_changed" || o.subtype === "task_notification")) {
        this.touch();
      }
    });
    proc.on("error", (err: Error) => {
      if (this.proc !== proc) return;
      // Node gives a missing cwd the same ENOENT as a missing executable.
      const cwdGone = !this.opts.container && this.opts.cwd !== "" && !fs.existsSync(this.opts.cwd);
      const msg =
        (err as NodeJS.ErrnoException).code !== "ENOENT"
          ? err.message
          : this.opts.container
            ? `container runtime not found: ${this.opts.container.runtime}`
            : cwdGone
            ? `the chat's folder no longer exists: ${this.opts.cwd}`
            : `claude not found: ${this.opts.claudePath}`;
      this.log(`spawn failed: ${msg}`);
      // It took nothing: what was sent to it goes back to the owner, as after a crash.
      this.releaseUntaken();
      this.dispatch({ type: "_process", state: "error", error: msg, at: Date.now() });
      this.emit("closed");
    });
    proc.on("exit", (info: { code: number | null; signal: string | null; stderr: string }) => {
      if (this.proc !== proc) return;
      const expected = this.closing;
      // Gone on its own (a crash, a kill): what it had not taken goes back to
      // the owner — a held rest included, as for a stopped compaction (36).
      if (!expected) this.releaseUntaken();
      this.log(`exit ${info.code ?? info.signal}${expected ? " (idle close)" : ""}`);
      // A signal (killed, out of memory, a crash) is no idle close either.
      if (!expected && (info.code || info.signal)) {
        const down = this.opts.container ? containerDownLine(this.opts.container, info.stderr) : null;
        this.dispatch({ type: "_process", state: "error", error: down ?? (info.stderr.split("\n").slice(-3).join("\n") || `claude exited with ${info.code ?? info.signal}`), at: Date.now() });
      } else {
        this.dispatch({ type: "_process", state: "closed", at: Date.now() });
      }
      this.clearIdle();
      this.emit("closed");
      // Only after an idle close of ours does a process start again unasked.
      if (expected && this.queued.length && !this.disposed) {
        // Sent while it was closing: the next process, resumed, takes them.
        const q = this.queued;
        this.queued = [];
        setImmediate(() => {
          const next = this.ensureProcess();
          for (const c of q) next.sendUser(c.content, c.uuid, c.pastes);
          this.touch();
        });
      }
    });
    this.log(`spawn ${spec.resume ? "resume" : "new"} mode=${spec.permissionMode}${spec.model ? " model=" + spec.model : ""}`);
    proc.start();
    return proc;
  }

  // ------------------------------------------------------------- the owner

  /**
   * The owner's message. What shows nothing never goes as the owner's words
   * (decision 56): the composer strips a draft and shows the owner; a reply
   * chip, the handoff and Start work's prompt, which a model or the desk
   * wrote, are stripped here, the one way every message goes.
   */
  send(text: string, images: Attachment[] = [], extra: SendExtra = {}): void {
    if (this.ended) {
      this.note("This chat has ended: it takes no more input.", "error");
      return;
    }
    // The owner's own word: the continues start counting again (109).
    this.fruitless = 0;
    this.autoTurn = false;
    text = stripInvisible(text).text;
    const context = extra.context ?? [];
    // Its own uuid: the CLI's queue knows it by it, to take it back or send it now (port item 72).
    const uuid = randomUUID();
    const n = ++this.sent;
    // Behind a /compact's held rest, it waits too: it must not overtake it (36).
    const held = this.held.length > 0;
    // A hand-off to another login waits for the turn: this goes with it, to the new session (126).
    const moving = this.moveTo !== null;
    this.dispatch({ type: "_sent", n, text, images: images.length, at: Date.now(), uuid, ...(held || moving ? { held: true } : {}), ...(context.length ? { context } : {}) });
    const out = outgoing(text, images, context, extra.pastes);
    if (moving) this.moveHeld.push({ text, entry: `s:${n}` });
    else if (held) this.held.push({ out, text, entry: `s:${n}` });
    else {
      this.lastSent = { uuid, out, text, images: images.length, context };
      this.deliver(out, uuid);
    }
    this.touch();
  }

  /**
   * A turn ended on the CLI's refresh lock (105): the login is warmed up
   * until it is fresh, then `uuid`'s message — the one the turn answered,
   * undefined when a step of Claude's ran in it — goes again, once, unless
   * the owner has sent something since. Only the owner's own message, as it
   * went the first time; one sent again is not sent a third time.
   */
  private async afterRefreshLock(uuid: string | undefined): Promise<void> {
    if (!this.opts.recover) return;
    const again = uuid !== undefined && this.lastSent?.uuid === uuid ? this.lastSent : null;
    if (again) this.lastSent = null;
    const sent = this.sent;
    this.dispatch({ type: "_note", text: again ? LOCK_RESEND_NOTE : LOCK_REFRESH_NOTE, tone: "info" });
    const fresh = await this.opts.recover();
    // A chat that ended with its issue meanwhile takes no message (105, 104).
    if (this.disposed || this.ended) return;
    if (!fresh) {
      this.log("the login is still due after the warm-ups: nothing sent again");
      this.dispatch({ type: "_note", text: LOCK_STALE_NOTE, tone: "error" });
      return;
    }
    if (!again || this.sent !== sent) {
      if (again) this.log("not sent again: the owner sent since");
      this.dispatch({ type: "_note", text: LOCK_FRESH_NOTE, tone: "info" });
      return;
    }
    this.log("sent again after the login's refresh");
    const n = ++this.sent;
    const id = randomUUID();
    this.dispatch({ type: "_sent", n, text: again.text, images: again.images, at: Date.now(), uuid: id, ...(again.context.length ? { context: again.context } : {}) });
    this.deliver(again.out, id);
    this.touch();
  }

  /**
   * A turn ended on the CLI's sign-in failure (125): the window marks the
   * login, and `uuid`'s message — the one the turn answered, undefined when
   * a step of Claude's ran — is kept to go again once it is signed in.
   */
  private afterSignedOut(uuid: string | undefined): void {
    const again = uuid !== undefined && this.lastSent?.uuid === uuid ? this.lastSent : null;
    if (again) this.lastSent = null;
    // A later turn that failed too: its message is the one that goes, the earlier one the owner sent past.
    this.signInRetry = { again, sent: this.sent };
    if (again) this.dispatch({ type: "_note", text: SIGNED_OUT_RESEND_NOTE, tone: "info" });
    this.opts.signedOut?.();
  }

  /**
   * The chat's login is signed in again (125): a chat a turn of which ended
   * on the expiry says so, naming the login and its account (`who`), and
   * sends the message the expiry stopped, once, unless the owner has sent
   * something since. A chat no turn of which failed is left as it is.
   */
  afterSignIn(who: string): void {
    const r = this.signInRetry;
    this.signInRetry = null;
    if (!r || this.disposed || this.ended) return;
    const again = r.again;
    const resend = !!again && this.sent === r.sent;
    if (again && !resend) this.log("not sent again after the sign-in: the owner sent since");
    this.dispatch({ type: "_note", text: signedInNote(who, resend), tone: "info" });
    if (!again || !resend) return;
    this.log("sent again after the sign-in");
    const n = ++this.sent;
    const id = randomUUID();
    this.dispatch({ type: "_sent", n, text: again.text, images: again.images, at: Date.now(), uuid: id, ...(again.context.length ? { context: again.context } : {}) });
    this.deliver(again.out, id);
    this.touch();
  }

  /** Whether a turn of this chat ended on the login's expired sign-in, not signed in since (125). */
  get waitsOnSignIn(): boolean {
    return this.signInRetry !== null;
  }

  /** To the running process; while one is closing, to the next, once it has gone (decision 41). What a reload gave back goes first. */
  private deliver(out: Outgoing, uuid?: string): void {
    if (this.ended) return;
    const lines = [...this.takeRestored(), { content: out.content, pastes: out.pastes, uuid }];
    if (this.proc && !this.proc.exited && (this.closing || this.proc.closing)) {
      this.queued.push(...lines);
      return;
    }
    this.sendLines(this.ensureProcess(), lines);
  }

  private sendLines(proc: ClaudeProcess, lines: Array<Outgoing & { uuid?: string }>): void {
    for (const l of lines) if (!proc.sendUser(l.content, l.uuid, l.pastes) && !proc.exited) this.queued.push(l);
  }

  private takeRestored(): Array<Outgoing & { uuid?: string }> {
    const r = this.restored;
    this.restored = [];
    return r;
  }

  /**
   * The owner's messages the CLI has not taken, oldest first, for a reload
   * to give back (decision 63): sent and not echoed, queued, held, written
   * while the process closed. Before the session is on record, every one
   * sent here (`s:`; a fork's copied history is its parent's): none of them
   * is in a transcript yet.
   */
  untaken(): Untaken[] {
    const st = this.state;
    const ids = this.hasSession ? (st.unconfirmed ?? []) : [...st.timeline, ...(st.queue ?? [])];
    const out: Untaken[] = [];
    for (const id of ids) {
      const e = st.entries[id];
      if (!id.startsWith("s:") || e?.kind !== "user" || e.unsent || (!e.text.trim() && !e.images)) continue;
      out.push({ text: e.text, ...(e.uuid ? { uuid: e.uuid } : {}), ...(e.held ? { held: true } : {}), ...(e.images ? { images: e.images } : {}), ...(e.context?.length ? { context: e.context } : {}) });
    }
    return out;
  }

  /**
   * After a reload (63): messages the CLI had not taken wait above the
   * input again, as they did, and go to the process Continue starts — the
   * CLI takes them after the step it reruns [measured, 2.1.287] — or ahead
   * of the owner's next message.
   */
  restoreQueued(list: Untaken[]): void {
    for (const w of list) {
      const uuid = w.uuid ?? randomUUID();
      const context = w.context ?? [];
      this.dispatch({ type: "_sent", n: ++this.sent, text: w.text, images: 0, restored: true, at: Date.now(), uuid, ...(context.length ? { context } : {}) });
      this.restored.push({ ...outgoing(w.text, [], context), uuid });
    }
  }

  /** The step a reload cut off waits for the owner's word (63): a note with its button. */
  offerRerun(): void {
    this.dispatch({ type: "_note", text: RERUN_OFFER_NOTE, tone: "info", offer: "rerun" });
  }

  /**
   * That offer ended with no process (63; review r5 N4): by the owner's
   * click the step was past Claude Code's limits, and the CLI would start
   * and rerun nothing. The chat says no reply follows, and the messages that
   * waited for the step go back to the draft, marked not sent. How many.
   */
  withdrawRerun(): number {
    this.dispatch({ type: "_offerEnd" });
    this.dispatch({ type: "_note", text: NO_REPLY_NOTE, tone: "info" });
    const back = this.takeRestored();
    for (const r of back) {
      const e = Object.values(this.state.entries).find((x) => x.kind === "user" && x.id.startsWith("s:") && x.uuid === r.uuid);
      if (e?.kind !== "user") continue;
      this.dispatch({ type: "_unsent", id: e.id });
      if (e.text.trim()) this.emit("unsent", e.text);
    }
    return back.length;
  }

  private uuidOf(entryId: string | null): string | undefined {
    const e = entryId ? this.state.entries[entryId] : undefined;
    return e?.kind === "user" ? e.uuid : undefined;
  }

  /**
   * The compact card's draft (decision 36): its `/compact focus on: …` line
   * goes first, and the rest once that compaction has finished — shown at
   * once as a message waiting for it.
   */
  sendAfterCompact(compact: string, rest: string, images: Attachment[] = [], extra: SendExtra = {}): void {
    const waiting = this.held.length > 0;
    this.send(compact);
    rest = stripInvisible(rest).text;
    const context = extra.context ?? [];
    // Behind another card's rest, this /compact and its rest wait in line after it.
    if (!waiting) this.compactRan = false;
    const n = ++this.sent;
    this.held.push({ out: outgoing(rest, images, context, extra.pastes), text: rest, entry: `s:${n}` });
    this.dispatch({ type: "_sent", n, text: rest, images: images.length, held: true, at: Date.now(), uuid: randomUUID(), ...(context.length ? { context } : {}) });
  }

  /**
   * After a process went away on its own: every message it had not taken
   * (sent but not echoed back, written while it was dying, or held for
   * after its compaction) is marked not sent and its text goes back to the
   * draft. Nothing is sent again to a process the owner did not start: a
   * crash is no idle close.
   */
  private releaseUntaken(): void {
    this.held = [];
    this.compactRan = false;
    this.queued = [];
    this.restored = [];
    const ids = [...(this.state.unconfirmed ?? [])];
    for (const id of ids) {
      const e = this.state.entries[id];
      this.dispatch({ type: "_unsent", id });
      if (e?.kind === "user" && e.text.trim()) this.emit("unsent", e.text);
    }
    if (ids.length) this.log(`${ids.length} message(s) not taken before the exit: back in the draft`);
  }

  /**
   * The held rest, and what waited behind it, goes back to the owner: marked
   * not sent, its text back in the draft (`unsent`) — a compaction that was
   * stopped or failed must not let it go out later, in the middle of other
   * work.
   */
  private releaseHeld(): void {
    if (!this.held.length) return;
    const held = this.held;
    this.held = [];
    this.compactRan = false;
    for (const h of held) {
      this.dispatch({ type: "_unsent", id: h.entry });
      this.emit("unsent", h.text);
    }
    this.log(`${held.length} held message(s) not sent: back in the draft`);
  }

  answer(requestId: string, decision: PermissionDecision): void {
    const p = this.state.pending.find((x) => x.requestId === requestId);
    if (!p || !this.proc) return;
    this.proc.answer(requestId, decision as unknown as Record<string, unknown>);
    this.dispatch({ type: "_answered", requestId, behavior: decision.behavior });
    this.touch();
  }

  /**
   * After a window reload (decision 63): starts the process, sending
   * nothing, with the CLI's own CLAUDE_CODE_RESUME_INTERRUPTED_TURN — the
   * CLI reruns a step the reload cut off, if the transcript ends in one.
   */
  continueInterrupted(): void {
    if (this.running || this.disposed || this.ended) return;
    this.rerun = true;
    // What a reload gave back goes too: the CLI takes it after the step.
    this.sendLines(this.ensureProcess(), this.takeRestored());
    this.touch();
  }

  // ------------------------------------------------- a usage limit (109)

  /** The rail's Limits menu: its switches and message, and the limit this chat waits on. */
  get limits(): { prefs: LimitPrefs; wait: LimitWait | null } {
    return { prefs: { ...this.limitPrefs }, wait: this.wait ? { ...this.wait } : null };
  }

  /** The handoff's switch (103, 109): on, an agent's handoff starts the fresh session at once; off, it asks on a card. */
  get autoHandoff(): boolean {
    return this.limitPrefs.handoff;
  }

  /** The owner changed the menu: a wait it covers is armed or disarmed at once. */
  setLimitPrefs(p: Partial<LimitPrefs>): void {
    const next: LimitPrefs = { ...this.limitPrefs };
    if (typeof p.session === "boolean") next.session = p.session;
    if (typeof p.weekly === "boolean") next.weekly = p.weekly;
    if (typeof p.handoff === "boolean") next.handoff = p.handoff;
    if (p.text !== undefined) next.text = continueText(p.text);
    this.limitPrefs = next;
    this.dispatch({ type: "_limitPrefs", prefs: next });
    if (this.wait && !this.wait.stopped) this.showWait({ ...this.wait, armed: this.armable(this.wait) });
  }

  /** The owner's Cancel in the menu: this limit's message does not go. */
  cancelWait(): void {
    if (!this.wait) return;
    this.log("limit wait cancelled by the owner");
    this.clearWait(null);
  }

  /** After a reload (63): the menu as it was, and a wait still ahead, armed again. */
  restoreLimits(saved: { prefs?: Partial<LimitPrefs>; wait?: LimitWait | null; fruitless?: number }): void {
    if (this.disposed || this.ended) return;
    if (saved.prefs) this.setLimitPrefs(saved.prefs);
    if (typeof saved.fruitless === "number") this.fruitless = saved.fruitless;
    if (saved.wait) this.showWait(saved.wait.stopped ? saved.wait : { ...saved.wait, armed: this.armable(saved.wait) });
  }

  /** How many continues in a row the limit turned back: a reload carries it, so a reload does not reset the bound. */
  get limitTries(): number {
    return this.fruitless;
  }

  /** A turn ended: on a limit hit, its wait; a continue's turn that ran a step clears the count. */
  private afterTurnLimit(): void {
    const reply = this.turnLimit;
    this.turnLimit = null;
    const auto = this.autoTurn;
    this.autoTurn = false;
    if (reply === null) {
      if (auto) this.fruitless = 0;
      return;
    }
    if (auto && this.turnRan) this.fruitless = 0;
    const hit = limitHitOf(reply, this.rateLimit);
    if (!hit) {
      this.log(`limit hit, but not one that resets: ${reply.slice(0, 120)}`);
      return;
    }
    const stopped = this.fruitless >= MAX_FRUITLESS;
    const wait: LimitWait = { ...hit, armed: false, ...(stopped ? { stopped: true } : {}) };
    if (!stopped) wait.armed = this.armable(wait);
    this.log(`limit hit: ${hit.limit ?? hit.window}, resets ${hit.resetsAt ?? "?"}${wait.armed ? ", continue armed" : stopped ? `, stopped after ${this.fruitless} continues` : ""}`);
    if (stopped) this.dispatch({ type: "_note", text: `The ${limitName(wait)} still turned Claude back after ${this.fruitless} continues: nothing more goes on its own. Send a message to go on.`, tone: "error" });
    this.showWait(wait);
  }

  /** Whether the menu's switch for the wait's limit is on, and its reset is known. */
  private armable(w: LimitWait): boolean {
    return w.resetsAt !== null && (w.window === "session" ? this.limitPrefs.session : this.limitPrefs.weekly);
  }

  private showWait(w: LimitWait): void {
    this.wait = w;
    this.dispatch({ type: "_limitWait", wait: w });
    this.armWait();
  }

  private clearWait(why: string | null): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = undefined;
    if (!this.wait) return;
    if (why) this.log(`limit wait cleared: ${why}`);
    this.wait = null;
    this.dispatch({ type: "_limitWait", wait: null });
  }

  /** Looks at the clock every minute while armed: a timer set for hours would fire late on a machine that slept through the reset. */
  private armWait(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = undefined;
    const w = this.wait;
    if (!w?.armed || this.disposed) return;
    const at = sendAt(w, this.opts.limitSlackMs ?? RESET_SLACK_MS)!;
    const left = at - Date.now();
    if (left <= 0) return void this.fireWait();
    this.waitTimer = setTimeout(() => this.armWait(), Math.min(left, WAIT_TICK_MS));
    this.waitTimer.unref?.();
  }

  /** The reset has come: the menu's message goes, unless the chat is busy or ended meanwhile. */
  private fireWait(): void {
    const w = this.wait;
    this.clearWait(null);
    if (!w || this.disposed || this.ended) return;
    if (this.state.busy || this.state.pending.length) {
      this.log("limit reset: the chat is busy, nothing sent");
      return;
    }
    const text = continueText(this.limitPrefs.text);
    const tries = this.fruitless + 1;
    this.log(`limit reset: sending the continue (${tries} in a row)`);
    this.dispatch({ type: "_note", text: `The ${limitName(w)} reset: "${text}" went on its own.`, tone: "info" });
    this.send(text);
    this.fruitless = tries;
    this.autoTurn = true;
  }

  // ------------------------------------------------- a hand-off to another login (126)

  /** Whether the last turn ended on its login: a usage limit or an expired sign-in. */
  get loginStopped(): boolean {
    return this.stoppedByLogin;
  }

  /** The login a hand-off waits to move this chat to, or null. */
  get movingTo(): string | null {
    return this.moveTo;
  }

  /**
   * A hand-off to `to` after the running turn: messages waiting in the CLI's
   * queue come back to wait with it, and what the owner writes meanwhile
   * waits too. `moveDue` fires when the turn ends. False when no turn runs:
   * the hand-off goes at once.
   */
  async queueMove(to: string): Promise<boolean> {
    if (!this.state.busy || this.ended) return false;
    this.moveTo = to;
    this.dispatch({ type: "_loginMove", to });
    this.log(`hand-off to ${to} waits for the turn`);
    for (const id of [...(this.state.queue ?? [])]) {
      const e = this.state.entries[id];
      if (e?.kind !== "user" || this.moveHeld.some((h) => h.entry === id)) continue;
      if (this.held.some((h) => h.entry === id)) {
        this.held = this.held.filter((h) => h.entry !== id);
      } else if (this.running && e.uuid) {
        let back = false;
        try {
          back = (await this.proc!.request("cancel_async_message", { message_uuid: e.uuid })).cancelled === true;
        } catch (err) {
          this.log(`hand-off: ${(err as Error).message}`);
        }
        // Claude took it already: it runs on this login, in this turn.
        if (!back) continue;
      }
      this.moveHeld.push({ text: e.text, entry: id });
    }
    // The turn ended while the queue came back: it goes now.
    if (this.moveTo === to && !this.state.busy) this.emit("moveDue", to);
    return true;
  }

  /** The owner's second click: the hand-off does not happen, and what waited with it goes here, in order. */
  cancelMove(): void {
    if (this.moveTo === null) return;
    this.log(`hand-off to ${this.moveTo} cancelled`);
    this.moveTo = null;
    this.dispatch({ type: "_loginMove", to: null });
    const waiting = this.moveHeld;
    this.moveHeld = [];
    for (const h of waiting) {
      this.dispatch({ type: "_dequeued", id: h.entry });
      this.send(h.text);
    }
  }

  /** What the new session takes over: the messages that waited, in order, gone from this chat. */
  takeMoved(): string[] {
    const waiting = this.moveHeld;
    this.moveHeld = [];
    for (const h of waiting) this.dispatch({ type: "_dequeued", id: h.entry });
    return waiting.map((h) => h.text);
  }

  /**
   * This chat went to another login: no continue goes from it, no sign-in
   * resends here, and its process ends. It stays on the list, readable, on
   * its own login (106).
   */
  movedAway(line: string): void {
    this.moveTo = null;
    this.dispatch({ type: "_loginMove", to: null });
    this.clearWait("handed off to another login");
    this.signInRetry = null;
    this.note(line);
    if (this.running) this.closeProcess();
  }

  /** Handoff cards (decision 103) waiting for the owner, by request id: the prompt as the agent wrote it, and the tool call's answer. */
  private handoffs = new Map<string, { prompt: string; decide: (d: { go: boolean; prompt: string }) => void }>();

  /**
   * The agent's `handoff(prompt)` (decision 103). As a card the owner sees the
   * prompt, editable, with Continue and Stay; Stay answers the call so the
   * agent carries on. Continue, or `immediate`, starts the fresh session in
   * this panel and ends this chat's process once the answer has gone.
   */
  async handoff(prompt: string, how: "card" | "immediate"): Promise<string> {
    const text = prompt.trim();
    if (!text) throw new Error("handoff needs a prompt: the fresh session's first message.");
    let go = true;
    let sent = text;
    if (how === "card") {
      const id = randomUUID();
      const d = await new Promise<{ go: boolean; prompt: string }>((decide) => {
        this.handoffs.set(id, { prompt: text, decide });
        this.dispatch({ type: "_handoff", requestId: id, prompt: text });
      });
      go = d.go;
      sent = d.prompt;
    }
    if (!go) return HANDOFF_STAY;
    if (!this.opts.switchTo || !(await this.opts.switchTo(sent))) throw new Error("The fresh session could not start; this session carries on.");
    const t = setTimeout(() => this.closeProcess(), HANDOFF_CLOSE_MS);
    t.unref?.();
    return HANDOFF_DONE;
  }

  /** The owner's choice on a handoff card: `prompt` is what they left in it (empty: as the agent wrote it). */
  decideHandoff(requestId: string, go: boolean, prompt?: string): void {
    const h = this.handoffs.get(requestId);
    if (!h) return;
    this.handoffs.delete(requestId);
    this.dispatch({ type: "_answered", requestId });
    h.decide({ go, prompt: prompt?.trim() || h.prompt });
  }

  /** This chat as the first part of a fresh session's: its history above a divider naming the handoff (103). */
  carryInto(prev: ChatState, prompt: string): void {
    this.state = carryTimeline(prev, this.state, prompt);
    this.emit("event", { type: "_snapshot" });
  }

  /** A line of the panel's own in the chat. */
  note(text: string, tone: "info" | "error" = "info"): void {
    this.dispatch({ type: "_note", text, tone });
  }

  /** Answers a dialog or an MCP server's elicitation (decision 66) as the CLI's schema has it. */
  respond(p: Pending, response: Record<string, unknown>): void {
    if (p.form !== "dialog" && p.form !== "elicitation") return;
    this.answer(p.requestId, response as unknown as PermissionDecision);
  }

  /**
   * Allow as asked, or with the CLI's own "don't ask again" suggestions:
   * those the owner kept (`picks`, by index; all when not named), each rule
   * and directory saved where the owner picked (decision 78) — the CLI
   * writes that settings file itself.
   */
  allow(p: Pending, always: boolean | { picks?: number[]; destination?: Destination } = false, input?: Record<string, unknown>): void {
    const d: PermissionDecision = { behavior: "allow", updatedInput: input ?? p.input };
    if (always && Array.isArray(p.suggestions) && p.suggestions.length) {
      const o = always === true ? {} : always;
      const kept = alwaysPermissions(p.suggestions, o.picks, o.destination);
      if (kept.length) d.updatedPermissions = kept;
    }
    this.answer(p.requestId, d);
  }

  /**
   * The owner kept only some of a pending Edit's or Write's changes in its
   * diff tab (decision 64): Allow now sends this input; `kept` says so on
   * the card (null: all of them).
   */
  propose(requestId: string, input: Record<string, unknown>, kept: string | null): void {
    if (!this.state.pending.some((p) => p.requestId === requestId)) return;
    this.dispatch({ type: "_proposed", requestId, input, kept });
  }

  deny(p: Pending, message = "The user declined this tool call."): void {
    this.answer(p.requestId, { behavior: "deny", message });
  }

  /**
   * A plan approved (decision 77) as Claude Code's card approves it: the
   * mode set first, then the plan allowed, and the session stays in that
   * mode [measured]. "auto" falls back to accept edits on a model that
   * refuses auto mode, as Claude Code's does [measured: Haiku answers "auto
   * mode unavailable for this model"]; "default" is "Yes, and manually
   * approve edits", ask mode with the CLI's own setMode beside the allow.
   */
  async approvePlan(p: Pending, mode: "auto" | "default"): Promise<void> {
    if (p.form !== "plan") return;
    if (mode === "auto") {
      const refused = await this.trySetMode("auto");
      if (refused !== null) this.note(`${(await this.trySetMode("acceptEdits")) === null ? "Approved with edits accepted" : "Approved, mode unchanged"}: ${refused.replace(/\.$/, "")}.`);
      this.answer(p.requestId, { behavior: "allow", updatedInput: p.input });
      return;
    }
    await this.trySetMode("default");
    this.answer(p.requestId, { behavior: "allow", updatedInput: p.input, updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }] });
  }

  /** The plan sent back (77): what the owner typed and the comments on its lines, in Claude Code's words; with neither the turn stops for the owner. */
  keepPlanning(p: Pending, typed: string): void {
    const { message, interrupt } = planFeedback(typed, p.comments ?? []);
    this.answer(p.requestId, { behavior: "deny", message, ...(interrupt ? { interrupt } : {}) });
  }

  /** The comments on a pending plan's lines, as its document tab has them (77). */
  planComments(requestId: string, comments: PlanComment[]): void {
    if (!this.state.pending.some((p) => p.requestId === requestId)) return;
    this.dispatch({ type: "_planComments", requestId, comments });
  }

  /** The mode as `setMode` sets it, without a note: null when set, else why not. */
  private async trySetMode(mode: string): Promise<string | null> {
    if (this.live) {
      try {
        await this.proc!.request("set_permission_mode", { mode });
      } catch (e) {
        return (e as Error).message;
      }
    }
    this.dispatch({ type: "_mode", mode });
    return null;
  }

  /** Claude's question answered (`AskUserQuestion` counts as approve, decision 8). */
  answerQuestion(p: Pending, answers: Record<string, string>): void {
    this.answer(p.requestId, { behavior: "allow", updatedInput: { ...p.input, answers } });
  }

  async interrupt(): Promise<void> {
    // Stop: nothing held for after the compaction goes out on its own later.
    this.releaseHeld();
    if (!this.running) return;
    try {
      await this.proc!.request("interrupt");
    } catch (e) {
      this.log(`interrupt: ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------- work that runs on its own

  /**
   * "Run in background" (port item 70): a Bash call or a subagent running in
   * the foreground goes on as a background task, and the turn goes on —
   * `background_tasks` with its tool_use_id, as Claude Code's own panel asks.
   */
  async runInBackground(toolUseId: string): Promise<void> {
    if (!this.running) return;
    try {
      const r = await this.proc!.request("background_tasks", { tool_use_id: toolUseId });
      if (r.backgrounded === false) this.dispatch({ type: "_note", text: "Not moved to the background: it may have just finished, or already run in the background.", tone: "error" });
    } catch (e) {
      this.dispatch({ type: "_note", text: `Not moved to the background: ${(e as Error).message}`, tone: "error" });
    }
  }

  /** Stops one background task — a shell, a Monitor, a subagent — and nothing else (port item 71). */
  async stopTask(taskId: string): Promise<void> {
    if (!this.running) return;
    try {
      await this.proc!.request("stop_task", { task_id: taskId });
    } catch (e) {
      this.dispatch({ type: "_note", text: `Task not stopped: ${(e as Error).message}`, tone: "error" });
    }
  }

  /** The end of a shell's or a Monitor's output (the last 8 KiB), running or ended; read-only, no turn. */
  async taskOutput(taskId: string): Promise<{ output: string; totalBytes: number; truncated: boolean }> {
    if (!this.running) throw new Error("claude is not running");
    const r = await this.proc!.request("get_task_output", { task_id: taskId }, 5000);
    return { output: String(r.output ?? ""), totalBytes: Number(r.total_bytes ?? 0), truncated: Boolean(r.truncated) };
  }

  /**
   * Takes back a message that waits for Claude (port item 72): the held
   * rest of a /compact draft, or one still in the CLI's queue
   * (`cancel_async_message`). Its text goes back to the draft. One Claude
   * already took stays; its echo moves it into the timeline.
   */
  async cancelQueued(id: string): Promise<void> {
    const e = this.state.entries[id];
    if (e?.kind !== "user" || !(this.state.queue ?? []).includes(id)) return;
    let gone = false;
    if (this.held.some((h) => h.entry === id)) {
      this.held = this.held.filter((h) => h.entry !== id);
      gone = true;
    } else if (this.queued.some((q) => q.uuid && q.uuid === e.uuid)) {
      // Written while the process was closing: not at the CLI yet.
      this.queued = this.queued.filter((q) => q.uuid !== e.uuid);
      gone = true;
    } else if (this.restored.some((q) => q.uuid === e.uuid)) {
      // Given back by a reload, and not sent again yet (63).
      this.restored = this.restored.filter((q) => q.uuid !== e.uuid);
      gone = true;
    } else if (this.running && e.uuid) {
      try {
        gone = (await this.proc!.request("cancel_async_message", { message_uuid: e.uuid })).cancelled === true;
      } catch (err) {
        this.log(`cancel: ${(err as Error).message}`);
      }
    }
    if (!gone) return;
    this.dispatch({ type: "_dequeued", id });
    this.emit("unsent", e.text);
  }

  /**
   * Send now (port item 72): Claude takes the waiting message at once. A
   * step running in the foreground goes to the background and the turn
   * takes the message in, as the CLI's send-now key does since 2.1.281;
   * with none, an interrupt with `send_now` — which on CLI 2.1.287 stops
   * such a step rather than move it (recorded), hence the step first. A
   * step that cannot move (an MCP call) is stopped; the button says so.
   */
  async sendNow(id: string): Promise<void> {
    const e = this.state.entries[id];
    if (e?.kind !== "user" || !e.uuid || !this.running || !(this.state.queue ?? []).includes(id) || this.held.some((h) => h.entry === id) || this.restored.some((q) => q.uuid === e.uuid)) return;
    // A Bash call or a subagent just started: its task comes within a second, then it can move.
    for (let waited = 0; !anyMovable(this.state) && soonMovable(this.state) && waited < 3000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    try {
      if (anyMovable(this.state)) await this.proc!.request("background_tasks", {});
      else await this.proc!.request("interrupt", { send_now: true, message_uuid: e.uuid });
    } catch (err) {
      this.dispatch({ type: "_note", text: `Not sent now: ${(err as Error).message}`, tone: "error" });
    }
  }

  /** While a process closes (41), a choice is the next one's: it starts with the chat's mode, model and effort. */
  async setMode(mode: string): Promise<void> {
    if (this.live) {
      try {
        await this.proc!.request("set_permission_mode", { mode });
      } catch (e) {
        this.dispatch({ type: "_note", text: `Mode not changed: ${(e as Error).message}`, tone: "error" });
        return;
      }
    }
    this.dispatch({ type: "_mode", mode });
  }

  async setModel(model: string): Promise<void> {
    if (this.live) {
      try {
        await this.proc!.request("set_model", { model });
      } catch (e) {
        this.dispatch({ type: "_note", text: `Model not changed: ${(e as Error).message}`, tone: "error" });
        return;
      }
    }
    this.model = model === "default" ? undefined : model;
    this.dispatch({ type: "_model", model });
    // Another model takes other levels, or none (Haiku), and may not offer Ultracode.
    await this.readSettings();
  }

  /**
   * The chat's effort (null: the model's own default) and Ultracode, as
   * Claude Code's model pill sets them (its changelog L2008, L416), for this
   * chat alone: the running process takes them as its flag settings
   * (`apply_flag_settings`, the whole layer — it replaces what was there),
   * and each process it starts later gets them with `--settings`. Nothing
   * is written to the owner's own settings.
   */
  async setEffort(effort: string | null, ultracode: boolean): Promise<void> {
    if (this.live) {
      try {
        await this.proc!.request("apply_flag_settings", { settings: { effortLevel: effort, ultracode } });
      } catch (e) {
        this.dispatch({ type: "_note", text: `Effort not changed: ${(e as Error).message}`, tone: "error" });
        return;
      }
    }
    this.dispatch({ type: "_effort", effort, ultracode });
    await this.readSettings();
  }

  /** What the running process runs at (`get_settings`'s `applied`): its effort, and whether Ultracode is on and offered. */
  async readSettings(): Promise<void> {
    if (!this.live) return;
    try {
      const r = await this.proc!.request("get_settings", {}, 10000);
      const a = r.applied as Partial<AppliedSettings> | undefined;
      if (!a || typeof a !== "object") return;
      const applied: AppliedSettings = {
        ...(typeof a.model === "string" ? { model: a.model } : {}),
        effort: typeof a.effort === "string" ? a.effort : null,
        ultracode: a.ultracode === true,
        ultracodeAvailable: a.ultracodeAvailable === true,
      };
      this.dispatch({ type: "_applied", applied });
    } catch (e) {
      this.log(`get_settings: ${(e as Error).message}`);
    }
  }

  private asked = 0;

  /**
   * A side question (decision 57), Claude Code's /btw: the CLI's
   * `side_question` control request answers from the conversation and the
   * turn in progress — a tool call still running too — and adds nothing to
   * it. The answer stays beside the chat; earlier ones go along as history,
   * as Claude Code sends them. A closed chat resumes for it (`control`); a
   * first turn still running is asked before its session is on record.
   */
  async ask(question: string): Promise<void> {
    const id = `q:${++this.asked}`;
    const history = (this.state.side ?? []).filter((q) => typeof q.response === "string").map((q) => ({ question: q.question, response: q.response as string }));
    this.dispatch({ type: "_side", id, question });
    if (!this.hasSession && !this.running) {
      this.dispatch({ type: "_side", id, error: "Nothing to ask about yet: send a message first." });
      return;
    }
    const fields = { question, ...(history.length ? { history } : {}) };
    this.touch();
    try {
      const r = this.hasSession ? await this.control("side_question", fields, SIDE_MS) : await this.proc!.request("side_question", fields, SIDE_MS);
      this.dispatch({ type: "_side", id, response: typeof r.response === "string" ? r.response : null });
    } catch (e) {
      this.dispatch({ type: "_side", id, error: (e as Error).message });
    }
    this.touch();
  }

  /** Clears the answered side questions (Claude Code's "Clear side questions"). */
  clearSide(): void {
    this.dispatch({ type: "_sideClear" });
  }

  /** Names the session (`rename_session`), so Claude Code's own panel and history show it too (decision 12). */
  async rename(title: string): Promise<void> {
    if (!this.running) return;
    try {
      await this.proc!.request("rename_session", { title });
      this.renamed = true;
      this.noteTitle(title);
    } catch (e) {
      this.log(`rename: ${(e as Error).message}`);
    }
  }

  /**
   * The owner's own name (decision 75), which wins over Haiku's (decision 12)
   * and over Claude's ai-title on every read: the running process takes it
   * with rename_session; a closed chat's transcript gets the custom-title
   * line Claude Code's own panel appends; a chat with no transcript yet
   * keeps it until its first turn ends.
   */
  async renameByHand(title: string): Promise<void> {
    this.handNamed = true;
    this.renamed = true;
    this.noteTitle(title);
    if (this.running && (this.closing || this.proc!.closing)) {
      // Closing: the name goes into its transcript once the process, which writes there too, has gone.
      this.once("closed", () => void this.renameByHand(title));
      return;
    }
    if (this.running && this.hasSession) {
      this.pendingTitle = null;
      await this.rename(title);
      return;
    }
    const file = this.hasSession ? findTranscript(this.sessionId, this.transcriptCwd || undefined, this.projectsRoot) : null;
    if (file) {
      appendTitle(file, this.sessionId, title);
      this.pendingTitle = null;
    } else this.pendingTitle = title;
  }

  /**
   * A control request of the owner's to this chat's own process, resumed
   * for it when it has closed (decision 41) — a rewind, an export. Only a
   * chat whose session exists: a new one has nothing to ask about.
   */
  private async control(subtype: string, fields: Record<string, unknown> = {}, timeoutMs?: number): Promise<Record<string, unknown>> {
    if (!this.hasSession) throw new Error("this chat has no conversation yet");
    if (this.proc && !this.proc.exited && (this.closing || this.proc.closing)) throw new Error("claude is closing; try again in a moment");
    const proc = this.ensureProcess();
    try {
      return await proc.request(subtype, fields, timeoutMs);
    } finally {
      // A process resumed for a request writes nothing on stdout until a message: it runs all the same.
      if (this.proc === proc && !proc.exited && this.state.process === "starting") this.dispatch({ type: "_process", state: "running" });
      this.touch();
    }
  }

  /**
   * The CLI's `rewind_files` (decision 73): the files Claude changed since the
   * owner's message `uuid` go back to how they were before it — or, as a
   * dry run, what that would change. Edits made by hand or by Bash are not
   * Claude's checkpoints and stay as they are.
   */
  async rewindFiles(uuid: string, dryRun: boolean): Promise<RewindResult> {
    const r = (await this.control("rewind_files", { user_message_id: uuid, ...(dryRun ? { dry_run: true } : {}) }, 30000)) as unknown as RewindResult;
    if (!dryRun && r.canRewind) this.log(`files rewound to before ${uuid.slice(0, 8)}`);
    return r;
  }

  /** The conversation as the plain text Claude Code's `/export` writes, and the file name it offers (decision 74). */
  async exportConversation(): Promise<{ text: string; filename: string }> {
    const r = await this.control("export_conversation", {}, 30000);
    if (typeof r.text !== "string") throw new Error("claude gave no text");
    return { text: r.text, filename: typeof r.default_filename === "string" ? r.default_filename : "conversation.txt" };
  }

  async refreshContext(): Promise<void> {
    if (!this.running) return;
    try {
      const r = (await this.proc!.request("get_context_usage", {}, 10000)) as unknown as ContextUsage;
      this.dispatch({
        type: "_context",
        usage: {
          totalTokens: r.totalTokens,
          maxTokens: r.maxTokens,
          percentage: r.percentage,
          categories: (r.categories ?? []).map((c) => ({ name: c.name, tokens: c.tokens, kind: c.kind })),
        },
      });
    } catch (e) {
      this.log(`context: ${(e as Error).message}`);
    }
  }

  /**
   * The CLI's MCP servers as its `/mcp` lists them (`mcp_status`): asked when
   * the owner opens the MCP pill, and after each action on a server.
   */
  async mcpStatus(): Promise<void> {
    if (!this.running) return;
    try {
      const r = await this.proc!.request("mcp_status", {}, 10000);
      if (Array.isArray(r.mcpServers)) this.dispatch({ type: "_mcp", servers: r.mcpServers });
    } catch (e) {
      this.log(`mcp_status: ${(e as Error).message}`);
    }
  }

  /**
   * Claude Code's MCP dialog's actions (its changelog L6014), for this
   * chat's process: Reconnect (`mcp_reconnect`) starts the server's process
   * again, so a rebuilt binary is the one that answers from then on [measured:
   * a new pid]; enable and disable are `mcp_toggle`. A refusal is a line in
   * the chat; the list is asked again either way.
   */
  async mcpAction(name: string, action: "reconnect" | "enable" | "disable"): Promise<void> {
    if (!this.running) return;
    try {
      if (action === "reconnect") await this.proc!.request("mcp_reconnect", { serverName: name }, 60000);
      else await this.proc!.request("mcp_toggle", { serverName: name, enabled: action === "enable" }, 60000);
      this.log(`mcp ${action} ${name}`);
    } catch (e) {
      const done = action === "reconnect" ? "reconnected" : `${action}d`;
      this.dispatch({ type: "_note", text: `MCP server ${name} not ${done}: ${(e as Error).message}`, tone: "error" });
    }
    await this.mcpStatus();
  }

  /**
   * Remote Control, Claude Code's `/remote-control` (its changelog L5709,
   * L2097): the CLI bridges the chat to claude.ai/code, so the owner can
   * answer a permission prompt from the phone. Toggled: on starts the
   * process if none runs — the bridge takes a chat before its first
   * message [measured] — and holds it open; off, or on a failure, dismiss.
   * A permission prompt still comes here too [measured]; one answered on
   * the phone is withdrawn here by the CLI's `control_cancel_request`. A
   * bridge started at startup (100) turns off the same way. Either way the
   * chat's later processes follow: off stays off, on starts it again; a
   * failure dismissed changes nothing.
   */
  async remoteControl(name?: string): Promise<void> {
    const was = this.state.remote;
    if (was) {
      if (was.status !== "failed") this.wishRemote(false);
      // That bridge's own lines, still coming, must not turn it on again; with no epoch known, none of this process's.
      this.dispatch({ type: "_remote", remote: null, off: was.epoch ?? Number.MAX_SAFE_INTEGER });
      if (!this.running) return;
      try {
        await this.proc!.request("remote_control", { enabled: false });
      } catch (e) {
        this.log(`remote_control off: ${(e as Error).message}`);
      }
      this.touch();
      return;
    }
    if (this.running && !this.live) {
      // Closing (41): the bridge goes on the process that starts once this one has gone.
      this.once("closed", () => void this.remoteControl(name));
      return;
    }
    this.wishRemote(true);
    await this.bridge(this.ensureProcess(), false, name);
  }

  /**
   * The settings menu's Remote Control switch (EMB-164): on a running
   * process, `/remote-control`'s toggle, a failure dismissed first; before
   * one, what its start does — no process is started for it.
   */
  setRemote(on: boolean): void {
    const r = this.state.remote;
    if (!this.running) return this.wishRemote(on);
    if (r?.status === "failed") this.dispatch({ type: "_remote", remote: null, off: r.epoch ?? Number.MAX_SAFE_INTEGER });
    if (on !== (!!r && r.status !== "failed")) void this.remoteControl();
  }

  private wishRemote(on: boolean): void {
    this.remoteWish = on;
    this.showRemoteStartup();
  }

  /** What the menu shows of the next process start's bridge: Claude Code's setting, and what this chat will do. */
  private showRemoteStartup(): void {
    const setting = this.remoteSetting ?? false;
    this.dispatch({ type: "_remoteStartup", setting, on: this.remoteWish ?? setting });
  }

  /**
   * What a short `claude` of this chat's login and folder answered
   * (startupProbe.ts, EMB-164): the models and their effort levels, the MCP
   * servers and Remote Control at startup, shown before the first message.
   * Once a process of the chat's own has answered, it is not taken.
   */
  seedStartup(info: StartupInfo): void {
    if (this.ownInit || this.disposed) return;
    if (info.models.length) this.dispatch({ type: "_models", models: info.models });
    if (info.mcp.length) this.dispatch({ type: "_mcp", servers: info.mcp });
    if (info.remoteByDefault !== !!this.state.remoteByDefault) this.dispatch({ type: "_remoteDefault", on: info.remoteByDefault });
    this.remoteSetting = info.remote;
    this.showRemoteStartup();
  }

  /** Asks `proc` for the bridge: by `/remote-control` here, or at startup when Claude Code's settings say so (`auto`, 100). */
  private async bridge(proc: ClaudeProcess, auto: boolean, name?: string): Promise<void> {
    this.dispatch({ type: "_remote", remote: { status: "connecting", ...(auto ? { auto: true } : {}) } });
    this.touch();
    try {
      const r = await proc.request("remote_control", { enabled: true, ...(name ? { name } : {}) }, 30000);
      const cur = this.state.remote;
      if (this.proc !== proc || !cur) return;
      const url = typeof r.session_url === "string" && /^https:\/\//.test(r.session_url) ? r.session_url : undefined;
      this.dispatch({ type: "_remote", remote: { ...cur, ...(url ? { url } : {}), ...(typeof r.bridge_epoch === "number" ? { epoch: r.bridge_epoch } : {}) } });
      this.log(`remote control on${auto ? " at startup" : ""}${url ? `: ${url}` : ""}`);
    } catch (e) {
      if (this.proc !== proc || !this.state.remote) return;
      this.dispatch({ type: "_remote", remote: { status: "failed", error: (e as Error).message } });
    }
  }

  /** The session's name as the transcript or a rename has it (decision 12). */
  noteTitle(title: string): void {
    if (title && title !== this.state.title) this.dispatch({ type: "_title", title });
  }

  compact(focus?: string): void {
    this.send(focus ? `/compact ${focus}` : "/compact");
  }

  // ------------------------------------------------------------- lifetime

  private touch(): void {
    this.lastActivity = Date.now();
    this.armIdle();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.running) return;
    const wait = Math.max(0, this.lastActivity + this.opts.idleMs - Date.now());
    this.idleTimer = setTimeout(() => this.idleCheck(), wait);
    this.idleTimer.unref?.();
  }

  /** Why the process stays up, or null when it may close. */
  holdReason(): string | null {
    if (!this.running) return null;
    if (this.state.pending.length) return "waits on the owner";
    if (this.state.background.length) return "a background task runs";
    // Closing would drop the phone's session: the owner may answer, or write, from there. A
    // bridge the owner turned on here (83), or one started at startup by Claude Code's
    // remoteControlAtStartup while the chat is open (100): held for every chat, a closed one
    // would keep its process for good.
    const remote = this.state.remote;
    if (remote && remote.status !== "failed" && (!remote.auto || this.opts.open?.())) return "Remote Control is on";
    if (this.state.busy || this.state.compacting) return "a turn is running";
    if ((this.state.side ?? []).some((q) => q.pending)) return "a side question is out";
    return this.opts.hold?.() ?? null;
  }

  private idleCheck(): void {
    if (!this.running) return;
    if (Date.now() - this.lastActivity < this.opts.idleMs) return this.armIdle();
    const hold = this.holdReason();
    if (hold) {
      // Checked again when the hold lifts: every result and task event touches.
      this.log(`idle but kept: ${hold}`);
      this.idleTimer = setTimeout(() => this.idleCheck(), Math.min(this.opts.idleMs, 30000));
      this.idleTimer.unref?.();
      return;
    }
    this.closeProcess();
  }

  /** Whether the chat has ended with its issue (decision 104): it starts no process and takes no message. */
  get hasEnded(): boolean {
    return this.ended;
  }

  /** Ends the chat for good (decision 104): its process closes, and nothing starts one again — a resume would run in a folder about to go. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.queued = [];
    this.restored = [];
    this.rerun = false;
    this.clearWait("the chat ended");
    this.closeProcess();
  }

  closeProcess(): void {
    if (!this.running) return;
    this.closing = true;
    this.proc!.close();
  }

  dispose(): void {
    this.disposed = true;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = undefined;
    for (const h of this.handoffs.values()) h.decide({ go: false, prompt: h.prompt });
    this.handoffs.clear();
    this.queued = [];
    this.restored = [];
    this.clearIdle();
    this.closing = true;
    this.proc?.kill();
    this.removeAllListeners();
  }
}
