// The `promptu` CLI (embarch-promptu), run by the extension's Node side
// only: `prep` picks a pattern and plans the questions, `next` takes a page
// of answers, `render` writes the prompt (its contract §7–§8), `patterns`
// lists the set for the card's picker (95), `memory --json` is the Memory
// menu's data (98). The binary is `embarchChat.promptuPath`, `promptu` on
// PATH by default. Whatever goes wrong — not installed, a non-zero exit, a
// timeout, output that is not JSON — is one line, and the caller leaves the
// owner's draft as it was: Promptu never blocks sending (96).

import * as cp from "child_process";
import * as fs from "fs";
import * as path from "path";
import { chatEnv } from "../wire/process";

/** One option of a question, in AskUserQuestion's shape (contract §7.8). */
export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: AskOption[];
}

/** One page: `ids[i]` names `questions[i]`. */
export interface AskPage {
  ids: string[];
  questions: AskQuestion[];
}

/** `prep`'s and `next`'s output (contract §7.8), as far as the chat reads it. */
export interface PrepOut {
  promptu: number;
  run: string;
  pattern: { id: string; version: number; picked_by: string; confidence: number | null; alt?: string[]; start_default?: boolean } | null;
  offline: boolean;
  offline_reason: string | null;
  mode?: string;
  /**
   * What the sources answered. One a page does not ask carries its question
   * (`ask`), what it holds now (`picked` labels, `other` text), whether the
   * owner changed it, and what the source gave (`original`, in the same
   * labels): the dialog edits it in place and can put it back (the owner's
   * P13; review F13; contract §7.8).
   */
  filled: Array<{ q: string; header: string; value: unknown; source: string; entry?: string | null; evidence?: string | null; ask?: AskQuestion; picked?: string[]; other?: string | null; changed?: boolean; original?: { picked?: string[]; other?: string | null } }>;
  defaults: Array<{ q: string; header: string; value: unknown }>;
  choose: AskPage | null;
  pages: AskPage[];
  done: boolean;
  warnings?: string[];
  start?: boolean;
  /** Only when the run could not be saved: the prompt, every question at its recommendation. */
  prompt?: string;
  footer?: string;
}

/** `render`'s output (contract §8.3). */
export interface RenderOut {
  run: string;
  pattern: string | null;
  prompt: string;
  footer: string;
  /** True when the prompt is the rewrite, not the structured render (contract §8.3, decision 42). */
  rewritten?: boolean;
}

/** One task pattern, for the card's picker (`promptu patterns --json`). */
export interface PatternInfo {
  name: string;
  version: number;
  summary: string;
  desk?: string | null;
}

/** The answers `next` and `render` take (contract §8.1). */
export interface AnswerInput {
  pattern?: string;
  answers?: Record<string, string | string[] | { other: string } | { labels: string[]; other?: string }>;
}

/** `promptu original <run> --json`: the run's log entry, as far as the card reads it (contract §8.5). */
export interface OriginalOut {
  original: string;
}

/** `promptu week status --json` (contract §14.4), as far as the card reads it. */
export interface WeekStatus {
  promptu: number;
  schedule?: string;
  last: { week: string; started?: string | null; finished?: string | null; status: string; error?: string | null } | null;
  running: boolean;
  next: string | null;
  missed: boolean;
  missed_since?: string | null;
  open: number;
  sheet: { week: string; generated?: string } | null;
  warnings?: string[];
}

export type Rest = "recommended" | "assume";

export interface CliResult<T> {
  ok: boolean;
  value?: T;
  /** One line: what went wrong. */
  error?: string;
  /** The exit code, when the command ran and exited non-zero. */
  exit?: number;
  ms: number;
}

export interface CliSettings {
  /** `embarchChat.promptuPath`: a name looked up on PATH, or a path. */
  bin: string;
  log: (s: string) => void;
  /** For tests: the env each call runs with. */
  env?: NodeJS.ProcessEnv;
}

/** How long each command may take: `prep` runs the Sonnet pass (15 s by its own default) and gathers first; `week run` packs and drafts a whole week (its own drafter limit is 15 min by default, 60 at most, contract §14.2). */
export const TIMEOUTS = { prep: 40_000, next: 10_000, render: 10_000, original: 10_000, patterns: 10_000, memory: 20_000, weekStatus: 10_000, weekRun: 30 * 60_000 };

