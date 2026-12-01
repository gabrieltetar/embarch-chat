// The window's newest usage reading per login, from any of its chats on it
// (decisions 99, 126), merged window by window (review F15).

import { EventEmitter } from "events";
import { Usage, mergeUsage, usageOf } from "./usage";

/**
 * The newest reading of each login, by its folder: a chat's `rate_limit_event`
 * is its own login's account, so two logins' numbers never mix (126). Each
 * window is kept as last heard. Events: `changed` (the login's folder).
 */
export class UsageStore extends EventEmitter {
  private byLogin = new Map<string, Usage>();

  /** The newest reading of a login, or null before any chat on it has had a reply. */
  of(login: string): Usage | null {
    return this.byLogin.get(login) ?? null;
  }

  /** A chat on `login` heard a `rate_limit_event`: what it carries replaces what was kept; a window it leaves out stays. */
  take(login: string, info: unknown): void {
    const u = usageOf(info);
    if (!u) return;
    this.byLogin.set(login, mergeUsage(this.of(login), u));
    this.emit("changed", login);
  }
}
