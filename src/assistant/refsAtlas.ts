// The linker's atlas sources (decisions 114, 115; the atlas's UI design §3):
// every name the repo's fact store answers to, read with `embarch-atlas names
// --json` in the chat's folder: a row a fact, `[address, [names], cite]`, from
// the table the `about` lookup resolves names with, so a lookup answers
// whatever is offered here. Three kinds come of it: the facts a document's page
// states, the configuration symbols and the devicetree nodes. Gated: offered by
// words only when the draft carries a cue word, or names a part (then the facts
// of that part's documents alone); the symbols and nodes are gated by their own
// cue words (115). The verb is run again only when a store or the repo's HEAD
// changed since, checked before a cards call. An embarch-atlas older than 1.0
// has no `names`: nothing of the atlas is offered then, and `missing` says so.
// The parsing and the sources are pure, so the node tests run them.

import * as cp from "child_process";
import * as fs from "fs";
import * as path from "path";
import { TOO_OLD, atlasRoot, noSuchVerb } from "../atlas";
import { findBinary } from "../promptu/cli";
import { chatEnv } from "../wire/process";
import { RefEntry, RefSource, clipTitle, significantWords } from "./refsBase";

/** The verb gets this long. */
export const ATLAS_TIMEOUT_MS = 10_000;
/** Facts offered of one kind: a larger atlas is cut, not slowed. */
export const FACTS_MAX = 20_000;
/** The verb's output is read to this size. */
const OUT_CAP = 64 * 1024 * 1024;
/** An address or a cite longer than this, or one writing would change, is not offered. */
const ID_CAP = 200;

/** The words that open the gate (whole word, any case; a phrase is matched whole). */
export const ATLAS_CUES = ["datasheet", "schematic", "spec", "specification", "standard", "section", "chapter", "table", "manual", "errata", "app note"];

