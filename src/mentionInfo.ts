import * as fs from "fs/promises";
import * as path from "path";
import { MENTION_LOOKUPS_MAX, MentionInfo, imageSize } from "./wire/outbox";

export const MENTION_READ_MAX_BYTES = 8 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8192;
const IMAGE_HEAD_BYTES = 512 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const LINE_RANGE_RE = /^(.*)#L(\d+)(?:-(\d+))?$/;

async function head(file: string, bytes: number): Promise<Buffer> {
  const h = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await h.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await h.close();
  }
}

function resolveTarget(target: string, cwd: string): { file: string; range?: [number, number] } | null {
  const m = LINE_RANGE_RE.exec(target);
  const rel = m ? m[1] : target;
  if (!rel) return null;
  if (!path.isAbsolute(rel) && !cwd) return null;
  const file = path.resolve(cwd, rel);
  if (!m) return { file };
  const a = Number(m[2]);
  const b = m[3] ? Number(m[3]) : a;
  return a >= 1 && b >= a ? { file, range: [a, b] } : { file };
}

function linesIn(text: string): string[] {
  return text.replace(/\n$/, "").split("\n");
}

async function infoOf(target: string, cwd: string): Promise<MentionInfo> {
  const r = resolveTarget(target, cwd);
  if (!r) return { target, kind: "missing" };
  let st;
  try {
    st = await fs.stat(r.file);
  } catch {
    return { target, kind: "missing" };
  }
  if (st.isDirectory()) {
    const entries = await fs.readdir(r.file).catch(() => []);
    return { target, kind: "folder", path: r.file, entries: entries.length };
  }
  if (!st.isFile()) return { target, kind: "missing" };
  if (IMAGE_EXTENSIONS.has(path.extname(r.file).toLowerCase())) {
    const size = imageSize(new Uint8Array(await head(r.file, IMAGE_HEAD_BYTES)));
    return size ? { target, kind: "image", path: r.file, ...size } : { target, kind: "binary", path: r.file, bytes: st.size };
  }
  const probe = await head(r.file, BINARY_PROBE_BYTES);
  if (probe.includes(0)) return { target, kind: "binary", path: r.file, bytes: st.size };
  if (st.size > MENTION_READ_MAX_BYTES) return { target, kind: "text", path: r.file, chars: st.size, lines: null, bytes: st.size, ...(r.range ? { range: r.range } : {}) };
  const text = await fs.readFile(r.file, "utf8");
  const all = linesIn(text);
  if (!r.range) return { target, kind: "text", path: r.file, chars: text.length, lines: all.length, bytes: st.size };
  const picked = all.slice(r.range[0] - 1, r.range[1]);
  return { target, kind: "text", path: r.file, chars: picked.join("\n").length, lines: picked.length, bytes: st.size, range: r.range };
}

export async function mentionInfo(targets: unknown, cwd: string): Promise<MentionInfo[]> {
  if (!Array.isArray(targets)) return [];
  const wanted = [...new Set(targets.filter((t): t is string => typeof t === "string" && t.length > 0))].slice(0, MENTION_LOOKUPS_MAX);
  return Promise.all(wanted.map((t) => infoOf(t, cwd).catch((): MentionInfo => ({ target: t, kind: "missing" }))));
}
