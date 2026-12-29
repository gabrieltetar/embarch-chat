// The atlas's addresses in a reply as links (its UI design §3). Every reply of
// the atlas's server ends with the id of its record; the record, in the atlas
// folder's `session/printed/`, holds each address the reply printed and the
// pages it cited. The records of this chat's own calls are the only source of
// links: an address no record holds stays text. The first click previews the
// fact, asked of a one-shot `embarch-atlas serve --data`; the second opens the
// Atlas tab on it. Nothing here writes to the atlas.

import * as cp from "child_process";
import * as fs from "fs";
import * as path from "path";
import { TOO_OLD, atlasRoot, noSuchVerb } from "./atlas";
import { findBinary } from "./promptu/cli";
import { chatEnv } from "./wire/process";
import type { ChatState } from "./wire/reducer";

/** The atlas's server as a chat's tool calls name it. */
export const ATLAS_TOOLS = "mcp__embarch-atlas__";
/** A preview gets this long: a full-size store is read from disk first. */
export const PREVIEW_TIMEOUT_MS = 20_000;
const OUT_CAP = 8 * 1024 * 1024;
/** Rows a preview shows; the tab has the rest. */
export const PREVIEW_ROWS = 6;

/** What a page may link: each printed address, with the state its last record was printed at; each cited page (`<doc> p<N>`), with the addresses printed from it. */
export interface AtlasLinks {
  addresses: Record<string, string | null>;
  pages: Record<string, string[]>;
}

interface PrintedRecord {
  state: string | null;
  printed: Array<{ a: string; pages: string[] }>;
}

/** The id of a reply's record: in its last line, as the label hook reads it, for a row may hold anything. */
export function recordId(reply: string): string | null {
  const last = reply.trim().split("\n").pop() ?? "";
  return last.match(/\bpr-[0-9a-f]{12}\b/g)?.pop() ?? null;
}

/** The records this chat's atlas calls left, a subagent's included, oldest first. */
export function recordIds(state: Pick<ChatState, "entries">): string[] {
  const out: string[] = [];
  for (const e of Object.values(state.entries)) {
    if (e.kind !== "tool" || !e.name.startsWith(ATLAS_TOOLS) || e.status !== "done" || !e.result) continue;
    const id = recordId(e.result);
    if (id) out.push(id);
  }
  return out;
}

/** A record's file as the page's links need it; null when it is damaged or another's. */
export function parseRecord(text: string, id: string): PrintedRecord | null {
  let doc: { id?: unknown; state?: unknown; printed?: unknown } | null;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || doc.id !== id || !Array.isArray(doc.printed)) return null;
  const printed: PrintedRecord["printed"] = [];
  for (const e of doc.printed as Array<{ a?: unknown; cites?: unknown } | null>) {
    if (!e || typeof e.a !== "string" || !e.a.includes(":")) continue;
    const cites = (Array.isArray(e.cites) ? e.cites : []) as Array<{ src?: unknown; page?: unknown } | null>;
    printed.push({ a: e.a, pages: cites.flatMap((c) => (c && typeof c.src === "string" && Number.isInteger(c.page) ? [`${c.src.split(":").slice(2).join(":") || c.src} p${c.page}`] : [])) });
  }
  return { state: typeof doc.state === "string" ? doc.state : null, printed };
}

/** Reads each record once: its id is a hash of what it holds. */
export class PrintedRecords {
  private held = new Map<string, PrintedRecord>();

  private read(root: string, id: string): PrintedRecord | null {
    const file = path.join(root, "session", "printed", `${id}.json`);
    const hit = this.held.get(file);
    if (hit) return hit;
    try {
      const r = parseRecord(fs.readFileSync(file, "utf8"), id);
      if (r) this.held.set(file, r);
      return r;
    } catch {
      return null;
    }
  }

  /** The links of a chat in `cwd`; null when no record of its own is there. */
  links(cwd: string, state: Pick<ChatState, "entries">): AtlasLinks | null {
    const ids = recordIds(state);
    const root = ids.length ? atlasRoot(cwd) : null;
    if (!root) return null;
    const out: AtlasLinks = { addresses: {}, pages: {} };
    let any = false;
    for (const id of ids) {
      const r = this.read(root, id);
      for (const e of r?.printed ?? []) {
        any = true;
        out.addresses[e.a] = r!.state;
        for (const p of e.pages) {
          const of = (out.pages[p] ??= []);
          if (!of.includes(e.a)) of.push(e.a);
        }
      }
    }
    return any ? out : null;
  }
}

