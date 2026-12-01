// The chats this window has open: its own (each with a `claude` process
// while in use, decision 5) and read-only views of threads it does not run
// (decision 31). A chat belongs to the window that started it; one this
// window opens from a transcript becomes its own only when the owner sends a
// message to it here, which resumes it (a chat whose window has closed,
// desk decision 32).

import { EventEmitter } from "events";
import * as fs from "fs";
import { Chat, ChatOptions } from "./wire/chat";
import { chatEnv } from "./wire/process";
import type { HostHooks } from "./wire/host";
import type { HandoffPort } from "./handoff";
import type { LimitPrefs } from "./afterLimit";
import { chatStatus } from "./wire/reducer";
import { FileMark, findTranscript, isSessionId, markFile, readLines, readTranscript, remark, sameFile, transcriptEvents, transcriptMode } from "./wire/transcript";
import { PERMISSION_MODES } from "./wire/types";
import type { WireMessage } from "./wire/types";
import type { OwnChat } from "./desk/threads";
import type { AssignBody } from "./desk/client";
import { ContainerLogin, containerProjectsRoot, containerWorkdir } from "./containerLogin";

/**
 * What the desk still has to hear about a chat of this window's, kept while
 * the desk is down: its assign at start (decision 10), or — for a chat
 * resumed here, or one whose item is not known — only that this panel runs
 * it ("mark"), which never moves its work item.
 */
export type DeskDue = AssignBody | "mark";

export interface ChatRecord {
  chat: Chat;
  ours: boolean;
  /** Read-only: shown from its transcript. */
  viewer: boolean;
  /** A viewer that may become ours with the next message (nothing else runs it). */
  resumable: boolean;
  itemId: string | null;
  itemTitle: string | null;
  /** The owner picked Untracked for it (decision 10): the one case the desk is told `untracked`. */
  untracked: boolean;
  /** Not yet told to the desk, which was down. */
  deskDue: DeskDue | null;
  /** Text waiting to go into the draft of the page that shows it next. */
  draft?: string | null;
  /**
   * The owner's unsent draft as the page showing the chat last told it, for
   * a reload (63): VS Code keeps a sidebar's page state across one, but no
   * editor tab's — nothing restores the panel, a new one is opened.
   */
  typed?: string;
  /** Which kind of page told it: the draft comes back to that kind only, never to both the tab and the sidebar (review r6 L3). */
  typedFrom?: "tab" | "sidebar";
  /** That draft back after a reload, for the page of that kind that shows the chat (once), until the owner changes it: it fills an empty draft only. */
  typedBack?: string | null;
  /** A turn ended while it was off screen, and the owner has not looked since (Claude Code's unread mark). */
  unread?: boolean;
  createdMs: number;
  lastMs: number;
  /** A viewer's transcript: read up to `end`; `named` when it holds a custom title; `mark` says it is still that file. */
  transcript?: { file: string; mtimeMs: number; size: number; end: number; named: boolean; mark: FileMark | null };
}

export interface ChatSettings {
  claudePath: string;
  idleMs: number;
  log: (line: string) => void;
  /** What the panel does for the CLI (decisions 61, 65), for a chat in the folder `cwd`. */
  hooks?: (cwd: string, chat: HandoffPort) => HostHooks;
  /** An agent's handoff (103) in chat `sessionId`: starts the fresh session in its panel; false when it could not. */
  handoff?: (sessionId: string, prompt: string) => Promise<boolean>;
  /** Why a chat's process stays up from outside it — a Promptu run of its own while its page shows (96, review F11) — or null. */
  hold?: (sessionId: string) => string | null;
  /** Whether a chat is open, a tab or the sidebar's chat: a bridge started at startup holds its process only then (100). */
  open?: (sessionId: string) => boolean;
  /**
   * The environment a chat keeps for life: its login — the one on record for
   * `sessionId`, else for `from`, the chat it carries on from, else this
   * window's as it is now (106) — and this window's desk. With `keep` a
   * login not on record is put on record. `to`: a hand-off's login, which
   * wins over `from`'s (126).
   */
  env?: (sessionId: string, from: string | null, keep: boolean, to?: string) => NodeJS.ProcessEnv;
  /**
   * The container a chat runs in when its login is of kind container (122), resolved as `env` resolves the login. Throws when the
   * login's record cannot be read: a container login never falls back to the host.
   */
  container?: (sessionId: string, from: string | null, to?: string) => ContainerLogin | null;
  /** What a chat's process waits on before it spawns, given the chat's environment: its login's warm-up while the token is due (105). */
  gate?: (env: NodeJS.ProcessEnv) => Promise<void> | null;
  /** After a turn ended on the CLI's refresh lock: warms the chat's login up until it is fresh (105). */
  recover?: (env: NodeJS.ProcessEnv) => Promise<boolean>;
  /** A turn ended on the CLI's sign-in failure, given the chat's environment: the window marks its login (125). */
  signedOut?: (env: NodeJS.ProcessEnv) => void;
  /** Gives a chat of this window, given its environment, what its login and folder say before its first message (EMB-164). */
  seed?: (chat: Chat, env: NodeJS.ProcessEnv) => void;
  /** A new chat's Limits menu as the machine's settings start it, and whether the handoff tool is declared (103, 109). */
  limits?: () => { prefs: LimitPrefs; handoffTool: boolean };
}

