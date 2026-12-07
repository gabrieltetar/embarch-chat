import * as cp from "child_process";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { atlasRoot } from "./atlas";
import { findBinary } from "./promptu/cli";
import { chatEnv } from "./wire/process";
import type { AtlasIndex } from "../webview/chat/atlasaddr";

export const CARD_TIMEOUT_MS = 4000;
export const CARD_OUT_CAP = 256 * 1024;
export const INDEX_MAX = 20000;
export const UI_TIMEOUT_MS = 800;
const ADDRESS = /^(hw|net|grp|feat|periph|pin|dt|prob|flight|req|code):[A-Za-z0-9_.+@:\/-]{1,200}$/;
const ATLAS_ID = /^[A-Za-z0-9_.-]{1,80}@[0-9a-f]{6,40}$/;

const indexCache = new Map<string, { sig: string; index: AtlasIndex | null }>();

function stat(p: string): string {
  try {
    const s = fs.statSync(p);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return "-";
  }
}

function readJson(p: string): any {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function mtime(p: string): number | null {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

export function currentAtlas(root: string): string | null {
  const cur = readJson(path.join(root, "current.json"));
  for (const m of cur?.matches ?? []) {
    if (typeof m?.atlas === "string" && fs.existsSync(path.join(root, "atlases", m.atlas, "near.json"))) return m.atlas;
  }
  let best: [number, string] | null = null;
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(root, "atlases"));
  } catch {
    return null;
  }
  for (const n of names) {
    if (!fs.existsSync(path.join(root, "atlases", n, "near.json"))) continue;
    const t = mtime(path.join(root, "atlases", n, "atlas.json"));
    if (t !== null && (!best || t > best[0])) best = [t, n];
  }
  return best ? best[1] : null;
}

export function readIndex(root: string): AtlasIndex | null {
  const id = currentAtlas(root);
  if (!id) return null;
  const near = path.join(root, "atlases", id, "near.json");
  const sig = `${id}|${stat(near)}|${stat(path.join(root, "atlases", id, "flight.json"))}`;
  const hit = indexCache.get(root);
  if (hit && hit.sig === sig) return hit.index;
  let index: AtlasIndex | null = null;
  try {
    const doc = JSON.parse(fs.readFileSync(near, "utf8"));
    const rows: Record<string, { label?: string; mark?: string }> = doc.rows ?? {};
    const addresses: Record<string, [string, string]> = {};
    for (const [k, r] of Object.entries(rows)) {
      if (!ADDRESS.test(k)) continue;
      addresses[k] = [String(r.label ?? k).slice(0, 60), String(r.mark ?? "").slice(0, 2)];
      if (Object.keys(addresses).length >= INDEX_MAX) break;
    }
    const fl = readJson(path.join(root, "atlases", id, "flight.json"));
    for (const [k, r] of Object.entries<{ label?: string }>(fl?.near ?? {})) {
      if (ADDRESS.test(k) && !addresses[k] && r.label) addresses[k] = [String(r.label).slice(0, 60), "⇡"];
    }
    for (const r of fl?.refs ?? []) if (typeof r.id === "string" && ADDRESS.test(r.id)) addresses[r.id] = [String(r.ref).slice(0, 60), "⇡"];
    index = { atlas: id, addresses };
  } catch {
    index = null;
  }
  indexCache.set(root, { sig, index });
  return index;
}

export function indexFor(cwd: string): AtlasIndex | null {
  const root = cwd ? atlasRoot(cwd) : null;
  return root ? readIndex(root) : null;
}

export interface CardAsk {
  address: string;
  marks: string[];
  atlas: string | null;
  note: string | null;
  theme: "dark" | "light";
}

export type CardResult = { ok: true; card: Record<string, unknown> } | { ok: false; error: string };

export function validAsk(m: Partial<CardAsk>): CardAsk | null {
  if (typeof m.address !== "string" || !ADDRESS.test(m.address)) return null;
  const marks = Array.isArray(m.marks) ? m.marks.filter((x): x is string => typeof x === "string" && ADDRESS.test(x)).slice(0, 8) : [];
  const atlas = typeof m.atlas === "string" && ATLAS_ID.test(m.atlas) ? m.atlas : null;
  const note = typeof m.note === "string" ? m.note.replace(/[\u0000-\u001f]/g, " ").slice(0, 200) : null;
  return { address: m.address, marks, atlas, note, theme: m.theme === "light" ? "light" : "dark" };
}

export function cardArgs(a: CardAsk): string[] {
  const args = ["card", a.address, "--json", "--theme", a.theme];
  for (const m of a.marks) args.push("--mark", m);
  if (a.atlas) args.push("--for-atlas", a.atlas);
  if (a.note) args.push("--note", a.note);
  return args;
}

