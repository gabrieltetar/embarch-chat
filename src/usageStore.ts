
import { EventEmitter } from "events";
import { Usage, mergeUsage, usageOf } from "./usage";

export class UsageStore extends EventEmitter {
  private byLogin = new Map<string, Usage>();

  of(login: string): Usage | null {
    return this.byLogin.get(login) ?? null;
  }

  take(login: string, info: unknown): void {
    const u = usageOf(info);
    if (!u) return;
    this.byLogin.set(login, mergeUsage(this.of(login), u));
    this.emit("changed", login);
  }
}
