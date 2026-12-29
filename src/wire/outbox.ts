import type { EditorItem } from "../editorContext";
import type { TerminalRef } from "../../webview/shared/protocol";
import { ideBlock, pastesIn } from "./message";

export const TERMINAL_LINES = 100;
export const CHARS_PER_TOKEN = 3.5;
export const IMAGE_MAX_EDGE_PX = 2576;
export const IMAGE_MAX_PIXELS = 2576 * 1456;
export const IMAGE_PATCH_PX = 28;
export const IMAGE_MAX_TOKENS = 4784;
export const MENTION_LOOKUPS_MAX = 50;

const PASTE_WRAPPER = '<pasted_content id="0000">\n\n</pasted_content id="0000">';

export const LOCAL_COMMAND_RE = /^\/(rewind|copy|export)(?:\s+(.*))?$/;
export const MCP_COMMAND = "/mcp";
export const REMOTE_CONTROL_RE = /^\/remote-control(?:\s+(.+))?$/;
export const BTW_RE = /^\/btw(?:\s+([\s\S]*))?$/i;

export type OutboxKind = "selection" | "file" | "terminal" | "image" | "mention";
export type OutboxStatus = "goes" | "off" | "waits" | "sent";
export type DraftKind = "empty" | "message" | "command" | "page" | "aside";

export interface OutboxImage {
  id: number;
  mediaType: string;
  data: string;
  width?: number;
  height?: number;
}

export interface Mention {
  raw: string;
  target: string;
}

export type MentionInfo =
  | { target: string; kind: "text"; path: string; chars: number; lines: number | null; bytes: number; range?: [number, number] }
  | { target: string; kind: "image"; path: string; width: number; height: number }
  | { target: string; kind: "folder"; path: string; entries: number }
  | { target: string; kind: "binary"; path: string; bytes: number }
  | { target: string; kind: "missing" };

export interface OutboxInput {
  text: string;
  aside: boolean;
  ours: boolean;
  images: OutboxImage[];
  terminals: TerminalRef[];
  editor: (EditorItem & { label: string }) | null;
  editorOff: boolean;
  editorSent: boolean;
  mentions: Record<string, MentionInfo>;
  dropped: Mention[];
  off: string[];
  pastes: string[];
}

export interface OutboxRow {
  key: string;
  kind: OutboxKind;
  label: string;
  detail: string;
  tokens: number | null;
  on: boolean;
  status: OutboxStatus;
  title: string;
  mention?: Mention;
}

export interface Outbox {
  draft: DraftKind;
  rows: OutboxRow[];
  words: { tokens: number; pastes: number } | null;
  tokens: number;
  unknown: number;
  going: number;
  sendable: boolean;
}

export function charTokens(chars: number): number {
  return chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) : 0;
}

export function textTokens(text: string): number {
  return charTokens(text.length);
}

export function imageTokens(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return 0;
  const scale = Math.min(1, IMAGE_MAX_EDGE_PX / Math.max(width, height), Math.sqrt(IMAGE_MAX_PIXELS / (width * height)));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return Math.min(IMAGE_MAX_TOKENS, Math.ceil(w / IMAGE_PATCH_PX) * Math.ceil(h / IMAGE_PATCH_PX));
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const JPEG_STANDALONE_MARKERS = new Set([0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8]);

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (JPEG_STANDALONE_MARKERS.has(marker)) {
      i += 2;
      continue;
    }
    if (JPEG_SOF_MARKERS.has(marker)) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    i += 2 + u16be(b, i + 2);
  }
  return null;
}

function webpSize(b: Uint8Array): { width: number; height: number } | null {
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 " && b.length >= 30) return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (chunk === "VP8L" && b.length >= 25) {
    const [b0, b1, b2, b3] = [b[21], b[22], b[23], b[24]];
    return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
  }
  if (chunk === "VP8X" && b.length >= 30) return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  return null;
}

