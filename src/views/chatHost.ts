// One webview showing one chat — the secondary sidebar's (decision 17) or an
// editor tab's. The host keeps the state; the webview gets one snapshot and
// then every event, folding them with the same reducer.

import * as vscode from "vscode";
import type { ChatManager } from "../chats";
import type { DeskService } from "../deskService";
import type { ContentDocs } from "../content";
import type { DiffContent, Proposals } from "../diff";
import type { PlanDocs } from "../plans";
import { isDestination, isRelay, ownersAlways } from "../wire/cards";
import { elicitedUrl } from "../wire/dialogs";
import { PrintedRecords, askPreview, recordIds, tabUrl, treeOf } from "../atlasLinks";
import { diffSides } from "../diff";
import { atlasInfo, citationTarget } from "../atlas";
import { githubRepo } from "../githubRepo";
import { DeskError } from "../desk/client";
import type { PrRef } from "../desk/client";
import { linkReferences } from "../assistant/references";
import { deskSource, prLine } from "../assistant/refsDesk";
import { AtlasRefs, atlasSource, dtSource, kconfigSource } from "../assistant/refsAtlas";
import { GitRefs, gitSource } from "../assistant/refsGit";
import { ApiRunner } from "../assistant/apiRun";
import { documentSource, projectSource } from "../assistant/refsLinear";
import { INSTRUMENTS_VERB, instrumentSource, parseInstruments } from "../assistant/refsInstruments";
import { STUDIES_VERB, parseStudies, studySource } from "../assistant/refsStudies";
import { openAt, openFileLink } from "../openFile";
import { mentionItems, mentionOf } from "../mentions";
import type { WireMessage } from "../wire/types";
import type { ChatRecord } from "../chats";
import type { HaikuAssistant } from "../assistant/assistant";
import { lastReply } from "../assistant/assistant";
import type { Chip } from "../assistant/edits";
import { splitCompact } from "../assistant/edits";
import type { PromptHistory } from "../assistant/history";
import type { AssistInput } from "../assistant/prompts";
import type { LibraryEntry } from "../library/entries";
import { invocation } from "../library/entries";
import { historyMessage } from "./history";
import type { Attachment, ContextItem } from "../wire/message";
import { IMAGE_TYPES } from "../wire/message";
import type { EditorContext, EditorItem } from "../editorContext";
import { editorItem, editorLabel } from "../editorContext";
import { terminalOutput } from "../terminals";
import type { ChatToHost, Header, HostToChat, TerminalRef } from "../../webview/shared/protocol";
import type { PromptuService } from "../promptu/service";
import type { BeginOpts, DeskItem, PromptuRuns, PromptuView } from "../promptu/runs";
import { cleanInput } from "../promptu/runs";
import type { UsageStore } from "../usageStore";
import * as fs from "fs";
import { expandHome } from "../desk/client";
import type { Endings } from "../ending";
import type { LoginView, SignIns } from "../signIn";
import type { MemoryPassConfig } from "../memoryPass";
import { memoryPassState } from "../memoryPass";

export interface HostCtx {
  chats: ChatManager;
  desk: DeskService;
  diff: DiffContent;
  /** A pending Edit's or Write's diff, change by change (decision 64). */
  proposals: Proposals;
  /** A tool's whole input or output in an editor tab (decision 62). */
  content: ContentDocs;
  /** A pending plan as a tab to comment on, line by line (decision 77). */
  plans: PlanDocs;
  /** The extension's global state: where the owner last chose to save an "always allow" (78), and an export (74). */
  remembered: vscode.Memento;
  log: (s: string) => void;
  /** `embarchChat.atlasPath` (114). */
  atlasPath: () => string;
  claudePath: () => string;
  deskUrl: (itemId: string | null) => string;
  uiUrl: () => string;
  /** embarch-ui up, started if it is stopped; else why it is not. */
  startUi: () => Promise<string | null>;
  warning: () => string | null;
  openInEditor: (sid: string) => void;
  /** Jump (31): where the thread runs, or here to resume when nothing runs it. */
  jump: (sid: string) => void;
  newChat: (itemId?: string) => void;
  /** The Haiku assistant (decisions/assistant.md in embarch-doc/embarch-chat), on or off by setting. */
  assistant: HaikuAssistant;
  assistantOn: () => boolean;
  /** The owner's past prompts, for the instant wave (26). */
  history: PromptHistory;
  /** The 📚's entries (38). */
  library: () => LibraryEntry[];
  /** Makes a resumable thread this window's (32) for the owner's message; false when it may not be resumed here (the message then stays in the refusal's note). */
  resume: (sid: string, text: string) => Promise<boolean>;
  /** A new chat on the same work item, forked from this one before the owner's message `uuid` (decision 73). */
  fork: (sid: string, uuid: string) => Promise<void>;
  /** The owner names a chat (decision 75). */
  rename: (sid: string) => Promise<void>;
  /** "Continue the interrupted step" after a reload (decision 63): only on the owner's click. */
  continueStep: (sid: string) => void;
  /** The editor's open file or selection, which goes with a message by default (60). */
  editor: EditorContext;
  /** Promptu: the binary, the card's switches, the pattern set (95). */
  promptu: PromptuService;
  /** Promptu's runs, one per chat (96). */
  runs: PromptuRuns;
  /** The EmbArch parts a chat has, for the pass's `--have` (96): `desk`, `embarch-api`. */
  promptuHave: (rec: ChatRecord) => string[];
  /** The Claude plan's usage, the newest any chat of the window heard (99). */
  usage: UsageStore;
  /** The memory pass's three settings (98); null unless all are set. */
  memoryPass: () => MemoryPassConfig | null;
  /** A new chat in this folder whose first message is the pass's command (98). */
  startMemoryPass: (cwd: string, command: string) => void;
  /** The card's weekly line with a sheet waiting (95): a new chat in the folder with the review skill typed, unsent. */
  openWeekSheet: (cwd: string) => void;
  /** What each issue's chat shows when its issue is Done or Canceled (104). */
  endings: Endings;
  /** An ended chat's Close window (104): closes this VS Code window. */
  closeWindow: () => void;
  /** An unfinished issue's Finish (104): asks the desk to check again; it reports its own failure. */
  finish: (itemId: string) => void;
  /** The window's logins whose sign-in has expired (125); `changed` also fires when a login's account changes. */
  signIns: SignIns;
  /** What a chat shows of its login (125); null for a container login. */
  loginView: (rec: ChatRecord) => LoginView | null;
  /** Sign in again (125): a terminal runs `claude auth login` on the chat's login. */
  signIn: (rec: ChatRecord) => void;
}