/** One row of `names --json`: a fact, the names a lookup finds it by, and where it is stated. */
export interface AtlasName {
  address: string;
  names: string[];
  cite: string | null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${escape(s)}(?![\\p{L}\\p{N}_])`, "iu");

/** The rows of `names --json`; null when the output is no such list. A row with no address is dropped. */
export function parseNames(out: string): AtlasName[] | null {
  let doc: unknown;
  try {
    doc = JSON.parse(out);
  } catch {
    return null;
  }
  if (!Array.isArray(doc)) return null;
  const rows: AtlasName[] = [];
  for (const r of doc) {
    if (!Array.isArray(r) || typeof r[0] !== "string" || !r[0].includes(":")) continue;
    rows.push({ address: r[0], names: Array.isArray(r[1]) ? r[1].filter((x): x is string => typeof x === "string" && !!x) : [], cite: typeof r[2] === "string" && r[2] ? r[2] : null });
  }
  return rows;
}

/** Text exactly as the atlas has it, or null when writing it would change it. */
const exact = (s: string): string | null => (s && clipTitle(s, ID_CAP) === s ? s : null);

const kindOf = (address: string) => address.slice(0, address.indexOf(":"));
/** A cite of a document's page: `<doc> p<N>`, then its table or section. */
const PAGE_CITE = /^\S+ p\d+(?: |$)/;
/** Facts a page states a hundred at a time, each found through its part: a part's pads and BOM lines. */
const OF_A_PART = new Set(["pad", "mate", "bom"]);
/** What names the part a document is about: the draft's word for it opens that part's facts. */
const PART_KINDS = new Set(["type", "chip"]);

const wordsOf = (cues: string[]) => new Set(cues.filter((c) => !/[ .]/.test(c)));
const cueWords = wordsOf(ATLAS_CUES);
const wordsIn = (texts: string[], cues: Set<string>) => new Set([...significantWords(texts.join(" ").replace(/[^A-Za-z0-9'’]+/g, " "))].filter((w) => !cues.has(w)));

/** The entries of a read depend on it alone, so they are built once per read: the matcher's word counts are kept per array. */
const built = new WeakMap<AtlasName[], Record<string, RefEntry[]>>();
function cached(rows: AtlasName[], kind: string, make: () => RefEntry[]): RefEntry[] {
  const slot = built.get(rows) ?? {};
  built.set(rows, slot);
  return (slot[kind] ??= make());
}

/** The longest name that is not the address again: `SCL clock frequency` for `limit:<part>:scl-frequency`. */
function calledAs(r: AtlasName): string {
  const free = r.names.filter((n) => !r.address.endsWith(`:${n}`) && !n.includes(":"));
  return clipTitle(free.sort((a, b) => b.length - a.length)[0] ?? "");
}

/** The facts a document's page states: `<address> "<name>" (<doc> p<N> <table>)`. Gated. */
export function atlasSource(rows: AtlasName[] | null, draft: string): RefSource | null {
  if (!rows?.length) return null;
  const all = cached(rows, "fact", () => {
    const out: RefEntry[] = [];
    for (const r of rows) {
      if (out.length >= FACTS_MAX) break;
      if (!r.cite || !PAGE_CITE.test(r.cite) || OF_A_PART.has(kindOf(r.address))) continue;
      const cite = exact(r.cite);
      if (!exact(r.address) || /\s/.test(r.address) || !cite) continue;
      const name = calledAs(r);
      const text = `${r.address}${name ? ` "${name}"` : ""} (${cite})`;
      out.push({ kind: "fact", key: r.address, words: wordsIn([...r.names, r.address.split(":").slice(2).join(" ")], cueWords), names: [], line: text, text: () => text, ...(name ? { titles: [name] } : {}) });
    }
    return out;
  });
  const cued = ATLAS_CUES.some((c) => word(c).test(draft));
  if (cued) return all.length ? { entries: all, cues: ATLAS_CUES } : null;
  const lower = draft.toLowerCase();
  const named = new Set(rows.filter((r) => PART_KINDS.has(kindOf(r.address)) && r.names.some((n) => lower.includes(n.toLowerCase()) && word(n).test(draft))).map((r) => r.address.split(":")[1]));
  // Named but no cue word: the part opened the gate, so its facts' words match without one.
  const entries = named.size ? all.filter((e) => named.has(e.key.split(":")[1]) && !PART_KINDS.has(kindOf(e.key))) : [];
  return entries.length ? { entries } : null;
}

/** The words that open the symbols' gate (whole word, any case); a symbol's own name opens it alone. */
export const KCONFIG_CUES = ["kconfig", "config", "option", "symbol", "setting", "prj.conf", "menuconfig"];
/** The words that open the nodes' gate. */
export const DT_CUES = ["devicetree", "dt", "node", "overlay", "dts", "binding", "compatible", "alias", "chosen"];

const kconfigCueWords = wordsOf(KCONFIG_CUES);
const dtCueWords = wordsOf(DT_CUES);
const SYMBOL_NAME = /^[A-Za-z0-9_]+$/;
/** A Kconfig name a draft writes bare: capitals with an underscore, at its word's edges. */
const BARE_SYMBOL = /(?<![\p{L}\p{N}_])[A-Z][A-Z0-9]*_[A-Z0-9_]*(?![\p{L}\p{N}_])/gu;

/** The configuration symbols: `CONFIG_<NAME>`, or the bare name of one that has no such form; one line for all images. Matched by the words of the name (the store holds no prompt). Gated; the name itself offers it with no cue word. */
export function kconfigSource(rows: AtlasName[] | null): RefSource | null {
  if (!rows?.length) return null;
  const entries = cached(rows, "symbol", () => {
    const out = new Map<string, RefEntry>();
    for (const r of rows) {
      if (out.size >= FACTS_MAX) break;
      if (kindOf(r.address) !== "sym") continue;
      const names = r.names.filter((n) => SYMBOL_NAME.test(n) && n.length <= ID_CAP);
      const text = names.find((n) => n.startsWith("CONFIG_")) ?? names[0];
      if (!text) continue;
      const key = text.replace(/^CONFIG_/, "");
      if (key && !out.has(key)) out.set(key, { kind: "symbol", key, words: wordsIn([key], kconfigCueWords), names: text === key ? [] : [text], line: text, text: () => text });
    }
    return [...out.values()];
  });
  const byName = new Map(entries.map((e) => [e.key, e]));
  const find = (d: string) => {
    const hit: RefEntry[] = [];
    for (const m of d.matchAll(BARE_SYMBOL)) {
      const e = byName.get(m[0]);
      if (e && !hit.includes(e)) hit.push(e);
    }
    return hit;
  };
  return entries.length ? { entries, cues: KCONFIG_CUES, find } : null;
}

/** The nodes: `<path> (<its other names>)`, a label, an alias and a compatible alike, since the list does not tell them apart; one line for all images. Gated; the path, or a name that is no compatible, offers it with no cue word (a label also as `&<label>`). */
export function dtSource(rows: AtlasName[] | null): RefSource | null {
  if (!rows?.length) return null;
  const entries = cached(rows, "node", () => {
    const out = new Map<string, RefEntry>();
    for (const r of rows) {
      if (out.size >= FACTS_MAX) break;
      if (kindOf(r.address) !== "node") continue;
      const p = r.names.find((n) => n.startsWith("/"));
      if (!p || out.has(p) || !exact(p) || /\s/.test(p)) continue;
      const others = r.names.filter((n) => n !== p && exact(n) && !/\s/.test(n));
      const text = others.length ? `${p} (${others.join(", ")})` : p;
      if (text.length > 2 * ID_CAP) continue;
      const own = others.filter((n) => !n.includes(","));
      const last = (p.split("/").pop() ?? "").split("@")[0];
      out.set(p, { kind: "node", key: p, words: wordsIn([last, ...others], dtCueWords), names: [...own.flatMap((n) => [`&${n}`, n]), p], line: text, text: () => text });
    }
    return [...out.values()];
  });
  return entries.length ? { entries, cues: DT_CUES } : null;
}

interface Read {
  /** The atlas's change stamp when the verb last ran. */
  stamp: string;
  rows: AtlasName[] | null;
  /** The cause last logged: the same cause is logged once. */
  logged: string | null;
  /** The installed embarch-atlas has no `names`: it is older than 1.0. */
  old: boolean;
}

/** What changes when the atlas's answer may: each store's manifest, and the commit the chat's folder is at, which picks the store. */
async function stamp(root: string, folder: string): Promise<string> {
  const states = path.join(root, "states");
  let held: string[] = [];
  try {
    held = fs.readdirSync(states).sort();
  } catch {
    /* no store loaded yet */
  }
  const stores = held.map((n) => {
    try {
      return `${n}@${fs.statSync(path.join(states, n, "store.json")).mtimeMs}`;
    } catch {
      return "";
    }
  });
  const head = await new Promise<string>((resolve) => cp.execFile("git", ["-C", folder, "rev-parse", "--verify", "-q", "HEAD"], { timeout: 5000 }, (e, out) => resolve(e ? "-" : out.trim())));
  return [head, ...stores.filter(Boolean)].join("/");
}

type RunResult = { ok: true; out: string } | { ok: false; error: string; old?: boolean };

function run(bin: string, cwd: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const finish = (r: RunResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child: cp.ChildProcess;
    try {
      child = cp.spawn(bin, ["names", "--json"], { cwd, env: chatEnv(), stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ ok: false, error: `could not start: ${(e as Error).message}` });
    }
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: `took over ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    timer.unref?.();
    child.on("error", (e) => finish({ ok: false, error: `could not start: ${e.message}` }));
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => {
      out += d;
      if (out.length > OUT_CAP) {
        child.kill();
        finish({ ok: false, error: "printed more than it is read" });
      }
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => (err = (err + d).slice(-2000)));
    child.on("close", (code) => {
      if (code !== 0 && noSuchVerb(err, "names")) return finish({ ok: false, error: TOO_OLD, old: true });
      if (code !== 0) return finish({ ok: false, error: `failed (exit ${code ?? "killed"})${err.trim() ? `: ${err.trim().split("\n").pop()}` : ""}` });
      finish({ ok: true, out });
    });
  });
}

