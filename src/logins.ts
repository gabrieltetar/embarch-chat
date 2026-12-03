// Which Claude login and which desk a window's chats use, from the machine's
// settings. Everything here is pure: the extension holds the picked login.

import * as path from "path";
import { expandHome } from "./desk/client";
import { resolveDeskEndpoint } from "./desk/rule";
import type { ContainerConfig, ContainerLogin } from "./containerLogin";

export interface LoginConfig {
  /** Run `claude` with `CLAUDE_CONFIG_DIR` here; absent, the CLI's own default folder. */
  configDir?: string;
  /** Kind `container` (decision 122): its chats run `claude` in the agent container this record describes, and `configDir` is not used. */
  container?: ContainerConfig;
}

export interface DeskConfig {
  url: string;
  tokenPath: string;
  /** Set on every process of a chat on this desk. `~/` is expanded: nothing else would, and the desk's tools read these as paths. */
  env?: Record<string, string>;
}

export interface FolderRule {
  folder: string;
  login: string;
  desk?: string;
}

export const DEFAULT_LOGIN = "work";

/** The first rule whose folder is, or holds, one of the window's folders. */
export function matchFolderRule(rules: FolderRule[], folders: string[]): FolderRule | null {
  for (const r of rules) {
    const base = expandHome(r.folder).replace(/[/\\]+$/, "");
    if (folders.some((f) => f === base || f.startsWith(base + path.sep))) return r;
  }
  return null;
}

/** The picker's login, else the folder rule's, else the default; a name no longer configured counts as unset. */
export function currentLogin(picked: string | undefined, rule: FolderRule | null, logins: Record<string, LoginConfig>): string {
  if (picked && logins[picked]) return picked;
  if (rule && logins[rule.login]) return rule.login;
  return DEFAULT_LOGIN;
}

/** The desk the folder rule names, or null for the default desk. */
export function ruleDesk(rule: FolderRule | null, desks: Record<string, DeskConfig>): DeskConfig | null {
  return (rule?.desk && desks[rule.desk]) || null;
}

/** The desk a folder's chats talk to: the folder rule's desk, else the machine setting's, else the desk's own rule. */
export function folderDeskEndpoint(
  rules: FolderRule[],
  desks: Record<string, DeskConfig>,
  folders: string[],
  setUrl: string | undefined,
  setTokenPath: string | undefined,
  env: Record<string, string | undefined> = process.env,
): { url: string; tokenPath: string } {
  const desk = ruleDesk(matchFolderRule(rules, folders), desks);
  return desk ? { url: desk.url, tokenPath: desk.tokenPath } : resolveDeskEndpoint(setUrl, setTokenPath, env);
}

/** `base` with the login's config folder and the desk's variables applied. */
export function loginEnv(base: NodeJS.ProcessEnv, login: LoginConfig | undefined, desk: DeskConfig | null): NodeJS.ProcessEnv {
  const env = { ...base };
  if (login?.configDir) env.CLAUDE_CONFIG_DIR = expandHome(login.configDir);
  for (const [k, v] of Object.entries(desk?.env ?? {})) env[k] = expandHome(v);
  return env;
}

/** The container a login runs its chats in (`read` reads its record), or null for a login that runs on the host. */
export function loginContainer(login: LoginConfig | undefined, read: (c: ContainerConfig) => ContainerLogin): ContainerLogin | null {
  return login?.container ? read(login.container) : null;
}