/** A chat's environment, kept for life, and its login's warm-up (105), which goes by that environment. */
function loginOpts(s: ChatSettings, sessionId: string, from: string | null, keep: boolean, to?: string): Pick<ChatOptions, "env" | "gate" | "recover" | "signedOut" | "container"> {
  const env = s.env?.(sessionId, from, keep, to);
  const own = env ?? chatEnv();
  const container = s.container?.(sessionId, from, to) ?? undefined;
  // A container login has no host token to warm up (122), nor one to sign in to from here (125).
  return {
    env,
    container,
    gate: !container && s.gate ? () => s.gate!(own) : undefined,
    recover: !container && s.recover ? () => s.recover!(own) : undefined,
    signedOut: !container && s.signedOut ? () => s.signedOut!(own) : undefined,
  };
}

/**
 * Events: `changed` (a chat's list-visible state moved), `event` (sid, wire
 * event — for webviews showing it), `snapshot` (sid — a webview must reload
 * the whole state), `turn` (sid, result, turns so far) and `suggestion`
 * (sid, the CLI's guess at the next prompt) for the assistant, `draft` (sid:
 * text waits for its draft, `rec.draft`), `closed` (sid: its process ended
 * — an idle close, a crash, a spawn that failed) and `released` (sid: a
 * read-only view dropped), for what the window holds per chat (Promptu's
 * runs, 96); `moveDue` (sid, login: the turn a hand-off to that login
 * waited for ended, 126).
 */
export class ChatManager extends EventEmitter {
  readonly records = new Map<string, ChatRecord>();
  current: string | null = null;
  /**
   * Notes a read-only thread keeps for this window's life — a refused
   * message, to copy — though its view is dropped when another thread
   * opens and rebuilt from the transcript when it opens again.
   */
  private kept = new Map<string, WireMessage[]>();
  /** Whether a chat has ended with its issue (104): it is never adopted, so never resumed. Set by the window's endings. */
  isEnded: (rec: ChatRecord) => boolean = () => false;

  constructor(private settings: () => ChatSettings) {
    super();
  }

  private wire(sid: string, rec: ChatRecord): void {
    rec.chat.on("event", (e: WireMessage) => {
      rec.lastMs = Date.now();
      if (e.type === "_snapshot") this.emit("snapshot", sid);
      else this.emit("event", sid, e);
    });
    rec.chat.on("status", () => this.emit("changed"));
    rec.chat.on("closed", () => {
      this.emit("closed", sid);
      this.emit("changed");
    });
    rec.chat.on("turn", (o: WireMessage, n: number) => this.emit("turn", sid, o, n));
    rec.chat.on("suggestion", (text: string) => this.emit("suggestion", sid, text));
    rec.chat.on("unsent", (text: string) => this.setDraft(sid, text));
    rec.chat.on("moveDue", (to: string) => this.emit("moveDue", sid, to));
  }

  /**
   * Text for the owner's draft of a chat — a held message that was not sent,
   * a start the desk refused — handed to the page showing it (`draft`), or to
   * the next one that does.
   */
  setDraft(sid: string, text: string): void {
    const rec = this.records.get(sid);
    if (!rec || !text.trim()) return;
    rec.draft = rec.draft ? `${rec.draft}\n\n${text}` : text;
    this.emit("draft", sid);
  }

  /** Marks a chat unread or read; `changed` when that moved, for the list and the tab's icon. */
  setUnread(sessionId: string, unread: boolean): void {
    const rec = this.records.get(sessionId);
    if (!rec || !!rec.unread === unread) return;
    rec.unread = unread;
    this.emit("changed");
  }

