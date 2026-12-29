// Messages between the extension host and its two webviews. The webviews
// never see the desk token or call the desk: every desk read reaches them as
// data here, every desk write leaves as a request the host carries out
// (decision 20).

import type { ChatState } from "../../src/wire/reducer";
import type { LimitPrefs } from "../../src/afterLimit";
import type { RewindResult } from "../../src/wire/chat";
import type { WireMessage } from "../../src/wire/types";
import type { IndexIssue, IndexPr, PrRef } from "../../src/desk/client";
import type { ThreadGroup } from "../../src/desk/threads";
import type { Card, Chip, PastPrompt } from "../../src/assistant/edits";
import type { LibraryEntry } from "../../src/library/entries";
import type { Attachment } from "../../src/wire/message";
import type { EditorItem } from "../../src/editorContext";
import type { MemoryOut } from "../../src/promptu/cli";
import type { PromptuResult, PromptuView } from "../../src/promptu/runs";
import type { PromptuState } from "../../src/promptu/service";
import type { Usage } from "../../src/usage";
import type { MemoryPass } from "../../src/memoryPass";
import type { ChatEnding } from "../../src/ending";
import type { LoginView } from "../../src/signIn";
import type { AtlasLinks, AtlasPreview } from "../../src/atlasLinks";

/** The chat's card in two lines (decision 18). */
export interface Header {
  itemId: string | null;
  issueKey?: string;
  issueUrl?: string;
  title: string;
  stateName?: string;
  prs: PrRef[];
  todaySeconds: number;
  deskUrl: string;
  untracked: boolean;
}

export interface ChatView {
  ours: boolean;
  /** Shown from its transcript; answering happens where it runs (decision 31). */
  readOnly: boolean;
  /** Read-only, but nothing runs it: the next message resumes it here. */
  resumable: boolean;
  where?: string;
  inEditor: boolean;
  /** embarch-ui's address, for bench cards' links (decision 15). */
  uiUrl: string;
  /** The chat's repo's atlas, for citation links (decision 16); null without one. A 1.0 atlas has no `docs` or `boards` here: its links are `atlasLinks`. */
  atlas: { docs: string[]; boards: string[] } | null;
  /** What the atlas's replies in this chat printed: the only addresses and pages of a 1.0 atlas that are links. */
  atlasLinks?: AtlasLinks | null;
  /**
   * The chat's folder's GitHub repo, `owner/repo`, from its git remote
   * (github.com only): what "PR #36" in prose and in the draft means
   * (decision 88) — never what a `gh` step naming no repo acted on
   * (decision 87). Null without one.
   */
  githubRepo?: string | null;
  /** The time above each message, with a date line where the day changes (decision 68): embarchChat.showMessageTimestamps. */
  timestamps?: boolean;
  /** Where the owner last chose to save an "always allow" (78). */
  permDestination?: string;
  /** The issue's end or its blockers, on top of the chat (104); absent: neither. */
  ending?: ChatEnding | null;
  /** The chat's login (125): the card while its sign-in has expired, and the settings menu's Login section; absent: a container login, or none to show. */
  login?: LoginView | null;
}

