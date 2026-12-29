// The input: Enter sends, Shift+Enter breaks the line, Stop while a turn
// runs (decision 8). `@` completes a workspace path (with the selected lines)
// and the CLI inlines it; `/` completes the library's entries and the
// session's own commands.
//
// The Haiku assistant comes in three waves (decisions/assistant.md in embarch-doc/embarch-chat
// decision 26): instantly, typing through the ghost text shown and a prefix
// match over the owner's own past prompts; after a 300 ms pause, Haiku's
// ghost text, streamed, Tab takes it; after a 2 s pause or just before send,
// its cards behind the 💡 (38), each an edit to the draft previewed in place
// on hover — added words in ghost grey, removed ones struck through — applied
// on a click, Ctrl+Z restores (37). The next keystroke cancels a stale call.
// While the 💡 shows, the field holds the height of its tallest preview, so a
// preview never moves the menu under the pointer; ↑/↓ focus a card and
// preview it, Enter or Tab applies it, as IntelliSense does — the pointer
// only previews, so a menu opened under a still pointer never takes the
// Enter meant to send (86).
// After each turn, reply chips above the input (25). The 📚 beside the 💡
// holds the library, one submenu per category (38). Both sit in the rail on
// the chat's left edge with Memory, Promptu and the 💬 (94), drawn there from here:
// their menus still open over the input, and the 💡's swaps still preview in
// the draft (37).
//
// Promptu (95–97): at a task start — the chat's first prompt — with Promptu
// on, its rail icon lights, and Enter runs the pass instead of sending: the
// host plans the questions, a dialog asks them (promptu.tsx), and the prompt
// it writes comes back into the draft, not sent; the next Enter sends it.
// A pattern forced on the card lights it for the next prompt whatever the
// chat. A failure is one line and the draft stays as typed.
//
// What goes in with the words, as Claude Code's own panel does it (56): a
// pasted screenshot is a thumbnail above the input until sent — an image
// alone sends; a long paste is remembered so the CLI can mark it; what shows
// nothing is stripped from a paste, and from the draft before it goes.
// `/btw <question>` asks aside (57): it goes to the side questions above
// the input, never into the conversation. The 💬 beside the 📚 does the
// same as a mode: tagged "Side question", every Enter asks aside until Esc
// or a second click leaves it, the draft kept. The editor's open file or
// selection shows as a chip under the input and goes with the message
// (60), unless its × was clicked or it already went with an earlier one.
// A terminal picked from the @ list is a chip too: its output is read when
// the message goes (58).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import type { Card, Chip, DiffPart, PastPrompt } from "../../src/assistant/edits";
import { CATEGORIES, applyEdit, ghostRest, prefixMatch, wordDiff } from "../../src/assistant/edits";
import type { LibraryEntry } from "../../src/library/entries";
import { byCategory, invocation } from "../../src/library/entries";
import type { Attachment } from "../../src/wire/message";
import type { EditorItem } from "../../src/editorContext";
import { IMAGE_TYPES, looksBinary, pasteToMark, pastesIn, rememberPaste, stripInvisible, strippedNotice } from "../../src/wire/message";
import type { HostToChat, MentionItem, TerminalRef } from "../shared/protocol";
import type { ChatState } from "../../src/wire/reducer";
import { SETTINGS_EVENT, SettingsPanel, settingsGear } from "./settings";
import type { LoginView } from "../../src/signIn";
import { LimitsPanel, limitsLook } from "./limits";
import { useNow } from "./clock";
import { vscodeApi } from "../shared/vscode";
import { CategoryMenu, MenuGroup, MenuKeys } from "./menus";
import type { MemoryOut } from "../../src/promptu/cli";
import type { PromptuResult, PromptuView } from "../../src/promptu/runs";
import type { PromptuState } from "../../src/promptu/service";
import { hasFooter } from "../../src/promptu/text";
import { RestoreOriginal } from "./promptu";
import { MemoryPanel, PromptuCard, RailEntry, UsageCard, weekMarked, usageSummary, useUsageNow } from "./rail";
import type { Usage } from "../../src/usage";
import type { MemoryPass } from "../../src/memoryPass";
import { usageLevel } from "../../src/usage";
import type { Mention, MentionInfo, OutboxInput, OutboxRow } from "../../src/wire/outbox";
import { BTW_RE, dropMention, editorKey, editorRowKey, imageRowKey, imageSizeOfBase64, mentionsIn, outbox, restoreMention, terminalKey, terminalRowKey } from "../../src/wire/outbox";
import { OutboxPanel, carriedTotal, outboxSummary } from "./outbox";

const post = (m: unknown) => vscodeApi.postMessage(m);

/** The waves' pauses (26), and how long a send waits for its cards: a cards call took 3.8 s live. */
export const GHOST_MS = 300;
export const CARDS_MS = 2000;
const HOLD_MS = 4500;
/** A draft this short sends at once: the owner's most-sent replies are one word (14). */
const HOLD_MIN_WORDS = 6;

interface Props {
  sid: string;
  busy: boolean;
  /** A card waits on the owner: a message sent now goes in after its answer (55). */
  waiting: boolean;
  slashCommands: string[];
  placeholder: string;
  mentions: { q: string; items: MentionItem[] } | null;
  prompts: PastPrompt[];
  library: LibraryEntry[];
  /** The Haiku assistant runs (a setting). */
  assistant: boolean;
  /** This window runs the chat and it has a conversation: a side question can be asked (57). */
  canAsk: boolean;
  /** The editor's open file or selection (60). */
  editor: EditorChip | null;
  chips: Chip[];
  /** The rail on the chat's left edge, which the 📚, 💡, 💬, Memory and Promptu go into (94); null while it is not there. */
  rail: HTMLElement | null;
  /** Promptu's card: found or not, its switches, the patterns (95); null before the host says. */
  promptu: PromptuState | null;
  /** The chat has no message of the owner's yet: a task start (96). */
  taskStart: boolean;
  /** The Claude plan's usage, the window's newest reading (99); null: none yet. */
  usage: Usage | null;
  /** The periodic memory pass: last date and whether it is due (98); null: not set up. */
  memoryPass: MemoryPass | null;
  /** This chat's Promptu run while one is under way (its dialog shows, or in Quick mode only the icon turns). */
  promptuView: PromptuView | null;
  /** What the settings menu shows and changes (settings.tsx, EMB-164): the chat's state; `ours`: this window runs it. */
  settings: { state: ChatState; ours: boolean; login?: LoginView | null };
  /** The page's own commands — /copy, /export, /rewind (history.tsx), /mcp, /remote-control (settings.tsx) — answered here: true when taken. */
  onCommand: (text: string) => boolean;
  onSend: (text: string, opts: SendOpts) => void;
  onChip: (chip: Chip) => void;
}

export interface SendOpts {
  images?: Attachment[];
  /** The long pastes the text still holds, for the CLI to mark (56). */
  pastes?: string[];
  /** The editor's file or selection (60). */
  editor?: EditorItem;
  /** Terminals whose output goes with it, by name (58). */
  terminals?: TerminalRef[];
}

export type EditorChip = EditorItem & { label: string };

/** Which file or selection a chat sent last: the same one does not go again until it changes (Claude Code's rule). */
const editorSent: Record<string, string> = {};
const MENTION_ASK_MS = 250;
const OFF_TIP = "Off: it does not go with this message, and is dropped when the message goes. Outgoing, on the rail, turns it back on.";

type Pop = { kind: "at" | "slash"; start: number; q: string; items: MentionItem[]; on: number };
/** What a rail entry opens beside the rail. */
type RailKind = "promptu" | "memory" | "usage" | "limits" | "settings" | "outbox";
type Image = Attachment & { id: number; width?: number; height?: number };

/** A pasted image file as base64. */
const readImage = (f: File) =>
  new Promise<Attachment>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ mediaType: f.type, data: String(r.result).replace(/^data:[^,]*,/, "") });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