  /**
   * A new chat of this window's, already assigned on the desk (decision 10);
   * its process starts with the first message. A fork's (decision 73) copies
   * another session's conversation up to a point, in its parent's mode.
   * `mode`: the chat's, when it is not a new chat's auto (22); `settle`: see
   * ChatOptions; `loginFrom`: the chat whose login it carries on, when that
   * is not a fork's parent (a handoff's old chat, 103, 106); `login`: the
   * login a hand-off moves it to, put on record in place of either (126).
   */
  create(
    sessionId: string,
    cwd: string,
    itemId: string | null,
    itemTitle: string | null,
    opts: { untracked?: boolean; deskDue?: DeskDue | null; fork?: { from: string; at: string }; mode?: string; settle?: boolean; loginFrom?: string; login?: string } = {},
  ): ChatRecord {
    const s = this.settings();
    // Its login goes on record now (106): a hand-off's target (126), a fork's parent's, a handoff's old chat's, else the window's.
    const login = loginOpts(s, sessionId, opts.loginFrom ?? opts.fork?.from ?? null, true, opts.login);
    const chat = new Chat({ sessionId, cwd, claudePath: s.claudePath, existing: false, idleMs: s.idleMs, log: s.log, hooks: s.hooks, fork: opts.fork, mode: opts.mode, settle: opts.settle, switchTo: s.handoff && ((prompt) => s.handoff!(sessionId, prompt)), hold: s.hold && (() => s.hold!(sessionId)), open: s.open && (() => s.open!(sessionId)), limits: s.limits?.(), ...login });
    const rec: ChatRecord = {
      chat,
      ours: true,
      viewer: false,
      resumable: false,
      itemId,
      itemTitle,
      untracked: !!opts.untracked,
      deskDue: opts.deskDue ?? null,
      createdMs: Date.now(),
      lastMs: Date.now(),
    };
    this.records.set(sessionId, rec);
    this.wire(sessionId, rec);
    if (!login.container) s.seed?.(chat, login.env ?? chatEnv());
    this.emit("changed");
    return rec;
  }

  /**
   * The transcript of a chat of this window's, from where its login keeps them: the exchange folder for a container login (122).
   * Without a login on record for it, the host's own.
   */
  findTranscript(sessionId: string, cwd: string | null | undefined): string | null {
    let c: ContainerLogin | null = null;
    try {
      c = this.settings().container?.(sessionId, null) ?? null;
    } catch {
      return null;
    }
    return c ? findTranscript(sessionId, containerWorkdir(c), containerProjectsRoot(c)) : findTranscript(sessionId, cwd || undefined);
  }

  /**
   * Opens a thread this window does not run, from its transcript. `resumable`
   * when nothing runs it and it worked in this window's folder; `mode`: the
   * one a process started for it takes (a reload's, 63) — else the mode the
   * transcript last ran in, one of the panel's own, else Ask: a resume or a
   * fork of yesterday's chat in Plan never runs in a new chat's auto (22;
   * review r5 N3).
   */
  openViewer(sessionId: string, cwd: string | null, itemId: string | null, itemTitle: string | null, resumable: boolean, mode?: string): ChatRecord | null {
    if (!isSessionId(sessionId)) return null;
    const existing = this.records.get(sessionId);
    if (existing) {
      if (existing.viewer) {
        existing.resumable = resumable;
        this.reloadViewer(sessionId);
      }
      return existing;
    }
    const file = this.findTranscript(sessionId, cwd);
    const s = this.settings();
    const ran = file ? transcriptMode(file) : null;
    const m = mode ?? (ran && (PERMISSION_MODES as string[]).includes(ran) ? ran : "default");
    // Read only, it puts nothing on record: a chat run elsewhere keeps the login it runs on (106).
    const chat = new Chat({ sessionId, cwd: cwd ?? "", claudePath: s.claudePath, existing: true, idleMs: s.idleMs, log: s.log, hooks: s.hooks, mode: m, switchTo: s.handoff && ((prompt) => s.handoff!(sessionId, prompt)), hold: s.hold && (() => s.hold!(sessionId)), open: s.open && (() => s.open!(sessionId)), limits: s.limits?.(), ...loginOpts(s, sessionId, null, false) });
    const rec: ChatRecord = { chat, ours: false, viewer: true, resumable, itemId, itemTitle, untracked: false, deskDue: null, createdMs: Date.now(), lastMs: Date.now() };
    this.records.set(sessionId, rec);
    this.wire(sessionId, rec);
    if (file) this.loadTranscript(rec, file);
    else chat.preload([{ type: "_note", text: "No transcript for this session on this machine (Claude Code keeps them 30 days).", tone: "info" }, ...(this.kept.get(sessionId) ?? [])]);
    return rec;
  }

