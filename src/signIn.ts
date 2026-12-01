// A login whose sign-in has expired is signed in again from the chat
// (decision 125). When the CLI cannot refresh a login's token — its refresh
// token was refused — every `claude` on that login fails at once with "Failed
// to authenticate: OAuth session expired and could not be refreshed"
// [measured CLI 2.1.322, 2026-11-29], and only a browser sign-in into that
// login's folder mends it. A chat's `claude` runs without a terminal and
// cannot run one, so the window marks the login, every chat on it shows a
// card on top with Sign in again, and the button opens a terminal running
// `claude auth login` on that login's folder. The mark goes once the login's
// credentials are written again with a token not due, or a turn on it
// answers.
//
// The same button is in each chat's settings menu at all times, with the
// account the login's folder holds, for a sign-in that picked the wrong
// account.

import { EventEmitter } from "events";
import * as fs from "fs";
import * as path from "path";
import { refreshDue, tokenExpiry } from "./loginGate";

/** How often a marked login's credentials file is looked at: a stat, read only once it changed. */
export const SIGN_IN_POLL_MS = 2000;

/**
 * The CLI's words for a login it cannot use. The first is measured (CLI
 * 2.1.322, a warm-up's error and a chat turn's reply); the "/login" ones are
 * the CLI's wording for a folder with no login [assumed: not seen on this wire].
 */
const SIGNED_OUT_TEXT = /OAuth session expired|could not be refreshed|Failed to authenticate|Not logged in|Please run \/login/i;

/** Whether an error's text is the CLI's for a login that needs a sign-in. */
export function isSignedOutText(text: string | null | undefined): boolean {
  return !!text && SIGNED_OUT_TEXT.test(text);
}

/**
 * A line that is the CLI's sign-in failure: the reply it makes up in place
 * of Claude's, `error: "authentication_failed"` [measured CLI 2.1.322]. The
 * words alone count only in a made-up reply: Claude quoting them is not one.
 */
export function isSignInError(o: { type?: unknown; error?: unknown; message?: unknown }): boolean {
  if (o.type !== "assistant") return false;
  if (o.error === "authentication_failed") return true;
  const m = o.message as { model?: unknown; content?: unknown } | undefined;
  if (m?.model !== "<synthetic>" || !Array.isArray(m.content)) return false;
  return m.content.some((b) => !!b && (b as { type?: unknown }).type === "text" && isSignedOutText(String((b as { text?: unknown }).text)));
}

/** What a chat shows of its login: the card while it needs a sign-in, and the settings menu's Login section. */
export interface LoginView {
  /** The login's name in `embarchChat.logins`; "default" for the CLI's own folder with no setting naming it. */
  label: string;
  /** The account its folder holds, "email (organisation)", or null with none. */
  account: string | null;
  /** The other logins holding the same account (106): a sign-in that picked the wrong one. */
  sameAs: string[];
  /** Its sign-in has expired: the card shows. */
  expired: boolean;
  /** A sign-in started from here is waiting on the terminal. */
  signing: boolean;
  /** Its colour, a theme colour id, or null: the header's chip and the status item (126). */
  color?: string | null;
  /** The logins this chat may be handed to with its whole history (126): none for another window's chat, a container, or a folder whose transcripts the logins keep apart. */
  targets?: Array<{ label: string; color: string | null }>;
}

interface Watch {
  /** The credentials file's mtime when it was marked or the sign-in started; null without one. */
  mtime: number | null;
  expired: boolean;
  signing: boolean;
}

export interface SignInDeps {
  /** For tests: the credentials file's mtime and the token's expiry, by login folder; the clock. */
  mtime?: (dir: string) => number | null;
  expiry?: (dir: string) => number | null;
  now?: () => number;
  pollMs?: number;
  log?: (line: string) => void;
}

function credentialsMtime(dir: string): number | null {
  try {
    return fs.statSync(path.join(dir, ".credentials.json")).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * The window's logins that need a sign-in, by folder. Events: `changed`
 * (dir — what a chat on that login shows moved) and `signedIn` (dir — its
 * credentials were written again with a fresh token, or a turn on it
 * answered: a message the expiry stopped may go again).
 */
export class SignIns extends EventEmitter {
  private watched = new Map<string, Watch>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private deps: SignInDeps = {}) {
    super();
  }

  private mtime(dir: string): number | null {
    return (this.deps.mtime ?? credentialsMtime)(dir);
  }

  private fresh(dir: string): boolean {
    return !refreshDue((this.deps.expiry ?? tokenExpiry)(dir), (this.deps.now ?? Date.now)());
  }

  /** Whether the login's sign-in has expired: its chats show the card, and no warm-up runs for it (105). */
  expired(dir: string): boolean {
    return this.watched.get(dir)?.expired ?? false;
  }

  /** Whether a sign-in started from a chat waits on its terminal. */
  signing(dir: string): boolean {
    return this.watched.get(dir)?.signing ?? false;
  }

  /** The CLI said the login cannot be used: a warm-up's error or a chat turn's reply. */
  mark(dir: string, why: string): void {
    const w = this.watched.get(dir);
    if (w?.expired) return;
    this.deps.log?.(`login ${dir}: the sign-in has expired (${why})`);
    this.watched.set(dir, { mtime: w ? w.mtime : this.mtime(dir), expired: true, signing: w?.signing ?? false });
    this.emit("changed", dir);
    this.poll();
  }

  /** A sign-in was started in a terminal: the mark goes once its credentials are written. */
  started(dir: string): void {
    const w = this.watched.get(dir);
    this.watched.set(dir, { mtime: this.mtime(dir), expired: w?.expired ?? false, signing: true });
    this.emit("changed", dir);
    this.poll();
  }

  /** A turn on the login answered: whatever was marked, it signs in. */
  answered(dir: string): void {
    if (this.watched.get(dir)?.expired) this.clear(dir, "a turn on it answered");
  }

  /**
   * Looks at each watched login once: written again since it was marked or
   * the sign-in started, with a token not due, it is signed in. The file's
   * change is what counts, so a token the server refused before its expiry
   * still waits for the new sign-in.
   */
  check(): void {
    for (const [dir, w] of [...this.watched]) {
      if (this.mtime(dir) === w.mtime || !this.fresh(dir)) continue;
      this.clear(dir, "its credentials were written again");
    }
  }

  private clear(dir: string, why: string): void {
    const w = this.watched.get(dir);
    if (!w) return;
    this.watched.delete(dir);
    this.deps.log?.(`login ${dir}: signed in (${why})`);
    this.emit("changed", dir);
    if (w.expired) this.emit("signedIn", dir);
    if (!this.watched.size) this.stop();
  }

  private poll(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), this.deps.pollMs ?? SIGN_IN_POLL_MS);
    this.timer.unref?.();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.stop();
    this.watched.clear();
  }
}

/** `claude auth login`, as a terminal runs it: the CLI's path quoted for a POSIX shell, or PowerShell's call operator on Windows. */
export function signInCommand(claudePath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `& '${claudePath.replace(/'/g, "''")}' auth login`;
  return /^[\w./~-]+$/.test(claudePath) ? `${claudePath} auth login` : `'${claudePath.replace(/'/g, "'\\''")}' auth login`;
}
