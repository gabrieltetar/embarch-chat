// A chat handed to another login with its whole history (decision 126):
// which logins a chat may move to, and the lines it shows. The move itself
// is a fork (73) under the other login, in the chat's own panel (103);
// extension.ts runs it.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { expandHome } from "./desk/client";
import type { LoginConfig } from "./logins";
import { projectDir } from "./wire/transcript";

/** A login's `projects/` folder: under its `configDir`, else the CLI's default folder. */
export function loginProjectsRoot(login: LoginConfig): string {
  return path.join(login.configDir ? expandHome(login.configDir) : path.join(os.homedir(), ".claude"), "projects");
}

const real = (p: string): string | null => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * Whether two logins keep a folder's transcripts in one place, so the other
 * login's `claude --resume` finds this one's session: both `projects/<folder>`
 * resolve to the same real folder, as `claude-login`'s links make them for
 * EmbArch's folders. A client repo's, kept apart by each login, never does.
 */
export function sharesTranscripts(cwd: string, fromRoot: string, toRoot: string): boolean {
  const a = real(projectDir(cwd, fromRoot));
  return a !== null && a === real(projectDir(cwd, toRoot));
}

/**
 * The logins a chat on `from` in `cwd` may be handed to: every other one
 * that runs on the host and shares the folder's transcripts. None for a
 * container login (122), whose transcripts live in its exchange folder.
 */
export function moveTargets(from: string, cwd: string, logins: Record<string, LoginConfig>, shares = sharesTranscripts): string[] {
  const own = logins[from];
  if (!own || own.container || !cwd) return [];
  const root = loginProjectsRoot(own);
  return Object.entries(logins)
    .filter(([name, l]) => name !== from && !l.container && shares(cwd, root, loginProjectsRoot(l)))
    .map(([name]) => name);
}

/** The line the old chat ends on. */
export function movedAwayNote(to: string): string {
  return `Handed off to ${to}: the conversation carries on there, in this panel. This session stays readable on the list, on its own login.`;
}

/** The line the new session starts with, under the history it carries. */
export function movedHereNote(from: string, to: string, continued: string | null): string {
  return `Handed off from ${from} to ${to}, with the whole conversation.${continued ? ` "${continued}" went on its own, since ${from} stopped the last turn.` : ""}`;
}