export type HostToChat =
  | { t: "snapshot"; state: ChatState; view: ChatView; header: Header | null; warning: string | null }
  | { t: "event"; e: WireMessage }
  | { t: "header"; header: Header | null }
  /** What the issue's chat shows on top now (104); null: nothing. */
  | { t: "ending"; sid: string; ending: ChatEnding | null }
  /** The chat's login as it is now (125): signed in again, expired, a sign-in waiting, another account. */
  | { t: "login"; sid: string; login: LoginView | null }
  | { t: "empty"; warning: string | null }
  | { t: "mentions"; q: string; items: MentionItem[] }
  | { t: "states"; states: Array<{ id: string; name: string; type: string }>; error?: string }
  /** The owner's own prompts of the last 30 days, for the instant prefix match (26); never stored by the page. */
  | { t: "prompts"; items: PastPrompt[] }
  /** The 📚's entries (38) and whether the Haiku assistant runs. */
  | { t: "library"; entries: LibraryEntry[]; assistant: boolean }
  /** Haiku's ghost text for draft request `seq`, streamed (24, 26). */
  | { t: "ghost"; seq: number; text: string; done: boolean }
  /** Haiku's cards for draft request `seq` (28, 36, 37). */
  | { t: "cards"; seq: number; cards: Card[] }
  /** The reply chips for the chat on screen (25). */
  | { t: "chips"; sid: string; chips: Chip[] }
  /**
   * Text back into a chat's draft: a held message not sent, a start the desk
   * refused. `typed`: the owner's own unsent draft from before a reload (63),
   * to the kind of page it was typed in only (review r6 L3), which only
   * fills a draft that is empty — the sidebar keeps its own.
   */
  | { t: "draft"; sid: string; text: string; typed?: boolean }
  /**
   * What rewinding the files to before message `uuid` would change: the dry
   * run the confirmation shows (decision 73). `again`: the files changed
   * since the one the owner confirmed, so nothing was done — the
   * confirmation opens again on this one, for that restore.
   */
  | { t: "rewindCheck"; uuid: string; result: RewindResult; again?: Restore }
  /** The conversation as plain text, for the export dialog (decision 74). */
  | { t: "export"; text: string; filename: string }
  /** The end of a background shell's or Monitor's output, for the page that asked (port item 71). */
  | { t: "taskOutput"; taskId: string; output?: string; totalBytes?: number; truncated?: boolean; error?: string }
  /** The editor's open file or selection, which goes with the next message unless dismissed (60). */
  | { t: "editor"; editor: (EditorItem & { label: string }) | null }
  /** Focus the input (after a terminal was read, 58; Ctrl+Alt+Esc, 59). */
  | { t: "focus" }
  /** Text in at the input's caret: an @-mention of the editor's selection (Alt+Shift+K, 59); not when the editor chip carries these lines (`unlessChip`). */
  | { t: "insert"; text: string; unlessChip?: { path: string; startLine: number; endLine: number } }
  /** A reply kept on the work item (decision 40), held until the chat has one, or not kept and why. */
  | { t: "kept"; entryId: string; kind: KeepKind; held?: boolean; error?: string }
  /** The window's desk's reference index, whole, each time it changes (decision 88); null: none. */
  | { t: "refs"; refs: { issues: IndexIssue[]; prs: IndexPr[] } | null }
  /** Promptu's card (95): found or not, its two switches, the pattern set for the picker. */
  | { t: "promptuState"; state: PromptuState }
  /** A chat's Promptu dialog (96), each time it changes; null: none open. */
  | { t: "promptu"; sid: string; view: PromptuView | null }
  /** How a chat's Promptu run ended: the prompt for the draft, or one line and the draft as it was (96). */
  | { t: "promptuResult"; result: PromptuResult }
  /** The original prompt of a chat's rewritten run, for the card's restore action (EMB-197); or one line why not. */
  | { t: "promptuOriginal"; sid: string; text?: string; error?: string }
  /** The Memory menu's data (98): `promptu memory --json` for the chat's folder, or why there is none. */
  | { t: "promptuMemory"; data?: MemoryOut; error?: string }
  /** The Claude plan's usage, the newest any of the window's chats heard (99); null: no reading yet. */
  | { t: "usage"; usage: Usage | null }
  /** The periodic memory pass (98): when it last ran and whether it is due; null: not set up, so nothing shows. */
  | { t: "memoryPass"; pass: MemoryPass | null }
  /** Another atlas reply came: what may be a link now. */
  | { t: "atlasLinks"; sid: string; links: AtlasLinks | null }
  /** What the atlas says of a printed address now, or why there is no preview. */
  | { t: "atlasPreview"; address: string; preview?: AtlasPreview; error?: string };

/** What a kept reply is on the work item: the desk's note kinds a reply can be. */
export type KeepKind = "finding" | "decision";

/** What a rewind restores (decision 73), as Claude Code's panel offers it: the conversation always as a fork. */
export type Restore = "both" | "conversation" | "code";

/**
 * A terminal as the @ list offered it (58): by its process id, else by its
 * place in the window's list — never by its name alone, which two terminals
 * can share (review r4 L2).
 */
