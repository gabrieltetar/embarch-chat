
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { expandHome } from "./desk/client";
import type { LoginConfig } from "./logins";
import { projectDir } from "./wire/transcript";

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

export function sharesTranscripts(cwd: string, fromRoot: string, toRoot: string): boolean {
  const a = real(projectDir(cwd, fromRoot));
  return a !== null && a === real(projectDir(cwd, toRoot));
}

export function moveTargets(from: string, cwd: string, logins: Record<string, LoginConfig>, shares = sharesTranscripts): string[] {
  const own = logins[from];
  if (!own || own.container || !cwd) return [];
  const root = loginProjectsRoot(own);
  return Object.entries(logins)
    .filter(([name, l]) => name !== from && !l.container && shares(cwd, root, loginProjectsRoot(l)))
    .map(([name]) => name);
}

export function movedAwayNote(to: string): string {
  return `Handed off to ${to}: the conversation carries on there, in this panel. This session stays readable on the list, on its own login.`;
}

export function movedHereNote(from: string, to: string, continued: string | null): string {
  return `Handed off from ${from} to ${to}, with the whole conversation.${continued ? ` "${continued}" went on its own, since ${from} stopped the last turn.` : ""}`;
}