/** The first line worth showing of a command's stderr. */
function firstLine(s: string): string {
  return (
    s
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean)
      ?.replace(/^promptu:\s*/, "")
      .slice(0, 200) ?? ""
  );
}

/**
 * Where `bin` is: itself when it names a path, else the first executable of
 * that name on PATH — as a shell finds it. Null when there is none.
 */
export function findBinary(bin: string, envPath = process.env.PATH ?? ""): string | null {
  const executable = (p: string) => {
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) return false;
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (!bin) return null;
  if (bin.includes("/")) return executable(bin) ? bin : null;
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, bin);
    if (executable(p)) return p;
  }
  return null;
}

export class PromptuCli {
  constructor(private settings: () => CliSettings) {}

  /** The binary this window would run, or null: what lights the Promptu icon at all (95). */
  located(): string | null {
    const s = this.settings();
    return findBinary(s.bin, (s.env ?? process.env).PATH ?? "");
  }

  /**
   * Runs one command in `cwd` (the chat's folder: `prep` reads its checkout
   * and its memory there), `stdin` in, JSON out. Never rejects.
   */
  run<T>(args: string[], opts: { cwd: string; stdin?: string; timeoutMs: number; signal?: AbortSignal }): Promise<CliResult<T>> {
    const s = this.settings();
    const t0 = Date.now();
    const what = `promptu ${args[0]}`;
    return new Promise((resolve) => {
      let out = "";
      let err = "";
      let done = false;
      const finish = (r: Omit<CliResult<T>, "ms">) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        const res = { ...r, ms: Date.now() - t0 };
        s.log(`${what}: ${res.ok ? "ok" : res.error} (${res.ms} ms)`);
        resolve(res);
      };
      let child: cp.ChildProcess;
      try {
        child = cp.spawn(s.bin, args, { cwd: opts.cwd || undefined, env: s.env ?? chatEnv(), stdio: ["pipe", "pipe", "pipe"] });
      } catch (e) {
        finish({ ok: false, error: `${what} could not start: ${(e as Error).message}` });
        return;
      }
      const onAbort = () => {
        child.kill();
        finish({ ok: false, error: "cancelled" });
      };
      if (opts.signal?.aborted) return onAbort();
      opts.signal?.addEventListener("abort", onAbort);
      const timer = setTimeout(() => {
        child.kill();
        finish({ ok: false, error: `${what} took over ${Math.round(opts.timeoutMs / 1000)} s` });
      }, opts.timeoutMs);
      timer.unref?.();
      child.on("error", (e: NodeJS.ErrnoException) =>
        finish({ ok: false, error: e.code === "ENOENT" ? `promptu is not installed here (${s.bin}): set embarchChat.promptuPath, or put promptu on PATH` : `${what}: ${e.message}` }),
      );
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (d: string) => (out += d));
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (d: string) => (err = (err + d).slice(-4000)));
      child.on("close", (code) => {
        if (code !== 0) return finish({ ok: false, exit: code ?? undefined, error: `${what} failed (exit ${code ?? "killed"})${firstLine(err) ? `: ${firstLine(err)}` : ""}` });
        try {
          finish({ ok: true, value: JSON.parse(out) as T });
        } catch {
          finish({ ok: false, error: `${what} printed no JSON` });
        }
      });
      child.stdin!.on("error", () => {
        /* it died first; close reports it */
      });
      child.stdin!.end(opts.stdin ?? "");
    });
  }

  prep(
    rough: string,
    o: { cwd: string; have: string[]; desk?: string | null; pattern?: string | null; quick?: boolean; start?: boolean; contextUsage?: number | null; signal?: AbortSignal },
  ): Promise<CliResult<PrepOut>> {
    const args = ["prep", "--have", o.have.length ? o.have.join(",") : "none"];
    if (o.pattern) args.push("--pattern", o.pattern);
    if (o.quick) args.push("--rec");
    if (o.start) args.push("--start");
    if (o.desk) args.push("--desk", o.desk);
    if (typeof o.contextUsage === "number" && Number.isFinite(o.contextUsage)) args.push("--context-usage", String(Math.min(100, Math.max(0, Math.round(o.contextUsage)))));
    return this.run<PrepOut>(args, { cwd: o.cwd, stdin: rough, timeoutMs: TIMEOUTS.prep, signal: o.signal });
  }

  next(run: string, input: AnswerInput, cwd: string, signal?: AbortSignal): Promise<CliResult<PrepOut>> {
    return this.run<PrepOut>(["next", run], { cwd, stdin: JSON.stringify(input), timeoutMs: TIMEOUTS.next, signal });
  }

  render(run: string, input: AnswerInput, rest: Rest | null, cwd: string, signal?: AbortSignal): Promise<CliResult<RenderOut>> {
    return this.run<RenderOut>(["render", run, ...(rest ? ["--rest", rest] : [])], { cwd, stdin: JSON.stringify(input), timeoutMs: TIMEOUTS.render, signal });
  }

  /** The rough prompt the owner typed for a run, verbatim, read through `promptu original --json` (never the log files). */
  async original(run: string, cwd: string): Promise<CliResult<string>> {
    const r = await this.run<OriginalOut>(["original", run, "--json"], { cwd, timeoutMs: TIMEOUTS.original });
    if (!r.ok) return { ok: false, error: r.error, ms: r.ms };
    if (typeof r.value?.original !== "string") return { ok: false, error: "promptu original gave no prompt", ms: r.ms };
    return { ok: true, value: r.value.original, ms: r.ms };
  }

  async patterns(cwd: string): Promise<CliResult<PatternInfo[]>> {
    const r = await this.run<{ patterns?: unknown }>(["patterns", "--json"], { cwd, timeoutMs: TIMEOUTS.patterns });
    if (!r.ok) return { ok: false, error: r.error, ms: r.ms };
    const list = Array.isArray(r.value?.patterns) ? (r.value!.patterns as PatternInfo[]) : [];
    return { ok: true, value: list.filter((p) => p && typeof p.name === "string").map((p) => ({ name: p.name, version: Number(p.version) || 0, summary: String(p.summary ?? ""), desk: p.desk ?? null })), ms: r.ms };
  }

  /**
   * The weekly pass's state, from Promptu's own `week status --json`; the chat
   * never reads its timer or files (95). A `promptu` without the verb exits 2
   * (a usage error; the verb itself exits 0 always), which is `unsupported`.
   */
  async weekStatus(cwd: string): Promise<CliResult<WeekStatus> & { unsupported?: boolean }> {
    const r = await this.run<WeekStatus>(["week", "status", "--json"], { cwd, timeoutMs: TIMEOUTS.weekStatus });
    if (!r.ok) return { ...r, unsupported: r.exit === 2 };
    const v = r.value;
    if (!v || typeof v !== "object" || typeof v.running !== "boolean") return { ok: false, error: "promptu week status gave an unreadable answer", ms: r.ms };
    return r;
  }

  /**
   * One weekly pass now (`promptu week run --json`, contract §14.4). Exit 4 is
   * another run in progress, with nothing written: `busy`, not a failure.
   */
  async weekRun(cwd: string): Promise<CliResult<unknown> & { busy?: boolean }> {
    const r = await this.run<unknown>(["week", "run", "--json"], { cwd, timeoutMs: TIMEOUTS.weekRun });
    return r.ok ? r : { ...r, busy: r.exit === 4 };
  }

  memory(cwd: string): Promise<CliResult<MemoryOut>> {
    return this.run<MemoryOut>(["memory", "--json"], { cwd, timeoutMs: TIMEOUTS.memory });
  }
}