let imageIds = 0;
type Ghost = { base: string; completion: string; src: "local" | "haiku" };
type Undo = { before: string; after: string; cardId?: string };

type Saved = { drafts?: Record<string, string> };

/** Unsent text survives the webview being hidden and the chat being switched, per chat. */
function saveDraft(sid: string, text: string): void {
  const st = (vscodeApi.getState() as Saved | undefined) ?? {};
  const drafts = { ...(st.drafts ?? {}) };
  if (text) drafts[sid] = text;
  else delete drafts[sid];
  vscodeApi.setState({ ...st, drafts });
  tellHost(sid, text);
}

/**
 * And the host hears it a moment after the last key (63): VS Code keeps a
 * sidebar's page state across a reload but no editor tab's, so the host's
 * note of the window's chats carries it back.
 */
const told: Record<string, string> = {};
const telling: Record<string, number> = {};
function tellHost(sid: string, text: string): void {
  clearTimeout(telling[sid]);
  if ((told[sid] ?? "") === text) return;
  telling[sid] = window.setTimeout(() => {
    told[sid] = text;
    vscodeApi.postMessage({ t: "typed", sid, text });
  }, 300);
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * What a terminal chip tells before it goes (58, review r4 L2): VS Code lets
 * no extension read a terminal, so its text is selected and copied — the
 * clipboard holds it for a moment, and only text on the clipboard comes
 * back.
 */
const terminalTip = (t: TerminalRef) =>
  `${t.name}${t.pid !== undefined ? ` (pid ${t.pid})` : ""}: its last 100 lines go with the message, read when it goes.\n` +
  "Read by selecting the terminal's text and copying it: the clipboard is used for a moment, then its text put back — an image or anything else on the clipboard that is not text is lost.";

/**
 * Text the host gives back to a chat's draft (a held message not sent, a
 * start the desk refused). Kept here until that chat's composer takes it:
 * it may not be mounted, or not listening yet, when the message lands.
 */
const returned: Record<string, string> = {};
/** The owner's own unsent draft from before a reload (63): it fills an empty draft only, so a sidebar that kept it holds it once. */
const typedBack: Record<string, string> = {};
export function returnToDraft(sid: string, text: string, typed = false): void {
  // The host's copy is that text: a Send before the next telling still tells it gone.
  if (typed) typedBack[sid] = told[sid] = text;
  else returned[sid] = returned[sid] ? `${returned[sid]}\n\n${text}` : text;
  window.dispatchEvent(new CustomEvent("embarch-draft", { detail: sid }));
}

/**
 * Promptu's per-chat memory on this page (95, 96): the pattern forced on the
 * card for the next prompt, whether this task start already had its pass —
 * run, failed or skipped, the next Enter sends — and a run's result waiting
 * for the chat's composer, which may not be mounted when it lands.
 */
const forcedPattern: Record<string, string> = {};
const passed: Record<string, boolean> = {};
const landed: Record<string, PromptuResult> = {};
export function promptuLanded(r: PromptuResult): void {
  landed[r.sid] = r;
  window.dispatchEvent(new CustomEvent("embarch-promptu", { detail: r.sid }));
}

/** The original prompt of a rewritten run, or one line why not: the card's restore action (EMB-197). */
export function promptuOriginal(m: { sid: string; text?: string; error?: string }): void {
  window.dispatchEvent(new CustomEvent("embarch-promptu-original", { detail: m }));
}

/**
 * The owner is typing (decision 55), by Claude Code's own rule: the draft
 * changed under the owner's hands in the last 1.5 s and is not blank, so
 * sending or clearing it ends that at once; here leaving the input ends it
 * too. A card that comes meanwhile waits, quiet, until it ends (cards.tsx).
 */
export const TYPING_MS = 1500;
let typingNow = false;
export const ownerTyping = () => typingNow;
function setTyping(v: boolean): void {
  if (v === typingNow) return;
  typingNow = v;
  window.dispatchEvent(new Event("embarch-typing"));
}

export function Composer(p: Props) {
  const { sid, busy, slashCommands, placeholder, mentions, library, chips, onChip } = p;
  const promptuBusy = !!p.promptuView;
  const [text, setTextState] = useState(() => (vscodeApi.getState() as Saved | undefined)?.drafts?.[sid] ?? "");
  const [pop, setPop] = useState<Pop | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [atEnd, setAtEnd] = useState(true);
  const [cards, setCards] = useState<{ judged: string; list: Card[] }>({ judged: "", list: [] });
  const [used, setUsed] = useState<string[]>([]);
  const [menu, setMenu] = useState<null | "bulb" | "library">(null);
  /** What the rail has open beside it: Promptu's card, the Memory menu, the Usage card, the Limits menu or the settings menu (95, 98, 99, 109, EMB-164). */
  const [railPop, setRailPop] = useState<RailKind | null>(null);
  /** The time the Usage icon shows its reading at: drawn again as a window resets (review F14). */
  const usageNow = useUsageNow(p.usage);
  /** The settings gear's look: tinted in Plan and Ask, marked when a server or Remote Control failed (EMB-164). */
  const gear = settingsGear(p.settings.state);
  /** The Limits entry's look (109): lit while a continue is armed, its hover the wait's line, kept current while one waits. */
  const limitsNow = useNow(30_000, !!p.settings.state.limitWait);
  const limits = limitsLook(p.settings.state, limitsNow);
  /** The keys opened it: it holds the focus, and Esc gives the focus back to its entry (review F10). */
  const [popByKey, setPopByKey] = useState(false);
  const memBtn = useRef<HTMLButtonElement>(null);
  const promptuBtn = useRef<HTMLButtonElement>(null);
  const usageBtn = useRef<HTMLButtonElement>(null);
  const settingsBtn = useRef<HTMLButtonElement>(null);
  const limitsBtn = useRef<HTMLButtonElement>(null);
  const outboxBtn = useRef<HTMLButtonElement>(null);
  const [memory, setMemory] = useState<{ loading: boolean; data?: MemoryOut; error?: string }>({ loading: false });
  const [forced, setForced] = useState<string | null>(forcedPattern[sid] ?? null);
  /** The pass was asked for and the host has not shown its dialog yet. */
  const [asking, setAsking] = useState(false);
  const [preview, setPreview] = useState<Card | null>(null);
  const [holding, setHolding] = useState(false);
  /** Side-question mode (57): Enter asks aside. */
  const [asideMode, setAsideMode] = useState(false);
  const aside = asideMode && p.canAsk;
  const asideNow = useRef(aside);
  asideNow.current = aside;
  const [images, setImages] = useState<Image[]>([]);
  /** Terminals picked from the @ list (58). */
  const [terminals, setTerminals] = useState<TerminalRef[]>([]);
  const terminalsNow = useRef(terminals);
  terminalsNow.current = terminals;
  /** The editor chip whose × was clicked: kept out until the file or selection changes. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const dismissedNow = useRef(dismissed);
  dismissedNow.current = dismissed;
  // For a send the cards' answer makes, from a listener set up once.
  const imagesNow = useRef(images);
  imagesNow.current = images;
  const [off, setOff] = useState<string[]>([]);
  const offNow = useRef(off);
  offNow.current = off;
  const [dropped, setDropped] = useState<Mention[]>([]);
  const droppedNow = useRef(dropped);
  droppedNow.current = dropped;
  const [mentionFacts, setMentionFacts] = useState<Record<string, MentionInfo>>({});
  const mentionFactsNow = useRef(mentionFacts);
  mentionFactsNow.current = mentionFacts;
  const askedMentions = useRef(new Set<string>());
  /** One line about the last paste or send: what was stripped, a clipboard that held no usable image. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The draft holds Promptu's rewrite of the owner's prompt, so the card offers the original back (EMB-197): the prompt it landed, to tell when it was sent or cleared. */
  const [rewrite, setRewrite] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  /** The overlay's twin, out of sight: what each card's preview would take (86). */
  const measure = useRef<HTMLDivElement>(null);
  /** The field's height while the 💡 shows: its tallest preview's (86). */
  const held = useRef(0);
  /** Measures `held` again for the draft and cards on screen (86). */
  const measureNow = useRef<() => void>(() => {});
  const field = useRef<HTMLDivElement>(null);
  /** The open menu's keys (86). */
  const menuKeys = useRef<MenuKeys["current"]>(null);
  const bulbBtn = useRef<HTMLButtonElement>(null);
  const libBtn = useRef<HTMLButtonElement>(null);
  const mentionTimer = useRef<number>(0);
  const typingTimer = useRef<number>(0);
  const textRef = useRef(text);
  const props = useRef(p);
  props.current = p;
  const a = useRef({
    seq: 0,
    ghostReq: null as null | { seq: number; text: string },
    cardsReq: null as null | { seq: number; text: string },
    inflight: false,
    ghostTimer: 0,
    cardsTimer: 0,
    holdTimer: 0,
    hold: null as null | string,
    undo: [] as Undo[],
    /** Long pastes of this draft, newest last (56). */
    pastes: [] as string[],
  });

  const setText = (v: string) => {
    textRef.current = v;
    setTextState(v);
  };
  /**
   * Empties the draft, the DOM too: keys typed and Enter in one frame leave
   * the state where it was last rendered, and Preact then skips the render
   * that would have cleared the input.
   */
  const clearText = () => {
    setText("");
    if (ta.current) ta.current.value = "";
  };

  /** The owner changed the draft: typing for TYPING_MS more, or no longer once it is blank (55). */
  const typed = (v: string) => {
    clearTimeout(typingTimer.current);
    if (!v.trim()) return setTyping(false);
    setTyping(true);
    typingTimer.current = window.setTimeout(() => setTyping(false), TYPING_MS);
  };
  const doneTyping = () => {
    clearTimeout(typingTimer.current);
    setTyping(false);
  };

  /** The input as tall as its text, the preview it shows, or the 💡's tallest preview (86), up to 40 % of the window. */
  const fit = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    const want = Math.max(el.scrollHeight, overlay.current?.scrollHeight ?? 0, held.current);
    el.style.height = `${Math.min(want + 2, window.innerHeight * 0.4)}px`;
  };

  useEffect(() => {
    saveDraft(sid, text);
    fit();
  });

  useEffect(() => {
    if (mentions && pop?.kind === "at" && mentions.q === pop.q) setPop({ ...pop, items: mentions.items, on: 0 });
  }, [mentions]);

  // Text given back to this chat's draft goes first, the owner's newer draft after it.
  useEffect(() => {
    const take = () => {
      const was = typedBack[sid];
      delete typedBack[sid];
      const back = returned[sid];
      delete returned[sid];
      if (!back && !was) return;
      const cur = textRef.current.trim() ? textRef.current : (was ?? "");
      if (!back) return void (cur !== textRef.current && setText(cur));
      setText(cur.trim() ? `${back}\n\n${cur}` : back);
    };
    const on = (e: Event) => (e as CustomEvent<string>).detail === sid && take();
    take();
    window.addEventListener("embarch-draft", on);
    return () => window.removeEventListener("embarch-draft", on);
  }, [sid]);

  useEffect(
    () => () => {
      const s = a.current;
      clearTimeout(s.ghostTimer);
      clearTimeout(s.cardsTimer);
      clearTimeout(s.holdTimer);
      doneTyping();
    },
    [],
  );

  // A Promptu run of this chat's ended (96): its prompt into the draft, not
  // sent — Ctrl+Z puts the owner's own back — or one line and the draft as
  // it was. Either way this task start has had its pass: the next Enter sends.
  useEffect(() => {
    const take = () => {
      const r = landed[sid];
      if (!r) return;
      delete landed[sid];
      setAsking(false);
      passed[sid] = true;
      setRewrite(r.prompt && r.rewritten ? r.prompt : null);
      if (r.prompt) {
        edit(r.prompt);
        setNotice(`Promptu wrote this prompt${r.pattern ? ` (${r.pattern})` : ""}: read it, then Enter sends it — Ctrl+Z puts yours back.`);
        // The linker reads it as any draft (88): the cards after their pause.
        if (props.current.assistant) a.current.cardsTimer = window.setTimeout(() => askCards(r.prompt!), CARDS_MS);
        return;
      }
      if (r.fallback && !textRef.current.trim()) setText(r.fallback);
      // Back to the draft, whatever became of the pass (review F5): the chat was inert while it ran.
      window.setTimeout(() => focusAt(textRef.current.length));
      const instead = r.fallbackSent ? "the desk's starter went to Claude instead" : r.fallback ? "the desk's starter is in the draft" : null;
      setNotice(
        r.cancelled
          ? instead
            ? `Promptu skipped: ${instead}.`
            : "Promptu skipped: Enter sends your draft as it is."
          : `Promptu: ${r.error ?? "no prompt"} — ${instead ?? "your draft is as you typed it"}.`,
      );
    };
    const on = (e: Event) => (e as CustomEvent<string>).detail === sid && take();
    take();
    window.addEventListener("embarch-promptu", on);
    // The restore action's answer: the original replaces the draft, verbatim, as one undoable edit.
    const onOriginal = (e: Event) => {
      const m = (e as CustomEvent<{ sid: string; text?: string; error?: string }>).detail;
      if (m.sid !== sid) return;
      if (typeof m.text === "string") {
        edit(m.text);
        setRewrite(null);
        setNotice("Your original prompt is back in the draft — Ctrl+Z returns Promptu's.");
      } else setNotice(`Promptu: ${m.error ?? "the original could not be read"} — the draft is as it was.`);
    };
    window.addEventListener("embarch-promptu-original", onOriginal);
    return () => {
      window.removeEventListener("embarch-promptu", on);
      window.removeEventListener("embarch-promptu-original", onOriginal);
    };
  }, [sid]);

  // The host shows the dialog: the pass is its now. A host that never answers
  // leaves Enter sending again after a few seconds: Promptu never blocks it.
  useEffect(() => {
    if (promptuBusy) return setAsking(false);
    if (!asking) return;
    const t = window.setTimeout(() => setAsking(false), 8000);
    return () => clearTimeout(t);
  }, [promptuBusy, asking]);

  // A chat with no message yet, its claude not started, shows its settings,
  // the draft keeping the focus: the owner checks the model, effort and
  // Remote Control before the first message (EMB-164). `/mcp` opens them too.
  useEffect(() => {
    if (p.taskStart && p.settings.ours && p.settings.state.process !== "running") setRailPop("settings");
    const open = () => (setPopByKey(false), setRailPop("settings"));
    window.addEventListener(SETTINGS_EVENT, open);
    return () => window.removeEventListener(SETTINGS_EVENT, open);
  }, []);

  // The settings menu stands on the input's row, whatever its height: what is typed stays in sight (EMB-164).
  const root = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const el = root.current;
    if (railPop !== "settings" || !el) return;
    const measure = () => setLift(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [railPop]);

  // The 💡's or the 📚's menu opening closes what the rail has open: both sit over the input's corner.
  useEffect(() => {
    if (menu) setRailPop(null);
  }, [menu]);

  // What the rail has open closes on a click on the chat: anywhere outside the rail and what it opened.
  useEffect(() => {
    if (!railPop) return;
    const away = (e: MouseEvent) => {
      if (!(e.target instanceof Node && p.rail?.contains(e.target))) setRailPop(null);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [railPop, p.rail]);

  // ------------------------------------------------------------ the assistant's answers

  useEffect(() => {
    const on = (ev: MessageEvent<HostToChat>) => {
      const m = ev.data;
      const s = a.current;
      if (m.t === "focus") {
        ta.current?.focus();
        return;
      }
      if (m.t === "promptuMemory") {
        setMemory({ loading: false, data: m.data, error: m.error });
        return;
      }
      if (m.t === "mentionInfo") {
        setMentionFacts((cur) => {
          const next = { ...cur };
          for (const i of m.items) next[i.target] = i;
          return next;
        });
        return;
      }
      if (m.t === "insert") {
        // The editor chip already carries these lines (60): it wins, and they go once.
        const chip = props.current.editor;
        const u = m.unlessChip;
        if (u && chip?.kind === "selection" && chip.path === u.path && chip.startLine === u.startLine && chip.endLine === u.endLine && editorKey(chip) !== dismissedNow.current) {
          ta.current?.focus();
          return;
        }
        // At the caret — at the end when the input was never in use — spaced from the word before.
        const el = ta.current;
        if (!el) return;
        const cur = textRef.current;
        const [at, end] = el.selectionStart === 0 && el.selectionEnd === 0 ? [cur.length, cur.length] : [el.selectionStart, el.selectionEnd];
        const before = cur.slice(0, at);
        const pad = before && !/\s$/.test(before) ? " " : "";
        const next = before + pad + m.text + cur.slice(end);
        setText(next);
        focusAt(at + pad.length + m.text.length);
        return;
      }
      if (m.t === "ghost") {
        if (!s.ghostReq || m.seq !== s.ghostReq.seq) return;
        if (m.done) s.inflight = false;
        if (m.text) setGhost({ base: s.ghostReq.text, completion: m.text, src: "haiku" });
      } else if (m.t === "cards") {
        if (!s.cardsReq || m.seq !== s.cardsReq.seq) return;
        s.inflight = false;
        const judged = s.cardsReq.text;
        setCards({ judged, list: m.cards });
        if (s.hold !== null && s.hold === judged) {
          clearTimeout(s.holdTimer);
          if (m.cards.some((c) => applyEdit(judged, c.edit) !== null)) {
            // Something to look at before it goes: the 💡 opens, the next Enter sends as it is.
            s.hold = null;
            setHolding(false);
            setMenu("bulb");
          } else doSend(judged);
        }
      }
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);

  const cancelStale = () => {
    const s = a.current;
    if (s.inflight) {
      post({ t: "assistCancel" });
      s.inflight = false;
    }
  };

  const askGhost = (v: string) => {
    const s = a.current;
    s.ghostReq = { seq: ++s.seq, text: v };
    s.inflight = true;
    post({ t: "assist", kind: "ghost", text: v, seq: s.ghostReq.seq });
  };

  const askCards = (v: string) => {
    const s = a.current;
    s.cardsReq = { seq: ++s.seq, text: v };
    s.inflight = true;
    post({ t: "assist", kind: "cards", text: v, seq: s.cardsReq.seq });
  };

  /** The draft moved: the instant wave now, Haiku's after their pauses (26). */
  const changed = (v: string, end: boolean, prev: Ghost | null) => {
    const s = a.current;
    // A side question is not a draft for the conversation: the assistant leaves it be.
    const on = props.current.assistant && !asideNow.current;
    clearTimeout(s.ghostTimer);
    clearTimeout(s.cardsTimer);
    const command = /^\/\S*\s*$/.test(v);
    const cardsLater = () => {
      if (on && words(v) >= 3 && !command) s.cardsTimer = window.setTimeout(() => askCards(v), CARDS_MS);
    };
    // Typing through the ghost text already shown keeps it, and its call.
    if (prev && end && ghostRest(v, prev.base, prev.completion)) {
      cardsLater();
      return;
    }
    cancelStale();
    const local = end ? prefixMatch(props.current.prompts, v) : null;
    setGhost(local ? { base: v, completion: local, src: "local" } : null);
    if (on && end && !local && v.trim().length >= 2 && !command && !v.endsWith("\n")) s.ghostTimer = window.setTimeout(() => askGhost(v), GHOST_MS);
    cardsLater();
  };

  // ------------------------------------------------------------ the popup: @ and /

  const slashItems = (q: string): MentionItem[] => {
    const out: MentionItem[] = [];
    const seen = new Set<string>();
    for (const e of library) {
      const inv = invocation(e, slashCommands);
      if (!inv || !(inv.toLowerCase().includes(q) || e.name.toLowerCase().includes(q))) continue;
      seen.add(inv);
      out.push({ insert: inv, label: `/${inv}`, detail: e.category });
    }
    for (const c of slashCommands) {
      if (seen.has(c) || c === "btw" || !c.toLowerCase().includes(q)) continue;
      out.push({ insert: c, label: `/${c}` });
    }
    if ("btw".includes(q)) out.push({ insert: "btw", label: "/btw", detail: "a side question, not part of the conversation" });
    const starts = (it: MentionItem) => Number(!it.insert.toLowerCase().startsWith(q) && !it.insert.toLowerCase().includes(`:${q}`));
    return out.sort((x, y) => starts(x) - starts(y)).slice(0, 30);
  };

  const detect = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const at = /(^|\s)@([^\s@]*)$/.exec(before);
    if (at) {
      const q = at[2];
      const start = caret - q.length - 1;
      setPop((x) => ({ kind: "at", start, q, items: x?.kind === "at" ? x.items : [], on: 0 }));
      clearTimeout(mentionTimer.current);
      mentionTimer.current = window.setTimeout(() => post({ t: "mention", q }), 120);
      return;
    }
    const sl = /^\/(\S*)$/.exec(before);
    if (sl && (slashCommands.length || library.length)) {
      const items = slashItems(sl[1].toLowerCase());
      setPop(items.length ? { kind: "slash", start: 0, q: sl[1], items, on: 0 } : null);
      return;
    }
    setPop(null);
  };

  const focusAt = (pos: number) =>
    requestAnimationFrame(() => {
      const el = ta.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(pos, pos);
      setAtEnd(pos === el.value.length);
    });

  const choose = (it: MentionItem) => {
    if (!pop) return;
    const el = ta.current!;
    const caret = el.selectionStart;
    if (it.terminal) {
      // Not text: a chip, its output read when the message goes (58).
      const term = it.terminal;
      setTerminals((cur) => (cur.some((x) => terminalKey(x) === terminalKey(term)) ? cur : [...cur, term]));
      const next = text.slice(0, pop.start) + text.slice(caret);
      setText(next);
      typed(next);
      setPop(null);
      setGhost(null);
      focusAt(pop.start);
      return;
    }
    const ins = pop.kind === "at" ? `@${it.insert} ` : `/${it.insert} `;
    const next = text.slice(0, pop.start) + ins + text.slice(caret);
    setText(next);
    typed(next);
    setPop(null);
    setGhost(null);
    focusAt(pop.start + ins.length);
  };

  // ------------------------------------------------------------ edits: cards, ghost, library

  const live = useMemo(() => cards.list.filter((c) => !used.includes(c.id) && applyEdit(text, c.edit) !== null), [cards, used, text]);

  const edit = (after: string, undo: Omit<Undo, "before" | "after"> = {}, focus = true) => {
    const s = a.current;
    clearTimeout(s.ghostTimer);
    clearTimeout(s.cardsTimer);
    cancelStale();
    s.undo.push({ before: textRef.current, after, ...undo });
    setText(after);
    typed(after);
    setGhost(null);
    setPreview(null);
    if (focus) focusAt(after.length);
  };

  const applyCard = (c: Card) => {
    const after = applyEdit(textRef.current, c.edit);
    if (after === null) return;
    setUsed((u) => [...u, c.id]);
    // The owner has seen the cards: sending this does not wait for them again.
    setCards((x) => ({ ...x, judged: after }));
    setMenu(null);
    edit(after, { cardId: c.id });
  };

  const acceptGhost = (rest: string) => {
    const after = textRef.current + rest;
    edit(after);
    changed(after, true, null);
  };

  const pickEntry = (e: LibraryEntry) => {
    const inv = invocation(e, slashCommands) ?? e.name;
    const cur = textRef.current;
    const m = /^\/\S+[ \t]*/.exec(cur);
    const rest = (m ? cur.slice(m[0].length) : cur).replace(/^\s+/, "");
    const head = `/${inv} `;
    setMenu(null);
    a.current.undo.push({ before: cur, after: head + rest });
    setText(head + rest);
    typed(head + rest);
    setGhost(null);
    focusAt(head.length);
  };

  const undo = (e: KeyboardEvent): boolean => {
    const s = a.current;
    const top = s.undo[s.undo.length - 1];
    if (!top || textRef.current !== top.after) return false;
    e.preventDefault();
    s.undo.pop();
    if (top.cardId) setUsed((u) => u.filter((x) => x !== top.cardId));
    setText(top.before);
    typed(top.before);
    setGhost(null);
    focusAt(top.before.length);
    return true;
  };

  // ------------------------------------------------------------ sending

  const outboxInput = (t: string): OutboxInput => {
    const ed = props.current.editor;
    const key = ed ? editorKey(ed) : null;
    return {
      text: t,
      aside: asideNow.current,
      ours: props.current.settings.ours,
      images: imagesNow.current,
      terminals: terminalsNow.current,
      editor: ed,
      editorOff: key !== null && key === dismissedNow.current,
      editorSent: key !== null && editorSent[sid] === key,
      mentions: mentionFactsNow.current,
      dropped: droppedNow.current,
      off: offNow.current,
      pastes: a.current.pastes,
    };
  };

  const doSend = (t: string) => {
    const s = a.current;
    clearTimeout(s.ghostTimer);
    clearTimeout(s.cardsTimer);
    clearTimeout(s.holdTimer);
    cancelStale();
    s.hold = null;
    setHolding(false);
    const opts: SendOpts = {};
    const going = new Set(outbox(outboxInput(t)).rows.filter((r) => r.status === "goes").map((r) => r.key));
    const pictures = imagesNow.current.filter((im) => going.has(imageRowKey(im)));
    if (pictures.length) opts.images = pictures.map(({ mediaType, data }) => ({ mediaType, data }));
    const marked = pastesIn(t, s.pastes);
    if (marked.length) opts.pastes = marked;
    // A slash command goes as it is: the CLI reads it from the text. Its
    // terminal chips wait for the next message.
    const slash = t.startsWith("/");
    const terms = terminalsNow.current.filter((x) => going.has(terminalRowKey(x)));
    if (terms.length) opts.terminals = terms;
    if (!slash) setTerminals([]);
    const ed = props.current.editor;
    if (ed && going.has(editorRowKey(ed))) {
      const { label: _label, ...item } = ed;
      opts.editor = item;
      editorSent[sid] = editorKey(ed);
    }
    props.current.onSend(t, opts);
    s.undo = [];
    s.pastes = [];
    setImages([]);
    setOff((cur) => (slash ? cur.filter((k) => k.startsWith("t:")) : []));
    setDropped([]);
    setNotice(null);
    setRewrite(null);
    clearText();
    doneTyping();
    setPop(null);
    setGhost(null);
    setPreview(null);
    setMenu(null);
    setCards({ judged: "", list: [] });
    setUsed([]);
    // The settings were checked before the message: it closes them (EMB-164).
    setRailPop((x) => (x === "settings" ? null : x));
  };

  /** A draft held for its cards (26) is not sent after all: written again, taken aside by the 💬, or asked aside. */
  const endHold = () => {
    const s = a.current;
    clearTimeout(s.holdTimer);
    s.hold = null;
    setHolding(false);
  };

  /** The text went, but not to the conversation: the draft clears, what goes with a message (images, pastes, chips) stays for the next. */
  const taken = () => {
    a.current.undo = [];
    clearText();
    doneTyping();
    setPop(null);
    setGhost(null);
    setNotice(null);
    setRewrite(null);
  };

  /** `/btw <question>` (57): asked beside the chat; the draft clears, images and pastes stay for the next message. */
  const askAside = (q: string) => {
    if (!q) return setNotice("/btw takes a question: /btw which port did it pick?");
    if (!props.current.canAsk) return setNotice("A side question needs a conversation this window runs: send it a message first.");
    endHold();
    post({ t: "btw", question: q });
    taken();
  };

  /**
   * Promptu's pass on the draft (96): the host runs it and shows its dialog;
   * the draft stays as it is until the prompt comes back. A pattern forced
   * on the card goes with it, once.
   */
  const startPass = (t: string, pattern: string | null) => {
    const s = a.current;
    clearTimeout(s.ghostTimer);
    clearTimeout(s.cardsTimer);
    cancelStale();
    endHold();
    setGhost(null);
    setPreview(null);
    setMenu(null);
    setRailPop(null);
    setNotice(null);
    setRewrite(null);
    doneTyping();
    delete forcedPattern[sid];
    setForced(null);
    setAsking(true);
    post({ t: "promptu", op: "prep", text: t, pattern });
  };

  const send = () => {
    // The DOM, not the last render: keys typed and Enter in one frame would
    // otherwise send the text from before them.
    const t = (ta.current?.value ?? text).trim();
    if (!outbox(outboxInput(t)).sendable) return;
    // What shows nothing comes out first, and the owner looks again (Claude Code's rule).
    const clean = stripInvisible(t);
    if (clean.removed) {
      setText(clean.text);
      setNotice(strippedNotice(clean.removed, "review"));
      focusAt(clean.text.length);
      return;
    }
    const btw = BTW_RE.exec(t);
    if (btw) return askAside((btw[1] ?? "").trim());
    if (aside) return askAside(t);
    // Answered by the page, as /btw is: nothing goes, and what goes with a
    // message — a screenshot, a paste, the chips — stays for the next (56).
    if (t.startsWith("/") && props.current.onCommand(t)) return taken();
    // A task start with Promptu on: the pass, not a send (96).
    if (lit) return startPass(t, forced);
    // A pass already asked for: its dialog is on the way, and this Enter is not a send.
    if (asking || promptuBusy) return;
    const s = a.current;
    if (s.hold !== null || !t) return doSend(t);
    // Just before send, the cards judge the whole prompt (26) — unless they already have.
    if (props.current.assistant && words(t) >= HOLD_MIN_WORDS && !t.startsWith("/") && cards.judged.trim() !== t) {
      s.hold = t;
      setHolding(true);
      clearTimeout(s.cardsTimer);
      if (!(s.inflight && s.cardsReq?.text.trim() === t)) {
        cancelStale();
        askCards(t);
      }
      s.holdTimer = window.setTimeout(() => s.hold !== null && doSend(s.hold), HOLD_MS);
      return;
    }
    doSend(t);
  };

  // ------------------------------------------------------------ pasting

  const addImages = async (files: File[]) => {
    const read = await Promise.all(files.map((f) => readImage(f).catch(() => null)));
    const ok = read.filter((x): x is Attachment => x !== null).map((x) => ({ ...x, id: ++imageIds, ...(imageSizeOfBase64(x.data) ?? {}) }));
    if (ok.length) setImages((cur) => [...cur, ...ok]);
  };

  /** Text in at the caret as if typed, so undo and the input handler see it. */
  const insertText = (t: string) => {
    const el = ta.current;
    if (!el) return;
    el.focus();
    if (document.execCommand("insertText", false, t)) return;
    el.setRangeText(t, el.selectionStart, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const onPaste = (e: ClipboardEvent) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files: File[] = [];
    let sawImage = false;
    for (const it of Array.from(dt.items)) {
      if (!it.type.startsWith("image/")) continue;
      sawImage = true;
      const f = it.getAsFile();
      if (f && IMAGE_TYPES.includes(f.type)) files.push(f);
    }
    if (files.length) {
      e.preventDefault();
      void addImages(files);
      return;
    }
    const plain = dt.getData("text/plain");
    // WSL2/WSLg's clipboard bridge can hand a screenshot over as raw bytes in
    // text/plain: never into the draft (Claude Code's fix, its changelog 2.1.2xx).
    if ((sawImage && !plain) || (plain && looksBinary(plain))) {
      e.preventDefault();
      setNotice("The clipboard held an image that did not come through as one: nothing pasted");
      return;
    }
    if (!plain) return;
    const norm = plain.replace(/\r\n?/g, "\n");
    const clean = norm.length > 50000 ? { text: norm, removed: 0 } : stripInvisible(norm);
    const mark = pasteToMark(clean.text);
    if (mark) a.current.pastes = rememberPaste(a.current.pastes, mark);
    if (clean.removed) {
      e.preventDefault();
      insertText(clean.text);
      setNotice(strippedNotice(clean.removed, "pasted"));
    }
  };

  const onKey = (e: KeyboardEvent) => {
    // An Esc a panel took first (the footer's pills, the ↶ menu) closed that panel, and is spent.
    if (e.key === "Escape" && e.defaultPrevented) return;
    if (pop && pop.items.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = pop.items.length;
        setPop({ ...pop, on: (pop.on + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        choose(pop.items[pop.on]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setPop(null);
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && undo(e)) return;
    // While a menu shows, Tab never takes the focus out of the input (86): a
    // row the keys focused took it already (menus.tsx); else it takes the
    // ghost text, as it did with no preview showing, or does nothing.
    if (e.key === "Tab" && menuShown) {
      e.preventDefault();
      if (!e.shiftKey && ghostNow) acceptGhost(ghostNow);
      return;
    }
    if (e.key === "Tab" && !e.shiftKey && shown) {
      e.preventDefault();
      acceptGhost(shown);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
      return;
    }
    if (e.key === "Escape") {
      if (railPop) setRailPop(null);
      else if (menu) setMenu(null);
      // Leaving the mode never stops Claude: that is the next Esc.
      else if (aside) setAsideMode(false);
      else if (shown) setGhost(null);
      else if (busy) post({ t: "interrupt" });
    }
  };

  /**
   * The 💬: into side-question mode and out, the draft kept, the input
   * focused. A draft held for its cards (26) becomes the side question: the
   * hold is off, so it goes once, aside, on the next Enter — as a mode
   * change in Claude Code's input keeps the text and sends nothing.
   */
  const toggleAside = () => {
    const on = !aside;
    setAsideMode(on);
    if (on) {
      // Haiku's waves are for messages to the conversation.
      clearTimeout(a.current.ghostTimer);
      clearTimeout(a.current.cardsTimer);
      cancelStale();
      endHold();
      setGhost(null);
      if (menu === "bulb") setMenu(null);
    }
    ta.current?.focus();
  };

  /** Promptu is here and on (95). */
  const promptuOn = !!p.promptu?.available && !!p.promptu?.enabled;
  /**
   * The Promptu icon lights when the next Enter runs the pass (95): at a task
   * start — this chat's first prompt — or with a pattern forced for the next
   * prompt; never for a command, a side question, or a draft that already
   * went through it (its footer).
   */
  const draftT = text.trim();
  const lit =
    promptuOn && !aside && !promptuBusy && !asking && !!draftT && !draftT.startsWith("/") && !hasFooter(text) && (forced !== null || (p.taskStart && !passed[sid]));

  /** The ghost text the draft shows, or would but for a card's preview. */
  const ghostNow = ghost && atEnd && !pop ? ghostRest(text, ghost.base, ghost.completion) : null;
  const shown = preview ? null : ghostNow;
  const edKey = useMemo(() => (p.editor ? editorKey(p.editor) : null), [p.editor]);
  const edChip = p.editor && edKey !== dismissed ? p.editor : null;
  const edSent = edKey !== null && editorSent[sid] === edKey;
  const after = preview ? applyEdit(text, preview.edit) : null;
  const ob = outbox(outboxInput(text));
  const carried = p.settings.state.context ? carriedTotal(p.settings.state.context) : null;

  const askMentions = (targets: string[]) => {
    if (!targets.length) return;
    for (const t of targets) askedMentions.current.add(t);
    post({ t: "mentionInfo", targets });
  };
  useEffect(() => {
    const fresh = mentionsIn(text)
      .map((m) => m.target)
      .filter((t) => !askedMentions.current.has(t));
    if (!fresh.length) return;
    const timer = window.setTimeout(() => askMentions(fresh), MENTION_ASK_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const toggleOutbox = (row: OutboxRow) => {
    if (row.kind === "mention" && row.mention) {
      const m = row.mention;
      if (row.on) {
        setDropped((cur) => [...cur.filter((x) => x.target !== m.target), m]);
        edit(dropMention(textRef.current, m.raw), {}, false);
      } else {
        setDropped((cur) => cur.filter((x) => x.target !== m.target));
        edit(restoreMention(textRef.current, m.raw), {}, false);
      }
      return;
    }
    if (row.kind === "selection" || row.kind === "file") {
      setDismissed(row.on ? edKey : null);
      return;
    }
    setOff((cur) => (cur.includes(row.key) ? cur.filter((k) => k !== row.key) : [...cur, row.key]));
  };

  const bulbGroups: Array<MenuGroup<Card>> = CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    items: live
      .filter((x) => x.category === c.id)
      .map((x) => ({ key: x.id, label: x.title, detail: x.why, value: x })),
  })).filter((g) => g.items.length);

  const libGroups: Array<MenuGroup<LibraryEntry>> = byCategory(library).map((g) => ({
    id: g.category,
    label: g.category,
    items: g.entries.map((e) => {
      const inv = invocation(e, slashCommands);
      return {
        key: `${e.source}:${e.name}`,
        label: `/${e.name}`,
        detail: e.description,
        title: inv ? `${e.description ?? ""}\n\n/${inv}` : "This session does not know it: install the embarch-chat plugin in Claude Code.",
        disabled: !inv,
        value: e,
      };
    }),
  }));

  // A menu is open only while it shows: one whose cards stopped applying to
  // the draft closes, rather than stay open unseen to take the next Esc —
  // Stop's — or to open again by itself on the next cards (38).
  const menuShown = menu === "bulb" ? bulbGroups.length > 0 : menu === "library" ? libGroups.length > 0 : false;
  useEffect(() => {
    if (!menu || menuShown) return;
    setMenu(null);
    setPreview(null);
  }, [menu, menuShown]);

  // The 💡's preview grows the draft, and the menu sits on the composer's top
  // edge: a row under a still pointer would move away, its preview end, the
  // draft shrink and the row come back, over and over. So the field is laid
  // out once, as IntelliSense's widget is: when the 💡 opens, or its cards or
  // the draft change while it shows, each card's preview is measured, and the
  // field holds the tallest — the draft as it shows too — until it closes (86).
  // A field of another width wraps each preview anew, so while the 💡 shows a
  // change of the field's width — the panel or the window resized — measures
  // again.
  const bulbShown = menu === "bulb" && menuShown;
  useLayoutEffect(() => {
    held.current = 0;
    measureNow.current = () => {};
    const m = measure.current;
    if (!bulbShown || !m) return;
    const height = (parts: DiffPart[]) => {
      m.replaceChildren(
        ...parts.map((d) => {
          const span = document.createElement("span");
          span.className = d.t;
          span.textContent = d.s;
          return span;
        }),
        "\u200b",
      );
      return m.scrollHeight;
    };
    const run = () => {
      let h = height([{ t: "same", s: text }, ...(ghostNow ? [{ t: "add" as const, s: ghostNow }] : [])]);
      for (const c of live) {
        const next = applyEdit(text, c.edit);
        if (next !== null) h = Math.max(h, height(wordDiff(text, next)));
      }
      m.replaceChildren();
      held.current = h;
    };
    measureNow.current = run;
    run();
  }, [bulbShown, text, live, ghostNow, promptuOn]);
  useEffect(() => {
    const f = field.current;
    if (!bulbShown || !f || typeof ResizeObserver === "undefined") return;
    let width = f.clientWidth;
    const ro = new ResizeObserver(() => {
      // Its height moves with the input's own: only a new width wraps the previews anew.
      if (f.clientWidth === width) return;
      width = f.clientWidth;
      measureNow.current();
      fit();
    });
    ro.observe(f);
    return () => ro.disconnect();
  }, [bulbShown]);

  /** ↑/↓, Home and End move between the rail's entries, as in a toolbar (review F9). */
  const railKeys = (e: KeyboardEvent) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    const btns = Array.from(p.rail?.querySelectorAll<HTMLButtonElement>(".rail-col .rail-entry:not(:disabled)") ?? []);
    const at = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || !btns.length) return;
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? btns.length - 1 : (at + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length;
    btns[to].focus();
  };

  /** The Memory menu's data, read again each time it opens (98). */
  const loadMemory = () => {
    setMemory((m) => ({ ...m, loading: true, error: undefined }));
    post({ t: "promptuMemory" });
  };
  /**
   * Every entry that opens something beside the rail works one way (the
   * owner's call, 2026-11-29): a click opens it and it stays, whatever the
   * pointer does; a click on the same entry closes it, on another entry
   * switches to that one. A click on the chat or Esc closes it too.
   */
  const toggleRail = (kind: RailKind, byKey: boolean) => {
    setMenu(null);
    if (railPop === kind) {
      setRailPop(null);
      setPopByKey(false);
      return;
    }
    setPopByKey(byKey);
    setRailPop(kind);
    if (kind === "memory") loadMemory();
    if (kind === "outbox") post({ t: "refreshContext" });
    if (kind === "outbox") askMentions([...new Set([...mentionsIn(textRef.current).map((m) => m.target), ...droppedNow.current.map((m) => m.target)])]);
  };
  /** An entry that opens nothing beside the rail (the 💬) still closes what is open there, as another entry's click does. */
  const closeRail = () => {
    setRailPop(null);
    setPopByKey(false);
  };
  /** Esc in a pop: closed, the focus back on the entry that opened it when the keys did, else in the draft. */
  const closePop = () => {
    const back = popByKey ? (railPop === "memory" ? memBtn.current : railPop === "usage" ? usageBtn.current : railPop === "settings" ? settingsBtn.current : railPop === "limits" ? limitsBtn.current : railPop === "outbox" ? outboxBtn.current : promptuBtn.current) : ta.current;
    setRailPop(null);
    setPopByKey(false);
    back?.focus();
  };

  /**
   * While a menu shows, ↑/↓ — and once they focused a row ←/→, Enter and
   * Tab — are its keys before the input's (86): after the @ and / list's, which owns
   * them while it shows. From the input or the composer's buttons, where the
   * focus is after a click on the 💡 or 📚.
   */
  const menuFirst = (e: KeyboardEvent) => {
    if (!menuShown || !menuKeys.current || (pop && pop.items.length)) return;
    if (!(e.target === ta.current || e.target instanceof HTMLButtonElement)) return;
    if (menuKeys.current(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <div
      class="composer"
      ref={root}
      onKeyDownCapture={menuFirst}
      onFocusOut={(e) => {
        // Leaving the input, not moving within it (the 💡, a chip), ends the typing (55).
        const to = e.relatedTarget;
        if (!(to instanceof Node && (e.currentTarget as HTMLElement).contains(to))) doneTyping();
      }}
    >
      {chips.length > 0 && !busy && (
        <div class="chips">
          {chips.map((c) => (
            <button key={`${c.source}:${c.text}`} class={`chip ${c.source}`} title={c.source === "cli" ? "Claude Code's own guess — sends it" : "Sends it"} onClick={() => onChip(c)}>
              {c.text}
            </button>
          ))}
        </div>
      )}
      {pop && pop.items.length > 0 && (
        <div class="popup">
          {pop.items.map((it, i) => (
            <div key={it.terminal ? `t:${terminalKey(it.terminal)}` : it.insert} class={i === pop.on ? "on" : ""} onMouseDown={(e) => (e.preventDefault(), choose(it))}>
              {it.label}
              {it.detail && <span class="detail">{it.detail}</span>}
            </div>
          ))}
        </div>
      )}
      {menu === "bulb" && bulbGroups.length > 0 && (
        <CategoryMenu kind="bulb" groups={bulbGroups} anchor={bulbBtn.current} keys={menuKeys} onPick={applyCard} onHover={(c) => setPreview(c)} onClose={() => (setMenu(null), setPreview(null))} />
      )}
      {menu === "library" && libGroups.length > 0 && <CategoryMenu kind="library" groups={libGroups} anchor={libBtn.current} keys={menuKeys} onPick={pickEntry} onClose={() => setMenu(null)} />}
      {aside && (
        <div class="aside-tag" title="Enter asks Claude aside: the answer shows above, and neither joins the conversation. Esc or 💬 leaves, the draft kept.">
          💬 Side question <span class="muted">· answered beside the chat · Esc leaves</span>
        </div>
      )}
      {notice && <div class="paste-notice muted">{notice}</div>}
      {rewrite !== null && text.trim() !== "" && <RestoreOriginal onRestore={() => post({ t: "promptu", op: "original" })} />}
      {(images.length > 0 || edChip || terminals.length > 0) && (
        <div class="attachments">
          {terminals.map((term) => (
            <span key={`t:${terminalKey(term)}`} class={`ctx-chip ${off.includes(terminalRowKey(term)) ? "off" : ""}`} title={off.includes(terminalRowKey(term)) ? `${OFF_TIP}\n\n${terminalTip(term)}` : terminalTip(term)}>
              <span class="ctx-kind">Terminal</span>
              <span class="ctx-label">{term.name}</span>
              <button class="icon remove" title="Don't send it" onClick={() => setTerminals((cur) => cur.filter((x) => terminalKey(x) !== terminalKey(term)))}>
                ×
              </button>
            </span>
          ))}
          {edChip && (
            <span
              class={`ctx-chip ${edSent ? "sent" : ""}`}
              title={edSent ? `${edChip.path}\nSent with an earlier message: not sent again until it changes` : `${edChip.path}\nGoes with the message — × keeps it out (embarchChat.attachOpenFile, attachSelection)`}
            >
              <span class="ctx-kind">{edChip.kind === "selection" ? "Selection" : "File"}</span>
              <span class="ctx-label">{edChip.label}</span>
              <button class="icon remove" title="Don't send it" onClick={() => setDismissed(edKey)}>
                ×
              </button>
            </span>
          )}
          {images.map((im) => (
            <span key={im.id} class={`thumb ${off.includes(imageRowKey(im)) ? "off" : ""}`} title={off.includes(imageRowKey(im)) ? `${im.mediaType} — ${OFF_TIP}` : `${im.mediaType} — goes with the message`}>
              <img src={`data:${im.mediaType};base64,${im.data}`} alt="pasted image" />
              <button class="icon remove" title="Remove" onClick={() => setImages((cur) => cur.filter((x) => x.id !== im.id))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div class="bar">
      <div class="field" ref={field}>
        <div class="overlay" ref={overlay} aria-hidden="true">
          {after !== null ? (
            wordDiff(text, after).map((d, i) => (
              <span key={i} class={d.t}>
                {d.s}
              </span>
            ))
          ) : (
            <>
              <span class="mirror">{text}</span>
              {shown && <span class="ghost">{shown}</span>}
            </>
          )}
          {"​"}
        </div>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          class={`${after !== null ? "previewing" : ""} ${aside ? "aside" : ""}`}
          placeholder={aside ? "Ask aside — Claude keeps working" : placeholder}
          onInput={(e) => {
            const el = e.target as HTMLTextAreaElement;
            const v = el.value;
            const end = el.selectionStart === v.length && el.selectionEnd === v.length;
            // Writing again: the held send is off.
            if (a.current.hold !== null) endHold();
            setText(v);
            typed(v);
            setAtEnd(end);
            setPreview(null);
            setNotice(null);
            detect(v, el.selectionStart);
            changed(v, end, ghost);
          }}
          onKeyDown={onKey}
          onPaste={onPaste}
          onKeyUp={(e) => {
            const el = e.currentTarget as HTMLTextAreaElement;
            setAtEnd(el.selectionStart === el.value.length);
          }}
          onClick={(e) => {
            const el = e.currentTarget as HTMLTextAreaElement;
            setAtEnd(el.selectionStart === el.value.length);
          }}
          onScroll={(e) => {
            if (overlay.current) overlay.current.scrollTop = (e.currentTarget as HTMLTextAreaElement).scrollTop;
          }}
          onBlur={() => setTimeout(() => setPop(null), 150)}
        />
        <div class="overlay measure" ref={measure} aria-hidden="true" />
      </div>
        {/* Stop and Send are icons on the box's right, in the same place. */}
        <span class="send">
          {busy && (
            <button class="icon-btn stop" title="Stop this turn (Esc); background tasks go on" aria-label="Stop" onClick={() => post({ t: "interrupt" })}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" />
              </svg>
            </button>
          )}
          <button
            class="primary icon-btn"
            disabled={!ob.sendable}
            onClick={send}
            aria-label={aside ? "Ask" : busy ? "Queue" : "Send"}
            title={aside ? "Ask aside (Enter): not added to the conversation" : p.waiting ? "Queued: Claude takes it after your answer to the card above" : busy ? "Queued: it waits above the input until Claude reads it, at its next step" : "Send (Enter)"}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </span>
      </div>
      {p.rail &&
        createPortal(
          <>
            <div class="rail-col" onKeyDown={railKeys}>
              <RailEntry
                icon="usage"
                label="Usage"
                cls={`usage ${usageLevel(p.usage, usageNow)}`}
                title={`Claude plan usage: ${usageSummary(p.usage, usageNow)} — click for its card`}
                ariaLabel={`Usage — ${usageSummary(p.usage, usageNow)}`}
                expanded={railPop === "usage"}
                btnRef={usageBtn}
                onClick={(byKey) => toggleRail("usage", byKey)}
              />
              <RailEntry
                icon="memory"
                label="Memory"
                cls={`memory ${p.memoryPass?.due ? "due" : ""}`}
                title={`Memory: what loads in this folder, by scope, domain and kind, with stale flags${p.memoryPass?.due ? "; a memory pass is due" : ""}`}
                ariaLabel={p.memoryPass?.due ? "Memory — a memory pass is due" : undefined}
                expanded={railPop === "memory"}
                btnRef={memBtn}
                onClick={(byKey) => toggleRail("memory", byKey)}
              />
              <RailEntry
                icon="promptu"
                label="Promptu"
                cls={`promptu ${weekMarked(p.promptu?.week) && promptuOn ? "waits" : ""}`}
                lit={lit}
                spin={asking || promptuBusy}
                // An indicator, not a switch (95): its name says whether the next Enter runs it (review F8).
                ariaLabel={lit ? "Promptu — runs on next Enter" : weekMarked(p.promptu?.week) && promptuOn ? "Promptu — the weekly pass needs a look" : "Promptu"}
                expanded={railPop === "promptu"}
                btnRef={promptuBtn}
                title={
                  !p.promptu?.available
                    ? "Promptu is not installed here"
                    : !p.promptu.enabled
                      ? "Promptu is off — click for its card"
                      : lit
                        ? `Enter runs Promptu on this prompt${forced ? ` as ${forced}` : ""}; the result comes back to the draft`
                        : "Promptu runs on the first prompt of a task; replies go as typed — click for its card"
                }
                onClick={(byKey) => toggleRail("promptu", byKey)}
              />
              <RailEntry icon="library" label="Library" cls="library" title="Library" btnRef={libBtn} disabled={!library.length} onClick={() => (setMenu(menu === "library" ? null : "library"), ta.current?.focus())} />
              <RailEntry
                icon="bulb"
                label="Suggestions"
                cls={`bulb ${holding ? "checking" : ""}`}
                btnRef={bulbBtn}
                lit={live.length > 0}
                count={live.length}
                spin={holding}
                disabled={!live.length}
                title={holding ? "Checking the draft before it goes — Enter sends now" : live.length ? `${live.length} suggestion${live.length > 1 ? "s" : ""} for this draft` : p.assistant ? "Suggestions for the draft show here after a pause" : "The assistant is off (embarchChat.assistant)"}
                onClick={() => (setMenu(menu === "bulb" ? null : "bulb"), ta.current?.focus())}
              />
              <RailEntry
                icon="aside"
                label="Side question"
                cls={`btw ${aside ? "on" : ""}`}
                pressed={aside}
                disabled={!p.canAsk}
                title={p.canAsk ? (aside ? "Side question mode: Enter asks aside — click or Esc to leave" : "Side question (/btw) — answered beside the chat, not added to it") : "Side questions need a conversation this window runs: send it a message first"}
                onClick={() => (closeRail(), toggleAside())}
              />
              <RailEntry
                icon="outbox"
                label="Outgoing"
                cls="outbox"
                lit={ob.going > 0}
                title={`Outgoing: what goes with the next message — ${outboxSummary(ob, carried)}`}
                ariaLabel={`Outgoing — ${outboxSummary(ob, carried)}`}
                expanded={railPop === "outbox"}
                btnRef={outboxBtn}
                onClick={(byKey) => toggleRail("outbox", byKey)}
              />
              <RailEntry
                icon="limits"
                label="Limits"
                cls={limits.cls}
                lit={limits.lit}
                title={limits.title}
                ariaLabel={limits.title}
                expanded={railPop === "limits"}
                btnRef={limitsBtn}
                onClick={(byKey) => toggleRail("limits", byKey)}
              />
              <RailEntry
                icon="settings"
                label={gear.label}
                cls={gear.cls}
                title={gear.title}
                ariaLabel={gear.title}
                expanded={railPop === "settings"}
                btnRef={settingsBtn}
                onClick={(byKey) => toggleRail("settings", byKey)}
              />
            </div>
            {railPop === "promptu" && p.promptu && (
              <PromptuCard
                state={p.promptu}
                lit={lit}
                forced={forced}
                onForce={(name) => {
                  if (name) forcedPattern[sid] = name;
                  else delete forcedPattern[sid];
                  setForced(name);
                }}
                focusIn={popByKey}
                onClose={closePop}
              />
            )}
            {railPop === "memory" && <MemoryPanel mem={memory} pass={p.memoryPass} onRefresh={loadMemory} focusIn={popByKey} onClose={closePop} />}
            {railPop === "usage" && <UsageCard usage={p.usage} focusIn={popByKey} onClose={closePop} />}
            {railPop === "outbox" && <OutboxPanel outbox={ob} state={p.settings.state} ours={p.settings.ours} promptu={lit} busy={busy} focusIn={popByKey} onClose={closePop} onToggle={toggleOutbox} />}
            {railPop === "limits" && <LimitsPanel state={p.settings.state} ours={p.settings.ours} focusIn={popByKey} onClose={closePop} />}
            {railPop === "settings" && <SettingsPanel state={p.settings.state} ours={p.settings.ours} login={p.settings.login} focusIn={popByKey} onClose={closePop} lift={lift} />}
          </>,
          p.rail,
        )}
    </div>
  );
}