export function runCard(bin: string, cwd: string, a: CardAsk, timeoutMs = CARD_TIMEOUT_MS): Promise<CardResult> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const finish = (r: CardResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child: cp.ChildProcess;
    try {
      child = cp.spawn(bin, cardArgs(a), { cwd, env: chatEnv(), stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ ok: false, error: `the atlas could not start: ${(e as Error).message}` });
    }
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: "the atlas took too long" });
    }, timeoutMs);
    timer.unref?.();
    child.on("error", (e) => finish({ ok: false, error: `the atlas could not start: ${e.message}` }));
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => {
      out += d;
      if (out.length > CARD_OUT_CAP) {
        child.kill();
        finish({ ok: false, error: "the atlas printed more than a card" });
      }
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => (err = (err + d).slice(-1000)));
    child.on("close", (code) => {
      if (/invalid choice: 'card'|unrecognized arguments/.test(err)) return finish({ ok: false, error: "the installed embarch-atlas has no card verb (too old)" });
      let doc: Record<string, unknown> | null = null;
      try {
        doc = JSON.parse(out);
      } catch {
        doc = null;
      }
      if (doc && typeof doc.error === "string") return finish({ ok: false, error: `${a.address} is ${doc.error}` });
      if (code !== 0 || !doc || doc.schema !== 1) {
        return finish({ ok: false, error: `the atlas failed (exit ${code ?? "killed"})${err.trim() ? `: ${err.trim().split("\n").pop()}` : ""}` });
      }
      finish({ ok: true, card: doc });
    });
  });
}

export class CardCache {
  private cards = new Map<string, CardResult>();
  private busy = new Map<string, Promise<CardResult>>();
  runs = 0;

  key(cwd: string, a: CardAsk): string {
    const root = atlasRoot(cwd) ?? "";
    const id = root ? currentAtlas(root) ?? "" : "";
    const graph = id ? stat(path.join(root, "atlases", id, "graph.json")) : "-";
    return [root, id, graph, a.address, [...a.marks].sort().join(","), a.theme, a.atlas ?? "", a.note ?? ""].join("|");
  }

  get(bin: string, cwd: string, a: CardAsk, timeoutMs = CARD_TIMEOUT_MS): Promise<CardResult> {
    const exe = findBinary(bin);
    if (!exe) return Promise.resolve({ ok: false, error: `embarch-atlas is not installed here (${bin})` });
    const k = this.key(cwd, a);
    const hit = this.cards.get(k);
    if (hit) return Promise.resolve(hit);
    const running = this.busy.get(k);
    if (running) return running;
    this.runs++;
    const p = runCard(exe, cwd, a, timeoutMs).then((r) => {
      if (r.ok) this.cards.set(k, r);
      return r;
    }).finally(() => this.busy.delete(k));
    this.busy.set(k, p);
    return p;
  }
}

export function openUrl(uiUrl: string, a: { address: string; marks: string[]; atlas: string | null; note: string | null; flight?: string | null }): string | null {
  if (!/^https?:\/\/[^\s]+\/$/.test(uiUrl) || !ADDRESS.test(a.address)) return null;
  const params: [string, string][] = [["focus", a.address]];
  const marks = a.marks.filter((m) => ADDRESS.test(m));
  if (marks.length) params.push(["mark", marks.join(",")]);
  if (a.atlas && ATLAS_ID.test(a.atlas)) params.push(["atlas", a.atlas]);
  if (a.note) params.push(["note", a.note.slice(0, 200)]);
  if (a.flight && /^[a-z0-9][a-z0-9._-]*$/.test(a.flight)) params.push(["flight", a.flight]);
  return `${uiUrl}#atlas?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

export type UiAtlases = { up: true; ids: string[] } | { up: false; error: string };

export function uiAtlases(uiUrl: string, timeoutMs = UI_TIMEOUT_MS): Promise<UiAtlases> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL("api/atlas", uiUrl);
    } catch {
      return resolve({ up: false, error: "embarch-ui's address is not a URL" });
    }
    const req = http.get({ host: u.hostname, port: u.port, path: u.pathname, timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (body = (body + d).slice(0, 1 << 20)));
      res.on("end", () => {
        if (res.statusCode === 404) return resolve({ up: true, ids: [] });
        try {
          const doc = JSON.parse(body);
          resolve({ up: true, ids: (doc.atlases ?? []).map((x: { id?: unknown }) => x.id).filter((x: unknown): x is string => typeof x === "string") });
        } catch {
          resolve({ up: false, error: "embarch-ui answered with no atlas list" });
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ up: false, error: "embarch-ui does not answer" });
    });
    req.on("error", () => resolve({ up: false, error: "embarch-ui is not running" }));
  });
}

export type OpenOutcome = { opened: string } | { refused: string };

export async function decideOpen(
  uiUrl: string,
  a: { address: string; marks: string[]; atlas: string | null; note: string | null; flight?: string | null },
  current: string | null,
  start: () => Promise<string | null>,
  list: (ui: string) => Promise<UiAtlases> = uiAtlases,
): Promise<OpenOutcome> {
  const id = current ?? a.atlas;
  let ui = await list(uiUrl);
  if (!ui.up) {
    const failed = await start();
    if (failed) return { refused: `embarch-ui did not start: ${failed}` };
    ui = await list(uiUrl);
    if (!ui.up) return { refused: ui.error };
  }
  if (id && !ui.ids.includes(id)) return { refused: "embarch-ui has another project open" };
  const url = openUrl(uiUrl, { ...a, atlas: id });
  return url ? { opened: url } : { refused: "nothing to open" };
}
