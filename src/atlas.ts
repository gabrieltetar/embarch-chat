// The repo's embarch-atlas, as far as citation links need it (decision 16):
// which doc ids and board labels exist, and which file a citation opens —
// `<doc_id> p<N>` that page's text (`docs/<doc_id>/pages/pNNN.txt`, the card
// when the page has none), `<board>:<ref>` the line naming it in the board's
// nets or parts.

import * as fs from "fs";
import * as path from "path";

export interface AtlasInfo {
  root: string;
  docs: string[];
  boards: string[];
  /** A 1.0 atlas: fact stores, whose replies leave records. A citation is then a link by a record alone (atlasLinks.ts), never by its looks. */
  facts: boolean;
}

const cache = new Map<string, { at: number; info: AtlasInfo | null }>();

function hasAtlas(a: string): boolean {
  return ["docs", "boards", "states"].some((d) => fs.existsSync(path.join(a, d)));
}

/** What the chat says of an embarch-atlas that has no `names` and no `serve`. */
export const TOO_OLD = "the installed embarch-atlas is older than 1.0";

/** Whether the CLI refused a verb it does not know (argparse's own words). */
export const noSuchVerb = (stderr: string, verb: string): boolean => stderr.includes(`invalid choice: '${verb}'`);

/** The main clone's top folder when `top` is a linked worktree (its `.git` file's gitdir, that folder's commondir), else null. */
function mainCloneOf(top: string): string | null {
  try {
    const gitFile = path.join(top, ".git");
    if (!fs.statSync(gitFile).isFile()) return null;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitFile, "utf8"));
    if (!m) return null;
    const gitdir = path.resolve(top, m[1].trim());
    const common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, "commondir"), "utf8").trim());
    return path.basename(common) === ".git" ? path.dirname(common) : null;
  } catch {
    return null;
  }
}

/** The nearest `embarch/atlas` at or above `cwd`; failing that, the main clone's when `cwd` is in a linked worktree. */
export function atlasRoot(cwd: string): string | null {
  let d = cwd;
  for (let i = 0; i < 12 && d && d !== path.dirname(d); i++, d = path.dirname(d)) {
    const a = path.join(d, "embarch", "atlas");
    if (hasAtlas(a)) return a;
    const main = mainCloneOf(d);
    if (main) {
      const ma = path.join(main, "embarch", "atlas");
      return hasAtlas(ma) ? ma : null;
    }
  }
  return null;
}

function dirs(p: string): string[] {
  try {
    return fs
      .readdirSync(p, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** Whether an atlas folder holds a fact store, or a record of a reply from one. */
function hasFacts(root: string): boolean {
  return fs.existsSync(path.join(root, "session", "printed")) || dirs(path.join(root, "states")).some((s) => fs.existsSync(path.join(root, "states", s, "store.json")));
}

export function atlasInfo(cwd: string): AtlasInfo | null {
  if (!cwd) return null;
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < 60000) return hit.info;
  const root = atlasRoot(cwd);
  const info = root ? { root, docs: dirs(path.join(root, "docs")), boards: dirs(path.join(root, "boards")), facts: hasFacts(root) } : null;
  cache.set(cwd, { at: Date.now(), info });
  return info;
}

export interface AtlasTarget {
  file: string;
  line?: number;
}

/** The file (and line) a citation opens, or null when the atlas has nothing for it. */
export function citationTarget(info: AtlasInfo, c: { doc?: string; page?: number; board?: string; ref?: string }): AtlasTarget | null {
  if (c.doc && info.docs.includes(c.doc)) {
    const dir = path.join(info.root, "docs", c.doc);
    if (c.page) {
      const page = path.join(dir, "pages", `p${String(c.page).padStart(3, "0")}.txt`);
      if (fs.existsSync(page)) return { file: page };
    }
    const card = path.join(dir, "card.md");
    return fs.existsSync(card) ? { file: card } : null;
  }
  if (c.board && c.ref && info.boards.includes(c.board)) {
    const dir = path.join(info.root, "boards", c.board);
    const want = new RegExp(`(^|[^\\w])${c.ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w]|$)`);
    for (const name of ["nets.md", "parts.md"]) {
      const f = path.join(dir, name);
      let text: string;
      try {
        text = fs.readFileSync(f, "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      const i = lines.findIndex((l) => want.test(l));
      if (i >= 0) return { file: f, line: i + 1 };
    }
    const nets = path.join(dir, "nets.md");
    return fs.existsSync(nets) ? { file: nets } : null;
  }
  return null;
}