  /** A note for a thread shown read-only here, kept with it while this window lives (`kept`). */
  keepNote(sessionId: string, note: WireMessage): void {
    this.kept.set(sessionId, [...(this.kept.get(sessionId) ?? []), note].slice(-5));
    this.records.get(sessionId)?.chat.preload([note]);
  }

  private loadTranscript(rec: ChatRecord, file: string): void {
    const { events, meta, end, mtimeMs } = readTranscript(file);
    rec.transcript = { file, mtimeMs, size: meta.size, end, named: meta.named, mark: markFile(file, end) };
    if (meta.cwd && !rec.chat.opts.cwd) (rec.chat.opts as { cwd: string }).cwd = meta.cwd;
    rec.chat.state = { ...rec.chat.state, timeline: [], entries: {}, seen: {}, finalized: {}, unconfirmed: [], cwd: meta.cwd ?? rec.chat.state.cwd };
    rec.chat.preload([...events, ...(this.kept.get(rec.chat.sessionId) ?? [])]);
  }

  /**
   * A live foreign thread: what its transcript gained since it was read,
   * folded and passed on as events — not the whole file again (a busy
   * session's runs to tens of MB, and this runs every few seconds).
   */
  reloadViewer(sessionId: string): void {
    const rec = this.records.get(sessionId);
    if (!rec || !rec.viewer) return;
    const file = rec.transcript?.file ?? this.findTranscript(sessionId, rec.chat.opts.cwd);
    if (!file) return;
    try {
      const st = fs.statSync(file);
      const t = rec.transcript;
      if (t && st.mtimeMs === t.mtimeMs && st.size === t.size) return;
      // Read on from the offset only while it is the same file: rewritten
      // (to any size) or replaced, it is read again from the start.
      if (t && t.file === file && st.size >= t.end && sameFile(file, t.mark)) {
        const r = readLines(file, t.end);
        const { events, meta } = transcriptEvents(r.text, t.named);
        rec.transcript = { file, mtimeMs: r.mtimeMs, size: r.size, end: r.end, named: meta.named, mark: remark(file, t.mark, r.end) };
        if (events.length) rec.chat.follow(events);
        return;
      }
      this.loadTranscript(rec, file);
    } catch {
      /* gone */
    }
  }

  /**
   * The owner wrote to a resumable thread: it becomes this window's, resumed
   * with --resume, on the login on record for it — else on the window's,
   * which goes on record (106).
   */
  adopt(sessionId: string): ChatRecord | null {
    const rec = this.records.get(sessionId);
    if (!rec) return null;
    if (rec.ours) return rec;
    if (!rec.resumable || rec.chat.hasEnded || this.isEnded(rec)) return null;
    const s = this.settings();
    Object.assign(rec.chat.opts, loginOpts(s, sessionId, null, true));
    rec.ours = true;
    rec.viewer = false;
    if (!rec.chat.opts.container) s.seed?.(rec.chat, rec.chat.opts.env ?? chatEnv());
    this.emit("changed");
    return rec;
  }

  get(sessionId: string): ChatRecord | undefined {
    return this.records.get(sessionId);
  }

  /** Drops a read-only view no webview shows any more. */
  release(sessionId: string): void {
    const rec = this.records.get(sessionId);
    if (rec && rec.viewer && this.current !== sessionId) {
      rec.chat.dispose();
      this.records.delete(sessionId);
      this.emit("released", sessionId);
    }
  }

  /** This window's chats, for the thread list. */
  own(): OwnChat[] {
    const out: OwnChat[] = [];
    for (const [sid, r] of this.records) {
      if (!r.ours) continue;
      const st = r.chat.state;
      const p = st.pending[0];
      out.push({
        sessionId: sid,
        title: st.title,
        status: chatStatus(st),
        itemId: r.itemId,
        itemTitle: r.itemTitle,
        lastMs: r.lastMs,
        cwd: r.chat.opts.cwd,
        waitingFor: p ? (p.form === "question" ? "your answer" : p.form === "plan" ? "plan approval" : p.form === "handoff" ? "your word on a handoff" : `permission: ${p.toolName}`) : null,
        unread: !!r.unread,
      });
    }
    return out;
  }

  dispose(): void {
    for (const [sid, r] of this.records) {
      r.chat.dispose();
      this.emit("released", sid);
    }
    this.records.clear();
    this.kept.clear();
  }
}