export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length >= 24 && PNG_SIGNATURE.every((x, i) => b[i] === x)) return { width: u32be(b, 16), height: u32be(b, 20) };
  if (b.length >= 10 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a")) return { width: u16le(b, 6), height: u16le(b, 8) };
  if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return webpSize(b);
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpegSize(b);
  return null;
}

export function imageSizeOfBase64(data: string): { width: number; height: number } | null {
  try {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return imageSize(bytes);
  } catch {
    return null;
  }
}

const MENTION_RE = /(^|\s)(@(?:"([^"\n]+)"|([^\s"@][^\s@]*)))/g;

export function mentionsIn(text: string): Mention[] {
  const seen = new Set<string>();
  const out: Mention[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const target = m[3] ?? m[4];
    if (!target || seen.has(target)) continue;
    seen.add(target);
    out.push({ raw: m[2], target });
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function dropMention(text: string, raw: string): string {
  const re = new RegExp(`(^|[ \\t\\n])${escapeRe(raw)}([ \\t]+|(?=\\n|$))`, "g");
  let prev: string;
  let next = text;
  do {
    prev = next;
    next = prev.replace(re, (_m, lead: string, trail: string) => (trail ? lead : ""));
  } while (next !== prev);
  return next;
}

export function restoreMention(text: string, raw: string): string {
  if (mentionsIn(text).some((m) => m.raw === raw)) return text;
  return text && !/\s$/.test(text) ? `${text} ${raw}` : `${text}${raw}`;
}

export const terminalKey = (t: TerminalRef) => (t.pid !== undefined ? `p${t.pid}` : `i${t.index}`);
export const editorKey = (e: EditorItem) => (e.kind === "file" ? `f:${e.path}` : `s:${e.path}:${e.startLine}-${e.endLine}:${e.text.length}:${e.text.slice(0, 64)}:${e.text.slice(-64)}`);
export const imageRowKey = (i: { id: number }) => `i:${i.id}`;
export const terminalRowKey = (t: TerminalRef) => `t:${terminalKey(t)}`;
export const editorRowKey = (e: EditorItem) => `e:${editorKey(e)}`;
export const mentionRowKey = (target: string) => `m:${target}`;

export function pageCommand(text: string, ours: boolean): boolean {
  const t = text.trim();
  if (LOCAL_COMMAND_RE.test(t)) return true;
  return ours && (t === MCP_COMMAND || REMOTE_CONTROL_RE.test(t));
}

export function draftKind(text: string, aside: boolean, ours: boolean): DraftKind {
  const t = text.trim();
  if (aside || BTW_RE.test(t)) return "aside";
  if (!t) return "empty";
  if (pageCommand(t, ours)) return "page";
  return t.startsWith("/") ? "command" : "message";
}

const lineCount = (t: string) => t.replace(/\n$/, "").split("\n").length;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const imageLabel = (mediaType: string, w?: number, h?: number) => `${mediaType.replace(/^image\//, "").toUpperCase()}${w && h ? ` ${w}×${h}` : ""}`;

const sizeText = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`);

function textDetail(info: Extract<MentionInfo, { kind: "text" }>): string {
  if (info.lines === null) return `${sizeText(info.bytes)}, counted by size`;
  if (!info.range) return plural(info.lines, "line");
  const [a, b] = info.range;
  const asked = `lines ${a}${b > a ? `–${b}` : ""}`;
  return info.lines < b - a + 1 ? `${asked}, ${info.lines} of them in the file` : asked;
}

function mentionRow(m: Mention, info: MentionInfo | undefined, on: boolean, status: OutboxStatus): OutboxRow | null {
  if (!info || info.kind === "missing") return null;
  const base = { key: mentionRowKey(m.target), kind: "mention" as const, label: m.target, on, status, mention: m };
  const read = "Claude Code reads it and adds it to the message when it goes";
  switch (info.kind) {
    case "text":
      return {
        ...base,
        detail: textDetail(info),
        tokens: charTokens(info.chars),
        title: `${info.path}\n${read}`,
      };
    case "image":
      return { ...base, detail: `image ${info.width}×${info.height}`, tokens: imageTokens(info.width, info.height), title: `${info.path}\n${read}, as an image` };
    case "folder":
      return { ...base, detail: `folder, ${plural(info.entries, "entry", "entries")}`, tokens: null, title: `${info.path}\nClaude Code lists what the folder holds when it goes` };
    case "binary":
      return { ...base, detail: `${sizeText(info.bytes)}, not text`, tokens: null, title: `${info.path}\nNot a text file: its cost shows only once it goes` };
  }
}

export function outbox(input: OutboxInput): Outbox {
  const draft = draftKind(input.text, input.aside, input.ours);
  const off = new Set(input.off);
  const status = (on: boolean, waits: boolean, sent = false): OutboxStatus => (!on ? "off" : sent ? "sent" : waits ? "waits" : "goes");
  const rows: OutboxRow[] = [];
  const held = draft === "aside" || draft === "page";
  const alone = held || draft === "command";

  const ed = input.editor;
  if (ed) {
    const on = !input.editorOff;
    rows.push({
      key: editorRowKey(ed),
      kind: ed.kind,
      label: ed.label,
      detail: ed.kind === "selection" ? plural(lineCount(ed.text), "line") : "its path; Claude reads the file only if it needs to",
      tokens: textTokens(ideBlock(ed)),
      on,
      status: status(on, alone, input.editorSent),
      title: input.editorSent ? `${ed.path}\nSent with an earlier message: not sent again until it changes` : ed.path,
    });
  }

  for (const t of input.terminals) {
    const key = terminalRowKey(t);
    const on = !off.has(key);
    rows.push({
      key,
      kind: "terminal",
      label: t.name,
      detail: `last ${TERMINAL_LINES} lines, read when it goes`,
      tokens: null,
      on,
      status: status(on, alone),
      title: `${t.name}${t.pid !== undefined ? ` (pid ${t.pid})` : ""}: its output is read only when the message goes, so its cost shows then`,
    });
  }

  for (const im of input.images) {
    const key = imageRowKey(im);
    const on = !off.has(key);
    rows.push({
      key,
      kind: "image",
      label: imageLabel(im.mediaType, im.width, im.height),
      detail: "pasted",
      tokens: im.width && im.height ? imageTokens(im.width, im.height) : null,
      on,
      status: status(on, held),
      title: `${im.mediaType}${im.width && im.height ? `, ${im.width}×${im.height} px` : ""}`,
    });
  }

  if (draft !== "aside" && draft !== "page") {
    const inText = mentionsIn(input.text);
    const targets = new Set(inText.map((m) => m.target));
    for (const m of inText) {
      const row = mentionRow(m, input.mentions[m.target], true, "goes");
      if (row) rows.push(row);
    }
    for (const m of input.dropped) {
      if (targets.has(m.target)) continue;
      const row = mentionRow(m, input.mentions[m.target], false, "off");
      if (row) rows.push(row);
    }
  }

  const t = input.text.trim();
  const pastes = held ? [] : pastesIn(input.text, input.pastes);
  const words = held || !t ? null : { tokens: textTokens(t) + pastes.length * textTokens(PASTE_WRAPPER), pastes: pastes.length };
  const going = rows.filter((r) => r.status === "goes");
  const tokens = going.reduce((n, r) => n + (r.tokens ?? 0), words?.tokens ?? 0);
  const unknown = going.filter((r) => r.tokens === null).length;
  const carries = going.some((r) => r.kind === "image" || r.kind === "terminal");
  const sendable = draft === "aside" ? t !== "" : draft === "page" ? true : t !== "" || carries;
  return { draft, rows, words, tokens, unknown, going: going.length, sendable };
}

const oneDecimal = (x: number) => `${Math.round(x * 10) / 10}`;

export function tokensText(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 10_000) return `${oneDecimal(n / 1000)}K`;
  if (n < 999_500) return `${Math.round(n / 1000)}K`;
  return `${oneDecimal(n / 1_000_000)}M`;
}