// ------------------------------------------------------------ the Memory menu's data (98)

/** One use of a memory entry: a footer whose `filled=` named it (contract §5). */
export interface MemoryUse {
  pattern: string;
  question: string;
  date: string;
  changed?: boolean;
}

export interface MemoryEntry {
  scope: string;
  domain: string | null;
  kind: string | null;
  id: string;
  file: string;
  title: string;
  line: string | null;
  line_no: number | null;
  modified: string | null;
  age_days: number | null;
  review_by?: string | null;
  flags: string[];
  stale: boolean;
  used: MemoryUse[];
  enforced_by?: string | null;
}

export interface HookRule {
  name: string;
  source: string;
  event: string | null;
  action: string | null;
  matches: string | null;
  applies: string;
  file: string;
  problem: string | null;
}

/** `promptu memory --json` (contract §5), as far as the menu reads it. */
export interface MemoryOut {
  promptu: number;
  project_root: string;
  today: string;
  hook?: string;
  memory: { path: string | null; exists: boolean; index: string | null };
  scopes: Array<{ id: string; label: string; files: string[]; domains: string[] }>;
  entries: MemoryEntry[];
  hooks?: HookRule[];
  counts?: { entries: number; stale: number };
  used_scanned?: boolean;
  used_claude_md?: MemoryUse[];
}