/** The branches and worktrees the linker offers (decision 113), read before a cards call. */
const gitRefs = new GitRefs();
/** The atlas's names the linker offers (decisions 114, 115), read before a cards call when a store or HEAD changed. */
const atlasRefs = new AtlasRefs();
/** What the owner was told is missing for want of a newer embarch-atlas: once a window. */
const atlasTold = new Set<string>();
/** What the atlas's replies printed, read from their records. */
const printed = new PrintedRecords();
/** `embarch-api --json <verb>`, run for the cards call and kept 5 minutes (decision 116). */
const apiRefs = new ApiRunner();

/** Where an "always allow" was last saved, in the extension's global state (78). */
const DESTINATION_KEY = "embarchChat.permissionDestination";

/** The chat's card in two lines (decision 18), from the desk's view. */
export function headerFor(ctx: HostCtx, rec: ChatRecord): Header {
  const itemId = rec.itemId ?? ctx.desk.thread(rec.chat.sessionId)?.group.item?.id ?? null;
  const card = ctx.desk.card(itemId);
  const today = ctx.desk.view?.today;
  const tile = card?.tiles?.find((x) => x.date === today);
  return {
    itemId,
    issueKey: card?.issue?.key,
    issueUrl: card?.issue?.url,
    title: card ? (card.issue?.title ?? card.title) : (rec.itemTitle ?? (itemId ? itemId : "Untracked")),
    stateName: card?.issue?.state_name,
    prs: card?.prs ?? [],
    todaySeconds: tile?.seconds ?? 0,
    deskUrl: ctx.deskUrl(itemId),
    untracked: !itemId,
  };
}

/**
 * What the assistant sees (decision 27): the draft, Claude's last reply, the
 * item's card — its PRs by title, the desk's index filling one the card
 * lacks — the library's names, the context usage. `references`: also the
 * references the draft matches, from every source (the desk's issues and PRs
 * first), for the cards call (decisions 88, 112).
 */
export function assistInput(ctx: HostCtx, rec: ChatRecord, draft: string, opts: { references?: boolean } = {}): AssistInput {
  const h = headerFor(ctx, rec);
  const st = rec.chat.state;
  const index = ctx.desk.refs;
  const titled = (p: PrRef) => (p.title?.trim() ? p : { ...p, title: index?.prs.find((x) => x.number === p.number && x.repo.toLowerCase() === p.repo.toLowerCase())?.title });
  return {
    draft,
    lastReply: lastReply(st),
    item: h.untracked ? null : { key: h.issueKey, title: h.title, state: h.stateName, prs: h.prs.map((p) => prLine(titled(p))) },
    library: ctx.library().map((e) => invocation(e, st.slashCommands) ?? e.name),
    context: st.context ? { percentage: st.context.percentage, totalTokens: st.context.totalTokens, maxTokens: st.context.maxTokens } : null,
    ...(opts.references
      ? (() => {
          const cwd = rec.chat.opts.cwd || st.cwd || "";
          const repo = githubRepo(cwd);
          return { references: linkReferences([deskSource(index, { ownKey: h.issueKey, ownPrs: h.prs, repo }), gitSource(gitRefs.get(cwd), index, { repo }), atlasSource(atlasRefs.get(cwd), draft), kconfigSource(atlasRefs.get(cwd)), dtSource(atlasRefs.get(cwd)), instrumentSource(parseInstruments(apiRefs.get(cwd, INSTRUMENTS_VERB)), draft), studySource(parseStudies(apiRefs.get(cwd, STUDIES_VERB))), projectSource(index), documentSource(index)], draft) };
        })()
      : {}),
  };
}

/**
 * Runs Promptu's pass for a chat (decision 96): the rough prompt, with the
 * chat's work item as the `desk` source when it has one — the brief the
 * host reads from the desk, so the token never reaches a page (20). A brief
 * that cannot be read leaves the source out; the pass goes on. The chat's
 * context usage (the header meter's percentage) goes as `--context-usage`,
 * for the pass's plan for work that will outgrow one window
 * (`embarch-promptu` decision 41); a chat that has not measured it passes none.
 */
export async function beginPromptu(ctx: HostCtx, rec: ChatRecord, o: Pick<BeginOpts, "rough" | "origin" | "pattern" | "start" | "fallback" | "sendFallback">): Promise<void> {
  const h = headerFor(ctx, rec);
  const desk = async (): Promise<DeskItem | null> => {
    if (!h.itemId || h.untracked) return null;
    try {
      const b = await ctx.desk.client.brief(h.itemId);
      return { id: h.itemId, key: h.issueKey, title: h.title, url: h.issueUrl, text: b.text };
    } catch (e) {
      ctx.log(`[${rec.chat.sessionId.slice(0, 8)}] promptu: the work item's brief could not be read (${(e as Error).message}); the pass goes on without it`);
      return null;
    }
  };
  await ctx.runs.begin(rec.chat.sessionId, {
    ...o,
    cwd: rec.chat.opts.cwd || rec.chat.state.cwd || "",
    have: ctx.promptuHave(rec),
    quick: ctx.promptu.quick(),
    contextUsage: rec.chat.state.context?.percentage ?? null,
    desk,
  });
}