export interface TerminalRef {
  name: string;
  pid?: number;
  index: number;
}

export interface MentionItem {
  /** What goes after the @. */
  insert: string;
  label: string;
  detail?: string;
  /** A terminal: picked, its output goes with the message as a chip, not as text (58). */
  terminal?: TerminalRef;
}

export type ChatToHost =
  | { t: "ready" }
  /** A message: pasted images go with it, and the long pastes it holds, for the CLI to mark (56). */
  | { t: "send"; text: string; images?: Attachment[]; pastes?: string[]; editor?: EditorItem; terminals?: TerminalRef[] }
  /** `mode`: a plan approved into auto mode, or into ask mode (77); `always`: the suggestions kept (`picks`), saved to `destination` (78). */
  | { t: "allow"; requestId: string; always?: boolean; picks?: number[]; destination?: string; mode?: "auto" | "default" }
  /** Where the owner chose to save an "always allow", remembered (78). */
  | { t: "permDestination"; destination: string }
  | { t: "deny"; requestId: string; message?: string }
  | { t: "answer"; requestId: string; answers: Record<string, string> }
  /** A dialog's or an MCP elicitation's answer, as the CLI's schema has it (decision 66). */
  | { t: "respond"; requestId: string; response: Record<string, unknown> }
  | { t: "interrupt" }
  | { t: "mode"; mode: string }
  | { t: "model"; model: string }
  /** The chat's effort (null: the model's default) and Ultracode, Claude Code's model pill's. */
  | { t: "effort"; effort: string | null; ultracode: boolean }
  | { t: "compact" }
  | { t: "openDiff"; toolId?: string; requestId?: string }
  /** A pending plan as a tab to comment on; a comment taken back from its card (77). */
  | { t: "openPlan"; requestId: string }
  | { t: "removePlanComment"; requestId: string; id: string }
  /** A tool's whole input or output in an editor tab (decision 62). */
  | { t: "openContent"; toolId: string; part: "input" | "output" }
  | { t: "openFile"; path: string; line?: number }
  | { t: "openLink"; url: string }
  /** A printed address clicked: its preview; and the preview's own button: the Atlas tab. */
  | { t: "atlasPreview"; address: string }
  | { t: "atlasOpen"; address: string }
  | { t: "atlas"; doc?: string; page?: number; board?: string; ref?: string }
  | { t: "mention"; q: string }
  | { t: "jump" }
  | { t: "openInEditor" }
  | { t: "states" }
  | { t: "setStatus"; stateId: string }
  | { t: "newChat" }
  /** An ended chat's Close window (104): this VS Code window closes. */
  | { t: "closeWindow" }
  /** Sign in again (125): a terminal runs `claude auth login` on the chat's login. */
  | { t: "signIn" }
  /** An unfinished issue's Finish (104): the desk checks again and posts what the window shows. */
  | { t: "finish" }
  /** The owner's unsent draft of chat `sid`, a moment after the last key: kept by the host for a reload (63). */
  | { t: "typed"; sid: string; text: string }
  | { t: "refreshContext" }
  /** Asks the assistant about the draft: ghost text after a 300 ms pause, cards after 2 s or before send (26). */
  | { t: "assist"; kind: "ghost" | "cards"; text: string; seq: number }
  /** The next keystroke cancels a stale call (26). */
  | { t: "assistCancel" }
  /** The owner's choice on an agent's handoff card (103): Continue in a fresh session with `prompt` as it was left, or Stay. */
  | { t: "handoff"; requestId: string; go: boolean; prompt?: string }
  /** A dry run of rewinding the files to before the owner's message `uuid` (decision 73). */
  | { t: "rewindCheck"; uuid: string }
  /** Rewinds to before the owner's message `uuid`: its files, and/or the conversation as a fork (decision 73). */
  | { t: "rewind"; uuid: string; restore: Restore }
  /** The conversation as plain text, for the export dialog (decision 74). */
  | { t: "export" }
  /** Saves the export through VS Code's save dialog: the text the host gave the dialog, never the page's (review r4 N2). */
  | { t: "exportSave" }
  /** The owner names the chat (decision 75). */
  | { t: "rename" }
  /** A step in the foreground goes on in the background (port item 70). */
  | { t: "runInBackground"; toolUseId: string }
  /** One background task stopped, nothing else (port item 71). */
  | { t: "stopTask"; taskId: string }
  | { t: "taskOutput"; taskId: string }
  /** A message that waits for Claude: taken back to the draft, or sent now (port item 72). */
  | { t: "cancelQueued"; id: string }
  | { t: "sendNow"; id: string }
  /** `/btw <question>`: a side question, answered beside the chat (57). */
  | { t: "btw"; question: string }
  | { t: "sideClear" }
  /** The settings menu opened (EMB-164): the MCP servers as the CLI has them now. */
  | { t: "mcpStatus" }
  /** Claude Code's MCP dialog's actions on one server. */
  | { t: "mcp"; name: string; action: "reconnect" | "enable" | "disable" }
  /** `/remote-control [name]`: Remote Control on, or off (dismissed, after a failure). */
  | { t: "remoteControl"; name?: string }
  /** The settings menu's Remote Control switch (EMB-164): now on a running process, else at its start. */
  | { t: "remote"; on: boolean }
  /** The rail's Limits menu (109): a switch or the message changed. */
  | { t: "limits"; prefs: Partial<LimitPrefs> }
  /** The Limits menu's Cancel: the waiting continue does not go. */
  | { t: "limitCancel" }
  /** Keep a reply on the chat's work item as a note of this kind (Claude Code's bookmark, the desk's way). */
  | { t: "keep"; entryId: string; kind: KeepKind }
  /** Continue the step a reload interrupted (decision 63): the owner's word, never the reload's. */
  | { t: "continueStep" }
  /**
   * Promptu (96): `prep` runs the pass on the draft — Enter at a task start;
   * `answer` sends a
   * page; `finish` ends the dialog, every recommendation taken or (Esc) the
   * rest as assumptions; `cancel` stops a pass still reading the prompt.
   */
  | { t: "promptu"; op: "prep"; text: string; pattern?: string | null; }
  | { t: "promptu"; op: "answer"; seq: number; input: unknown }
  | { t: "promptu"; op: "finish"; seq: number; input: unknown; rest: "recommended" | "assume" }
  | { t: "promptu"; op: "cancel"; seq: number }
  /** The card's restore action (EMB-197): the host reads the chat's last rewritten run's original, and answers `promptuOriginal`. */
  | { t: "promptu"; op: "original" }
  /** The card's switches (95). */
  | { t: "promptuSettings"; enabled?: boolean; quick?: boolean }
  /** The Memory menu opened (98): its data, for the chat's folder. */
  | { t: "promptuMemory" }
  /** A click on the Promptu card's weekly line (95): the host decides from the card's state whether it runs the pass or opens the sheet. */
  | { t: "promptuWeek"; op: "run" | "open" }
  /** The Memory menu's pass line clicked (98): a new chat in the folder with the configured command; the page names nothing. */
  | { t: "memoryPassStart" }
  /** A memory entry clicked: its file beside the chat (92, 98) — only one the menu was given. */
  | { t: "promptuOpen"; file: string; line?: number };

export type HostToList = {
  t: "groups";
  groups: ThreadGroup[];
  desk: string | null;
  error: string | null;
  /** One line when the running desk predates this panel: update it. */
  notice?: string | null;
  selected: string | null;
  now: number;
};

export type ListToHost =
  | { t: "ready" }
  | { t: "open"; sid: string }
  | { t: "openInEditor"; sid: string }
  | { t: "jump"; sid: string }
  | { t: "newChat"; itemId?: string }
  | { t: "refresh" }
  /** The owner names a thread (decision 75). */
  | { t: "rename"; sid: string };

export const MODELS = [
  { id: "default", label: "Default model" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

export const MODES = [
  { id: "auto", label: "Auto" },
  { id: "default", label: "Ask" },
  { id: "acceptEdits", label: "Accept edits" },
  { id: "plan", label: "Plan" },
];