// ----------------------------------------------------------------- the preview

/** A row as the server's `structuredContent` has it, trimmed to what a preview shows. */
export interface PreviewRow {
  address: string;
  value: string;
  /** The claim's provenance, the server's word. */
  prov: string | null;
  /** fresh, stale or unknown. */
  mark: string;
  files: string[];
  cites: string[];
}

export interface AtlasPreview {
  rows: PreviewRow[];
  total: number;
  end: { state: string; why: string | null };
  /** The store's state the answer is of. */
  state: string | null;
  label: string | null;
}

export type PreviewResult = { ok: true; preview: AtlasPreview } | { ok: false; error: string };

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The reply object of `serve --data` as a preview; null when it is none. */
export function parsePreview(data: unknown): AtlasPreview | null {
  const d = data as { rows?: unknown; total?: unknown; end?: { state?: unknown; why?: unknown }; foot?: { state?: { id?: unknown; label?: unknown } } | null } | null;
  if (!d || typeof d !== "object" || !Array.isArray(d.rows) || !str(d.end?.state)) return null;
  const rows: PreviewRow[] = [];
  for (const r of d.rows as Array<Record<string, unknown>>) {
    const address = str(r?.a);
    if (!address) continue;
    const cites = (Array.isArray(r.cites) ? r.cites : []) as Array<{ text?: unknown }>;
    rows.push({ address, value: str(r.value) ?? "", prov: str(r.prov), mark: str(r.mark) ?? "unknown", files: strs(r.files), cites: cites.flatMap((c) => str(c?.text) ?? []) });
  }
  return { rows: rows.slice(0, PREVIEW_ROWS), total: typeof d.total === "number" ? d.total : rows.length, end: { state: str(d.end?.state)!, why: str(d.end?.why) }, state: str(d.foot?.state?.id), label: str(d.foot?.state?.label) };
}

/** The working tree a folder is in: what the server picks the store by, and the tab's `tree`. */
export function treeOf(cwd: string): Promise<string | null> {
  return new Promise((resolve) => cp.execFile("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { timeout: 5000 }, (e, out) => resolve(e ? null : out.trim() || null)));
}

/** Asks `about` for one address, by a server started for it alone. */
export async function askPreview(bin: string, cwd: string, address: string, timeoutMs = PREVIEW_TIMEOUT_MS): Promise<PreviewResult> {
  const exe = findBinary(bin);
  if (!exe) return { ok: false, error: `embarch-atlas is not installed here (${bin})` };
  const root = atlasRoot(cwd);
  const tree = await treeOf(cwd);
  if (!root || !tree) return { ok: false, error: "the chat's folder has no atlas" };
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const finish = (r: PreviewResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = cp.spawn(exe, ["serve", "--data", "--stores", path.join(root, "states"), "--repo", tree], { cwd: tree, env: chatEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: `the atlas took over ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    timer.unref?.();
    child.on("error", (e) => finish({ ok: false, error: `the atlas could not start: ${e.message}` }));
    child.stdin.on("error", () => {
      /* it ended before it read: `close` says why */
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
      if (out.length > OUT_CAP) {
        child.kill();
        finish({ ok: false, error: "the atlas printed more than a preview" });
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => (err = (err + d).slice(-4000)));
    child.on("close", (code) => {
      if (noSuchVerb(err, "serve") || /unrecognized arguments:.*--data/.test(err)) return finish({ ok: false, error: `${TOO_OLD} and has no preview` });
      let r: { result?: { structuredContent?: unknown; isError?: unknown; content?: Array<{ text?: unknown }> } } | null = null;
      try {
        r = JSON.parse(out.trim().split("\n").pop() ?? "");
      } catch {
        r = null;
      }
      const preview = parsePreview(r?.result?.structuredContent);
      if (preview) return finish({ ok: true, preview });
      const why = str(r?.result?.content?.[0]?.text) ?? err.trim().split("\n").pop();
      finish({ ok: false, error: `the atlas gave no answer (exit ${code ?? "killed"})${why ? `: ${why}` : ""}` });
    });
    child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "about", arguments: { thing: address } } }) + "\n");
  });
}

/** The Atlas tab's address for a fact: the same call, the working tree, and the state the reply was printed at. */
export function tabUrl(uiUrl: string, address: string, tree: string, state: string | null): string {
  const q = [["ask", "about"], ["thing", address], ["tree", tree], ...(state ? [["state", state]] : [])];
  return `${uiUrl}#atlas?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}