/** Reads the names of the repo's atlas, again only when a store or HEAD changed; no binary, no atlas or a failed run leaves the kinds empty and logs once per cause. */
export class AtlasRefs {
  private reads = new Map<string, Read>();
  private busy = new Map<string, Promise<void>>();
  /** Runs of the verb, for the tests: two cards calls with no change make one. */
  spawns = 0;

  /** The last read for a folder; null before the first or after a failed one. */
  get(folder: string): AtlasName[] | null {
    return this.reads.get(folder)?.rows ?? null;
  }

  /** What the owner should know of the last read: the installed embarch-atlas is too old to be read. Null: nothing to say. */
  missing(folder: string): string | null {
    return this.reads.get(folder)?.old ? `References from the atlas are off: ${TOO_OLD}. Update embarch-atlas to have its facts, symbols and nodes offered in the draft.` : null;
  }

  /** Reads when the atlas changed since the last read; calls in the meantime wait for the one running. */
  refresh(folder: string, bin: string, log: (s: string) => void, timeoutMs = ATLAS_TIMEOUT_MS): Promise<void> {
    if (!folder) return Promise.resolve();
    const running = this.busy.get(folder);
    if (running) return running;
    const p = this.read(folder, bin, log, timeoutMs).finally(() => this.busy.delete(folder));
    this.busy.set(folder, p);
    return p;
  }

  private async read(folder: string, bin: string, log: (s: string) => void, timeoutMs: number): Promise<void> {
    const prev = this.reads.get(folder);
    const fail = (cause: string, why: string, st: string, old = false) => {
      if (prev?.logged !== cause) log(`references: ${why}; nothing from the atlas is offered`);
      this.reads.set(folder, { stamp: st, rows: null, logged: cause, old });
    };
    const root = atlasRoot(folder);
    if (!root) return fail("no-atlas", `no atlas for ${folder}`, "");
    const exe = findBinary(bin);
    const key = `${await stamp(root, folder)}|${exe ? `${exe}@${mtime(exe)}` : ""}`;
    // A stamp unchanged and the last read good (or failed for the same atlas and binary) is not read again.
    if (prev && prev.stamp === key) return;
    if (!exe) return fail("no-binary", `embarch-atlas is not installed here (${bin}): set embarchChat.atlasPath, or put it on PATH`, key);
    this.spawns++;
    const r = await run(exe, folder, timeoutMs);
    if (!r.ok) return fail(`run:${r.error}`, r.old ? r.error : `embarch-atlas names ${r.error}`, key, r.old);
    const rows = parseNames(r.out);
    if (!rows) return fail("bad-json", "embarch-atlas names printed no list of names", key);
    this.reads.set(folder, { stamp: key, rows, logged: null, old: false });
  }
}

/** A binary updated in place is another one. */
function mtime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}