/** A pasted image as the page sent it: one of the API's types, base64. */
const isImage = (i: Attachment) => !!i && IMAGE_TYPES.includes(i.mediaType) && typeof i.data === "string" && /^[A-Za-z0-9+/=]+$/.test(i.data);

/** A terminal as the page sent it back: one the @ list named (58). */
const isTerminalRef = (r: TerminalRef) =>
  !!r && typeof r === "object" && typeof r.name === "string" && Number.isInteger(r.index) && r.index >= 0 && (r.pid === undefined || Number.isInteger(r.pid));

/** The editor's file or selection as the page sent it back: one the host gave it (60). */
function editorBack(e: EditorItem | undefined): ContextItem[] {
  if (!e || typeof e.path !== "string" || !e.path) return [];
  if (e.kind === "file") return [{ kind: "file", path: e.path }];
  if (e.kind === "selection" && Number.isInteger(e.startLine) && Number.isInteger(e.endLine) && typeof e.text === "string") {
    return [{ kind: "selection", path: e.path, startLine: e.startLine, endLine: e.endLine, text: e.text }];
  }
  return [];
}

export class ChatHost implements vscode.Disposable {
  private subs: vscode.Disposable[] = [];
  private ready = false;
  private onEvent = (sid: string, e: WireMessage) => {
    if (sid !== this.sid || !this.ready) return;
    this.post({ t: "event", e });
    if (e.type === "user") this.pushAtlasLinks();
  };
  /** The atlas replies whose links the page has. */
  private linked = "";
  private atlasLinks(rec: ChatRecord) {
    this.linked = recordIds(rec.chat.state).join(" ");
    return printed.links(rec.chat.opts.cwd || rec.chat.state.cwd || "", rec.chat.state);
  }
  /** Another atlas reply came: its record's addresses and pages are links from now on. */
  private pushAtlasLinks(): void {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (rec && recordIds(rec.chat.state).join(" ") !== this.linked) this.post({ t: "atlasLinks", sid: rec.chat.sessionId, links: this.atlasLinks(rec) });
  }
  private onSnapshot = (sid: string) => {
    if (sid === this.sid) this.snapshot();
  };
  private onDesk = () => {
    if (this.ready && this.sid) this.post({ t: "header", header: this.header() });
  };
  /** What an issue's chat shows changed: the page showing a chat of that issue gets it (104). */
  private onEnding = (itemId: string) => {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (this.ready && rec && headerFor(this.ctx, rec).itemId === itemId) this.post({ t: "ending", sid: rec.chat.sessionId, ending: this.ending(rec) });
  };
  private ending(rec: ChatRecord) {
    return this.ctx.endings.get(headerFor(this.ctx, rec).itemId);
  }
  /** A login's sign-in or account moved: the page gets its chat's login as it is now (125). */
  private onLogin = () => {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (this.ready && rec) this.post({ t: "login", sid: rec.chat.sessionId, login: this.ctx.loginView(rec) });
  };
  private onDraft = (sid: string) => {
    if (sid === this.sid && this.ready) this.pushDraft();
  };
  private onChips = (sid: string, chips: Chip[]) => {
    if (sid === this.sid && this.ready) this.post({ t: "chips", sid, chips });
  };
  private promptsSent = -1;
  private onPrompts = () => {
    if (this.ready) this.pushPrompts();
  };
  private onEditor = () => {
    if (this.ready) this.pushEditor();
  };
  /** The desk's reference index changed: every page gets it whole (decision 88). */
  private onRefs = () => {
    if (this.ready) this.pushRefs();
  };
  /** Promptu's card changed: found or not, its switches, its patterns (95). */
  private onPromptuState = () => {
    if (this.ready) this.pushPromptuState();
  };
  private onPromptuView = (sid: string, view: PromptuView | null) => {
    if (sid === this.sid && this.ready) this.post({ t: "promptu", sid, view });
  };
  /** A run ended: its result goes to the page showing the chat, once (96). */
  private onPromptuResult = (sid: string) => {
    if (sid === this.sid && this.ready) this.pushPromptuResult();
  };
  /** A newer usage reading: every page's Usage icon (99). */
  private onUsage = () => {
    if (this.ready) this.post({ t: "usage", usage: this.ctx.usage.current });
  };
  /** The files the Memory menu was last given: the only ones a click opens (98). */
  private memoryFiles = new Set<string>();

  /** Messages go in the order sent, though one waits — to resume its chat, for a terminal's output. */
  private sending: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor(
    private webview: vscode.Webview,
    private ctx: HostCtx,
    public sid: string | null,
    private inEditor: boolean,
    /** Brings this page's view or tab forward, with focus. */
    private reveal: () => void = () => {},
    /** Where what the page opens goes: a tab's own group, else the active one (decision 92). */
    private column: () => vscode.ViewColumn = () => vscode.ViewColumn.Active,
  ) {
    ctx.chats.on("event", this.onEvent);
    ctx.chats.on("snapshot", this.onSnapshot);
    ctx.chats.on("changed", this.onSnapshotIfView);
    ctx.chats.on("draft", this.onDraft);
    ctx.endings.on("changed", this.onEnding);
    ctx.signIns.on("changed", this.onLogin);
    ctx.desk.on("changed", this.onDesk);
    ctx.desk.on("refs", this.onRefs);
    ctx.assistant.on("chips", this.onChips);
    ctx.history.on("changed", this.onPrompts);
    ctx.editor.on("changed", this.onEditor);
    ctx.promptu.on("state", this.onPromptuState);
    ctx.runs.on("view", this.onPromptuView);
    ctx.runs.on("result", this.onPromptuResult);
    ctx.usage.on("changed", this.onUsage);
    this.subs.push(webview.onDidReceiveMessage((m: ChatToHost) => void this.onMessage(m)));
    // The times above messages come and go with their setting (68).
    this.subs.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("embarchChat.showMessageTimestamps")) this.snapshot();
      }),
    );
  }

  /** A viewer that became the owner's changes how it renders. */
  private onSnapshotIfView = () => {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (rec && this.lastOurs !== rec.ours) this.snapshot();
  };
  private lastOurs: boolean | null = null;

  private post(m: HostToChat): void {
    void this.webview.postMessage(m);
  }

  show(sid: string | null): void {
    this.sid = sid;
    this.snapshot();
  }

  snapshot(): void {
    if (!this.ready) return;
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (!rec) {
      this.post({ t: "empty", warning: this.ctx.warning() });
      return;
    }
    this.lastOurs = rec.ours;
    const t = this.ctx.desk.thread(rec.chat.sessionId)?.thread;
    const where = rec.ours ? undefined : t?.live ? (t.client === "embarch-chat" ? "another window's chat" : t.client ? t.client : "a terminal or Claude Code's panel") : undefined;
    this.post({
      t: "snapshot",
      state: rec.chat.state,
      view: {
        ours: rec.ours,
        readOnly: !rec.ours && !rec.resumable,
        resumable: !rec.ours && rec.resumable,
        where,
        inEditor: this.inEditor,
        uiUrl: this.ctx.uiUrl(),
        atlas: (() => {
          const a = atlasInfo(rec.chat.opts.cwd || rec.chat.state.cwd || "");
          return a ? (a.facts ? { docs: [], boards: [] } : { docs: a.docs, boards: a.boards }) : null;
        })(),
        atlasLinks: this.atlasLinks(rec),
        githubRepo: githubRepo(rec.chat.opts.cwd || rec.chat.state.cwd || ""),
        timestamps: vscode.workspace.getConfiguration("embarchChat").get<boolean>("showMessageTimestamps", false),
        permDestination: this.ctx.remembered.get<string>(DESTINATION_KEY),
        ending: this.ending(rec),
        login: this.ctx.loginView(rec),
      },
      header: this.header(),
      warning: this.ctx.warning(),
    });
    this.post({ t: "chips", sid: rec.chat.sessionId, chips: this.ctx.assistant.chipsFor(rec.chat.sessionId) });
    this.post({ t: "library", entries: this.ctx.library(), assistant: this.ctx.assistantOn() });
    this.pushPrompts();
    this.pushDraft();
    this.pushEditor();
    this.pushPromptuState();
    this.post({ t: "promptu", sid: rec.chat.sessionId, view: this.ctx.runs.view(rec.chat.sessionId) });
    this.pushPromptuResult();
    // A turn that ended while the chat was off screen gets its chips now (34).
    if (rec.ours) void this.ctx.assistant.shown(rec.chat.sessionId, () => assistInput(this.ctx, rec, ""));
  }

  /** The editor's file or selection, with its words from the chat's folder (60). */
  private pushEditor(): void {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    const item = this.ctx.editor.current;
    if (!rec) return;
    this.post({ t: "editor", editor: item ? { ...item, label: editorLabel(item, rec.chat.opts.cwd || rec.chat.state.cwd || "") } : null });
  }

  /** The chats whose draft from before a reload this page was given: once each. */
  private typedGiven = new Set<string>();

  /**
   * Text for the draft, once, to the page showing the chat. The owner's own
   * from before a reload goes first, once, to a page of the kind it was
   * typed in — a tab's to a tab, the sidebar's to the sidebar, though both
   * show the chat (review r6 L3); it fills an empty draft only.
   */
  private pushDraft(): void {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (rec?.typedBack && (rec.typedFrom === "tab") === this.inEditor && !this.typedGiven.has(rec.chat.sessionId)) {
      this.typedGiven.add(rec.chat.sessionId);
      this.post({ t: "draft", sid: rec.chat.sessionId, text: rec.typedBack, typed: true });
    }
    if (!rec?.draft) return;
    this.post({ t: "draft", sid: rec.chat.sessionId, text: rec.draft });
    rec.draft = null;
  }

  /**
   * The window's desk's reference index (decision 88), for step rows' titles
   * and links (87) and prose keys as links: what the desk served, the token
   * never (20). Issues by key, title, state and link; PRs by repo, number,
   * title, state, link, branch and the keys they name.
   */
  private pushRefs(): void {
    const r = this.ctx.desk.refs;
    this.post({ t: "refs", refs: r ? { issues: r.issues, prs: r.prs } : null });
  }

  /** Promptu's card for this page (95): found here or not, the switches, the pattern set. */
  private pushPromptuState(): void {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    this.post({ t: "promptuState", state: this.ctx.promptu.state(rec ? rec.chat.opts.cwd || rec.chat.state.cwd || "" : "") });
  }

  /** A run of this chat's that ended, taken once: the first page showing the chat gets it (96). */
  private pushPromptuResult(): void {
    if (!this.sid) return;
    const r = this.ctx.runs.take(this.sid);
    if (r) this.post({ t: "promptuResult", result: r });
  }

  /** The owner's past prompts, when they changed since this page last got them. */
  private pushPrompts(): void {
    const v = this.ctx.history.version;
    if (v === this.promptsSent) return;
    this.promptsSent = v;
    this.post({ t: "prompts", items: this.ctx.history.prompts() });
  }

  private header(): Header | null {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    return rec ? headerFor(this.ctx, rec) : null;
  }

  private async onMessage(m: ChatToHost): Promise<void> {
    if (m.t === "ready") {
      this.ready = true;
      this.promptsSent = -1;
      this.post({ t: "library", entries: this.ctx.library(), assistant: this.ctx.assistantOn() });
      // Before the snapshot, so its rows are drawn with the index's titles and links.
      this.pushRefs();
      this.post({ t: "usage", usage: this.ctx.usage.current });
      this.pushMemoryPass();
      this.snapshot();
      for (const k of this.keyed.splice(0)) this.post(k);
      return;
    }
    if (m.t === "newChat") return this.ctx.newChat();
    // The chat it names, which this page may have just stopped showing: the debounce ran on.
    if (m.t === "typed") {
      const r = typeof m.sid === "string" ? this.ctx.chats.get(m.sid) : undefined;
      if (!r || typeof m.text !== "string") return;
      r.typed = m.text;
      r.typedFrom = this.inEditor ? "tab" : "sidebar";
      // The owner changed the draft since the reload gave it back: no page is given the old one now.
      if (r.typedBack && m.text !== r.typedBack) r.typedBack = null;
      return;
    }
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (!rec) return;
    const chat = rec.chat;
    // A permission, question or plan prompt; a dialog or an elicitation takes `respond` (66).
    const pending = (id: string) => chat.state.pending.find((p) => p.requestId === id && p.form !== "dialog" && p.form !== "elicitation" && p.form !== "handoff");
    switch (m.t) {
      case "closeWindow":
        // Only an ended chat's button: the page asks for nothing else of the window (104).
        if (this.ending(rec)?.kind === "ended") this.ctx.closeWindow();
        return;
      case "signIn":
        this.ctx.signIn(rec);
        return;
      case "finish": {
        const itemId = headerFor(this.ctx, rec).itemId;
        if (itemId && this.ending(rec)?.kind === "unfinished") this.ctx.finish(itemId);
        return;
      }
      case "send":
        // An ended chat takes none; its page has no input, so this is a stale one (104).
        if (chat.hasEnded) return;
        // One that waits nowhere goes at once, as it always did.
        if (!this.waiting && rec.ours && !m.terminals?.length) return this.deliver(rec, m, []);
        this.waiting++;
        // To the chat it was written in, whichever this page shows when its turn comes.
        this.sending = this.sending
          .then(() => this.send(m, rec))
          .catch((e) => this.ctx.log(`send: ${(e as Error).message}`))
          .finally(() => void this.waiting--);
        return;
      case "assist": {
        if (!rec.ours) return;
        // The desk's references only for the cards (decision 88): ghost text keeps its latency (26).
        // The branches and worktrees are read here, at most once a minute (113).
        if (m.kind === "cards") {
          const folder = chat.opts.cwd || chat.state.cwd || "";
          await Promise.all([gitRefs.refresh(folder, this.ctx.log), atlasRefs.refresh(folder, this.ctx.atlasPath(), this.ctx.log), apiRefs.refresh(folder, INSTRUMENTS_VERB, this.ctx.log), apiRefs.refresh(folder, STUDIES_VERB, this.ctx.log)]);
          const missing = atlasRefs.missing(folder);
          if (missing && !atlasTold.has(missing)) {
            atlasTold.add(missing);
            void vscode.window.showInformationMessage(missing);
          }
        }
        const input = assistInput(this.ctx, rec, m.text, { references: m.kind === "cards" });
        if (m.kind === "ghost") {
          const text = await this.ctx.assistant.ghost(chat.sessionId, input, (t) => this.post({ t: "ghost", seq: m.seq, text: t, done: false }));
          this.post({ t: "ghost", seq: m.seq, text: text ?? "", done: true });
        } else {
          const cards = await this.ctx.assistant.cards(chat.sessionId, input);
          this.post({ t: "cards", seq: m.seq, cards: cards ?? [] });
        }
        return;
      }
      case "assistCancel":
        this.ctx.assistant.cancel(chat.sessionId);
        return;
      case "promptu":
        return this.promptu(rec, m);
      case "promptuSettings":
        return this.ctx.promptu.set({ enabled: m.enabled, quick: m.quick });
      case "promptuWeek": {
        // The page names the click, never a command: a run, or the sheet, as the card's own state decides (95).
        const cwd = rec.chat.opts.cwd || rec.chat.state.cwd || "";
        if (this.ctx.promptu.sheetWaiting(cwd)) {
          if (m.op === "open") this.ctx.openWeekSheet(cwd);
        } else if (m.op === "run") void this.ctx.promptu.runWeek(cwd);
        return;
      }
      case "promptuMemory":
        this.pushMemoryPass();
        return this.memory(rec);
      case "memoryPassStart": {
        // The command is the setting's, read here: the page names nothing (98).
        const c = this.ctx.memoryPass();
        if (c) this.ctx.startMemoryPass(rec.chat.opts.cwd || rec.chat.state.cwd || "", c.command);
        return;
      }
      case "promptuOpen": {
        // Only a file the menu was given: the page names one, it never supplies a path of its own (98).
        if (typeof m.file !== "string" || !this.memoryFiles.has(m.file)) return;
        const line = Number.isInteger(m.line) && (m.line as number) > 0 ? (m.line as number) : undefined;
        return openAt(m.file, { line }, this.column());
      }
      case "rename":
        return this.ctx.rename(chat.sessionId);
      case "rewindCheck":
      case "rewind":
      case "export":
      case "exportSave":
        return historyMessage(this.ctx, rec, m, (x) => this.post(x));
      case "btw":
        if (rec.ours && typeof m.question === "string" && m.question.trim()) await chat.ask(m.question.trim());
        return;
      case "sideClear":
        return chat.clearSide();
      case "allow": {
        const p = pending(m.requestId);
        // A plan: into auto mode, or into ask mode, as Claude Code approves one (77).
        if (p?.form === "plan") {
          this.ctx.plans.done(p.requestId);
          return chat.approvePlan(p, m.mode === "default" ? "default" : "auto");
        }
        // Every change rejected in the diff tab: Allow has nothing left to allow (64).
        if (p && this.ctx.proposals.rejectsAll(p.requestId)) chat.deny(p, "The user rejected every change of this edit.");
        // Always: the suggestions the owner kept, where the owner picked — one of Claude Code's four places, never anything else (78).
        // A page that names no picks, or no place for one that needs it, gets a plain Allow: the CLI's own picks are never saved.
        else if (p) {
          // An answer in the engineer's name is allowed once, whatever the page says: the next one asks again.
          const always = m.always && !isRelay(p) ? ownersAlways(p.suggestions, m.picks, m.destination) : null;
          if (m.always && !always && !isRelay(p)) this.ctx.log(`[${chat.sessionId.slice(0, 8)}] always allow without the owner's picks or place: allowed once, nothing saved`);
          chat.allow(p, always ?? false);
        }
        this.ctx.proposals.done(m.requestId);
        return;
      }
      case "deny": {
        const p = pending(m.requestId);
        // A plan goes back with what was typed and its comments, in Claude Code's words (77).
        if (p?.form === "plan") chat.keepPlanning(p, m.message ?? "");
        else if (p) chat.deny(p, m.message?.trim() || "The user declined this tool call.");
        this.ctx.proposals.done(m.requestId);
        this.ctx.plans.done(m.requestId);
        return;
      }
      case "openPlan": {
        const p = pending(m.requestId);
        if (p?.form === "plan") await this.ctx.plans.open(chat.sessionId, p, this.column());
        return;
      }
      case "removePlanComment":
        return this.ctx.plans.remove(m.requestId, m.id);
      case "permDestination":
        // Remembered for every chat and window, as Claude Code remembers it (78).
        if (isDestination(m.destination)) await this.ctx.remembered.update(DESTINATION_KEY, m.destination);
        return;
      case "handoff":
        // An agent's handoff (103): the card's, never answered to the CLI; only where the chat runs.
        if (rec.ours) chat.decideHandoff(m.requestId, m.go, m.prompt);
        return;
      case "answer": {
        const p = pending(m.requestId);
        if (p) chat.answerQuestion(p, m.answers);
        return;
      }
      case "respond": {
        const p = chat.state.pending.find((x) => x.requestId === m.requestId);
        // An MCP server's link opens only over https, and never to this machine (66): accepting one that does is declining it.
        if (p?.form === "elicitation" && p.input.mode === "url" && m.response?.action === "accept" && !elicitedUrl(p.input.url)) {
          chat.note(`Not opened: ${p.toolName} asked to open ${String(p.input.url).slice(0, 200)}, which is not an https address outside this machine.`, "error");
          return chat.respond(p, { action: "decline" });
        }
        if (p) chat.respond(p, m.response);
        return;
      }
      case "interrupt":
        return chat.interrupt();
      case "continueStep":
        if (rec.ours) this.ctx.continueStep(chat.sessionId);
        return;
      // Work that runs on its own (port items 70–72): only where the chat runs.
      case "runInBackground":
        if (rec.ours) await chat.runInBackground(m.toolUseId);
        return;
      case "stopTask":
        if (rec.ours) await chat.stopTask(m.taskId);
        return;
      case "taskOutput": {
        if (!rec.ours) return;
        try {
          this.post({ t: "taskOutput", taskId: m.taskId, ...(await chat.taskOutput(m.taskId)) });
        } catch (e) {
          this.post({ t: "taskOutput", taskId: m.taskId, error: (e as Error).message });
        }
        return;
      }
      case "cancelQueued":
        if (rec.ours) await chat.cancelQueued(m.id);
        return;
      case "sendNow":
        if (rec.ours) await chat.sendNow(m.id);
        return;
      case "mode":
        return chat.setMode(m.mode);
      case "model":
        return chat.setModel(m.model);
      case "effort":
        return chat.setEffort(typeof m.effort === "string" ? m.effort : null, m.ultracode === true);
      case "compact":
        if (rec.ours) chat.compact();
        return;
      case "refreshContext":
        return chat.refreshContext();
      case "remoteControl":
        if (rec.ours) await chat.remoteControl(typeof m.name === "string" && m.name.trim() ? m.name.trim() : undefined);
        return;
      case "remote":
        if (rec.ours) chat.setRemote(m.on === true);
        return;
      case "limits":
        // The rail's Limits menu (109): only where the chat runs.
        if (rec.ours && m.prefs && typeof m.prefs === "object") chat.setLimitPrefs(m.prefs);
        return;
      case "limitCancel":
        if (rec.ours) chat.cancelWait();
        return;
      case "keep": {
        // The reply's own text, from the host's state: the page names it, never supplies it.
        const e = chat.state.entries[m.entryId];
        if (e?.kind !== "text" || !e.text.trim() || (m.kind !== "finding" && m.kind !== "decision")) return;
        try {
          const r = await this.ctx.desk.keep(chat.sessionId, e.text, m.kind);
          this.post({ t: "kept", entryId: m.entryId, kind: m.kind, held: r.held });
        } catch (err) {
          const why = err instanceof DeskError && err.unreachable ? "the desk is not running" : err instanceof DeskError && err.status === 404 ? "the desk has not seen this chat" : (err as Error).message;
          this.post({ t: "kept", entryId: m.entryId, kind: m.kind, error: why });
        }
        return;
      }
      case "mcpStatus":
        return chat.mcpStatus();
      case "mcp":
        if (rec.ours) await chat.mcpAction(m.name, m.action);
        return;
      case "openDiff": {
        const cwd = chat.opts.cwd || chat.state.cwd || "";
        let d = null;
        if (m.toolId) {
          const e = chat.state.entries[m.toolId];
          if (e && e.kind === "tool") d = diffSides(e.name, e.input, e.structured, cwd);
        } else if (m.requestId) {
          const p = pending(m.requestId);
          // Change by change when it can be taken so (64); else the plain diff.
          if (p && (await this.ctx.proposals.open(chat.sessionId, p, cwd))) return;
          if (p) d = diffSides(p.toolName, p.input, undefined, cwd);
        }
        if (d) await this.ctx.diff.open(d);
        return;
      }
      case "openContent": {
        const e = chat.state.entries[m.toolId];
        if (e?.kind === "tool") await this.ctx.content.open(e, m.part, this.column());
        return;
      }
      case "openFile": {
        // A path, never a URI (vscode:, command:, file:, ...); one letter is a Windows drive.
        if (/^[a-z][a-z0-9+.-]+:/i.test(m.path)) return;
        const inputs = Object.values(chat.state.entries).flatMap((e) => (e.kind === "tool" ? [e.input] : []));
        return openFileLink(m.path, m.line, chat.opts.cwd || chat.state.cwd || "", inputs, this.column());
      }
      case "atlas": {
        const a = atlasInfo(chat.opts.cwd || chat.state.cwd || "");
        const target = a && citationTarget(a, m);
        if (!target) {
          void vscode.window.showInformationMessage(`The atlas has nothing for ${m.doc ? `${m.doc} p${m.page}` : `${m.board}:${m.ref}`}.`);
          return;
        }
        return openAt(target.file, { line: target.line }, this.column());
      }
      case "atlasPreview":
      case "atlasOpen": {
        // Only what a record of this chat printed: the page names one, it never supplies an address of its own.
        const cwd = chat.opts.cwd || chat.state.cwd || "";
        const links = printed.links(cwd, chat.state);
        if (typeof m.address !== "string" || !links || !Object.prototype.hasOwnProperty.call(links.addresses, m.address)) return;
        if (m.t === "atlasPreview") {
          const r = await askPreview(this.ctx.atlasPath(), cwd, m.address);
          this.post({ t: "atlasPreview", address: m.address, ...(r.ok ? { preview: r.preview } : { error: r.error }) });
          return;
        }
        const tree = await treeOf(cwd);
        const down = tree ? await this.ctx.startUi() : "the chat's folder is in no git working tree";
        if (down) return void vscode.window.showErrorMessage(`The Atlas tab was not opened: ${down}`);
        // As a string: a Uri decodes the fragment once, and an address has escapes of its own.
        await vscode.env.openExternal(tabUrl(this.ctx.uiUrl(), m.address, tree!, links.addresses[m.address]) as unknown as vscode.Uri);
        return;
      }
      case "openLink":
        if (!/^https?:\/\//.test(m.url)) return;
        // The link a pending elicitation names is the server's, not Claude's or the owner's: only an https one outside this machine (66).
        if (chat.state.pending.some((p) => p.form === "elicitation" && p.input.url === m.url) && !elicitedUrl(m.url)) return;
        await vscode.env.openExternal(vscode.Uri.parse(m.url));
        return;
      case "mention": {
        const items = await mentionItems(m.q, chat.opts.cwd || chat.state.cwd || "");
        this.post({ t: "mentions", q: m.q, items });
        return;
      }
      case "jump":
        return this.ctx.jump(chat.sessionId);
      case "openInEditor":
        return this.ctx.openInEditor(chat.sessionId);
      case "states": {
        const h = this.header();
        if (!h?.itemId) return;
        try {
          const r = await this.ctx.desk.client.states(h.itemId);
          this.post({ t: "states", states: r.states });
        } catch (e) {
          this.post({ t: "states", states: [], error: (e as Error).message });
        }
        return;
      }
      case "setStatus": {
        const h = this.header();
        if (!h?.itemId) return;
        try {
          await this.ctx.desk.client.setStatus(h.itemId, m.stateId);
          await this.ctx.desk.refresh();
        } catch (e) {
          void vscode.window.showErrorMessage(`Status not changed: ${(e as Error).message}`);
        }
        return;
      }
    }
  }

  /** A page's Promptu step (96): the pass on its draft, a page of answers, the end of the dialog, or Esc while it reads. */
  private async promptu(rec: ChatRecord, m: Extract<ChatToHost, { t: "promptu" }>): Promise<void> {
    const sid = rec.chat.sessionId;
    if (!rec.ours && !rec.resumable) return;
    switch (m.op) {
      case "prep": {
        if (typeof m.text !== "string" || !m.text.trim()) return;
        const origin = "enter" as const;
        const pattern = typeof m.pattern === "string" && /^[a-z0-9-]{1,64}$/.test(m.pattern) ? m.pattern : null;
        if (!this.ctx.promptu.ready()) {
          // Turned off or gone since the page lit its icon: one line, the draft as typed.
          this.post({ t: "promptuResult", result: { sid, seq: 0, origin, rough: m.text, error: "Promptu is off or not installed: nothing changed" } });
          return;
        }
        return beginPromptu(this.ctx, rec, { rough: m.text, origin, pattern }).catch((e) => this.ctx.log(`[${sid.slice(0, 8)}] promptu: ${(e as Error).message}`));
      }
      case "answer":
        if (Number.isInteger(m.seq)) await this.ctx.runs.answer(sid, m.seq, cleanInput(m.input));
        return;
      case "finish":
        if (Number.isInteger(m.seq) && (m.rest === "recommended" || m.rest === "assume")) await this.ctx.runs.finish(sid, m.seq, cleanInput(m.input), m.rest);
        return;
      case "cancel":
        if (Number.isInteger(m.seq)) this.ctx.runs.cancel(sid, m.seq);
        return;
      case "original":
        this.post({ t: "promptuOriginal", sid, ...(await this.ctx.runs.restore(sid)) });
        return;
    }
  }

  /** The periodic memory pass's state for the Memory line and the icon's marker (98), the stamp file read again. */
  private pushMemoryPass(): void {
    const c = this.ctx.memoryPass();
    let pass = null;
    if (c) {
      let stamp: string | null = null;
      try {
        stamp = fs.readFileSync(expandHome(c.stampPath), "utf8");
      } catch {
        stamp = null;
      }
      pass = memoryPassState(stamp, c.intervalDays);
    }
    this.post({ t: "memoryPass", pass });
  }

  /** The Memory menu's data (98): what loads in the chat's folder, and where each entry was used. */
  private async memory(rec: ChatRecord): Promise<void> {
    const cwd = rec.chat.opts.cwd || rec.chat.state.cwd || "";
    const r = await this.ctx.promptu.cli.memory(cwd);
    if (!r.ok || !r.value || !Array.isArray(r.value.entries)) {
      this.post({ t: "promptuMemory", error: r.error ?? "promptu memory printed nothing the menu can read" });
      return;
    }
    const d = r.value;
    this.memoryFiles = new Set([...d.entries.map((e) => e.file), ...(d.memory?.index ? [d.memory.index] : []), ...d.entries.flatMap((e) => (e.enforced_by ? [e.enforced_by] : [])), ...(d.hooks ?? []).map((h) => h.file), ...d.scopes.flatMap((s) => s.files ?? [])]);
    this.post({ t: "promptuMemory", data: d });
  }

  private async send(m: Extract<ChatToHost, { t: "send" }>, rec: ChatRecord): Promise<void> {
    if (this.ctx.chats.get(rec.chat.sessionId) !== rec) {
      // A read-only view dropped since, as another thread opened: the message stays with it, to copy.
      this.ctx.chats.keepNote(rec.chat.sessionId, { type: "_note", text: "This chat was closed before your message went. Your message was not sent:", tone: "error", kept: m.text });
      return;
    }
    if (!rec.ours) {
      if (!(await this.ctx.resume(rec.chat.sessionId, m.text))) {
        this.snapshot();
        return;
      }
      this.snapshot();
    }
    // A terminal's output is read now, as Claude Code reads it at send (58);
    // reading it shows the terminal, so the page gets focus back after.
    const terminals: ContextItem[] = [];
    const refs = (m.terminals ?? []).filter(isTerminalRef);
    for (const ref of refs) {
      const text = await terminalOutput(ref, this.ctx.log);
      if (text !== null) terminals.push({ kind: "terminal", name: ref.name, text });
    }
    if (refs.length) this.focusInput();
    this.deliver(rec, m, terminals);
  }

  private deliver(rec: ChatRecord, m: Extract<ChatToHost, { t: "send" }>, terminals: ContextItem[]): void {
    const chat = rec.chat;
    this.ctx.assistant.sent(chat.sessionId);
    const images = (m.images ?? []).filter(isImage);
    const extra = { pastes: (m.pastes ?? []).filter((p) => typeof p === "string"), context: [...editorBack(m.editor), ...terminals] };
    // A draft's `/compact` first line goes first, the rest after its compaction (decision 36).
    const split = splitCompact(m.text);
    if (split && rec.ours) chat.sendAfterCompact(split.compact, split.rest, images, extra);
    else chat.send(m.text, images, extra);
  }

  /** For a page not yet loaded: what a key asked of it (59), posted once it is ready. */
  private keyed: HostToChat[] = [];

  private postKeyed(m: HostToChat): void {
    if (this.ready) this.post(m);
    else this.keyed.push(m);
  }

  /** This page forward, its input focused. */
  focusInput(): void {
    this.reveal();
    this.postKeyed({ t: "focus" });
  }

  /**
   * The editor's file and selected lines as an @-mention at the input's
   * caret (Alt+Shift+K, 59), from this chat's folder. `unlessChip`: not when
   * the editor chip (60) already carries the same lines — the page knows
   * whether it shows it.
   */
  insertMention(ed: vscode.TextEditor, opts: { unlessChip?: boolean } = {}): void {
    const rec = this.sid ? this.ctx.chats.get(this.sid) : undefined;
    if (!rec) return;
    this.reveal();
    const sel = editorItem(ed, { attachOpenFile: false, attachSelection: true });
    const lines = opts.unlessChip && sel?.kind === "selection" ? { unlessChip: { path: sel.path, startLine: sel.startLine, endLine: sel.endLine } } : {};
    this.postKeyed({ t: "insert", text: `@${mentionOf(ed, rec.chat.opts.cwd || rec.chat.state.cwd || "")} `, ...lines });
  }

  dispose(): void {
    this.ctx.chats.off("event", this.onEvent);
    this.ctx.chats.off("snapshot", this.onSnapshot);
    this.ctx.chats.off("changed", this.onSnapshotIfView);
    this.ctx.chats.off("draft", this.onDraft);
    this.ctx.endings.off("changed", this.onEnding);
    this.ctx.signIns.off("changed", this.onLogin);
    this.ctx.desk.off("changed", this.onDesk);
    this.ctx.desk.off("refs", this.onRefs);
    this.ctx.assistant.off("chips", this.onChips);
    this.ctx.history.off("changed", this.onPrompts);
    this.ctx.editor.off("changed", this.onEditor);
    this.ctx.promptu.off("state", this.onPromptuState);
    this.ctx.runs.off("view", this.onPromptuView);
    this.ctx.runs.off("result", this.onPromptuResult);
    this.ctx.usage.off("changed", this.onUsage);
    for (const s of this.subs) s.dispose();
  }
}
