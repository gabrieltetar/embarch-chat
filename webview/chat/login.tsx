// The chat's own login in its header, and a hand-off to another login with
// the whole conversation (decision 126). The chip is the login's label in
// its colour, ⚠ while another login holds the same account (106); a click
// opens the card — Continue on the other login, or Stay. A limit hit or an
// expired sign-in offers the same move in one click.

import { useEffect, useRef, useState } from "preact/hooks";
import type { ChatState } from "../../src/wire/reducer";
import type { LoginView } from "../../src/signIn";
import type { Header } from "../shared/protocol";
import { vscodeApi } from "../shared/vscode";

const post = (m: unknown) => vscodeApi.postMessage(m);

/** The CSS variable VS Code gives a page for a theme colour id: `charts.orange` is `--vscode-charts-orange`. */
export function colorStyle(color: string | null | undefined): Record<string, string> | undefined {
  return color ? { "--login-color": `var(--vscode-${color.replace(/\./g, "-")})` } : undefined;
}

/** Whether the chat has a conversation to carry: a session with a message of the owner's in it. */
const hasConversation = (s: ChatState) => s.timeline.some((id) => s.entries[id]?.kind === "user");

/** The context the other login reads again, uncached, as the header's meter has it. */
function contextWords(s: ChatState): string | null {
  const t = s.context?.totalTokens;
  return typeof t === "number" && t > 0 ? `${Math.round(t / 1000)}K tokens` : null;
}

/** Whether the last turn ended on its login, as the page can tell: a limit hit it waits on, or an expired sign-in. */
const stoppedByLogin = (s: ChatState, login: LoginView) => !!s.limitWait || login.expired;

/** The logins this chat may go to now: its own window's chat, with a conversation, not ended. */
export function moveTargets(login: LoginView | null | undefined, state: ChatState, ours: boolean): Array<{ label: string; color: string | null }> {
  return ours && login?.targets?.length && hasConversation(state) ? login.targets : [];
}

export function LoginChip({ login, state, h, ours }: { login: LoginView; state: ChatState; h: Header | null; ours: boolean }) {
  const [open, setOpen] = useState(false);
  const targets = moveTargets(login, state, ours);
  const waiting = state.loginMove ?? null;
  const shared = login.sameAs.length > 0;
  const tip = [
    `This chat runs on ${login.label}: ${login.account ?? "no account is signed in to it"}.`,
    ...(shared ? [`${login.sameAs.join(" and ")} hold the same account.`] : []),
    waiting ? `It goes to ${waiting} once this turn ends. Click to keep it on ${login.label}.` : targets.length ? "Click to hand it to another login with the whole conversation." : "",
  ]
    .filter(Boolean)
    .join("\n");
  const click = () => {
    if (waiting) post({ t: "cancelMove" });
    else if (targets.length) setOpen(!open);
  };
  return (
    <span class="login-wrap">
      <button
        type="button"
        class={`login-chip ${login.color ? "tinted" : ""} ${waiting ? "moving" : ""}`}
        style={colorStyle(login.color)}
        title={tip}
        aria-haspopup={targets.length && !waiting ? "dialog" : undefined}
        aria-expanded={targets.length && !waiting ? open : undefined}
        disabled={!waiting && !targets.length}
        onClick={click}
      >
        {shared && <span class="warn-mark">⚠ </span>}
        {login.label}
        {waiting && <span> → {waiting} after this turn</span>}
      </button>
      {open && !waiting && <MoveCard login={login} state={state} h={h} targets={targets} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** The chip's card: where the chat goes, what it carries and costs, and whether new chats follow. */
function MoveCard({ login, state, h, targets, onClose }: { login: LoginView; state: ChatState; h: Header | null; targets: Array<{ label: string; color: string | null }>; onClose: () => void }) {
  const [to, setTo] = useState(targets[0].label);
  const [windowToo, setWindowToo] = useState(stoppedByLogin(state, login));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button.primary")?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const ctx = contextWords(state);
  const item = h?.issueKey ? `${h.issueKey} ${h.title}` : (h?.title ?? state.title ?? null);
  return (
    <div class="login-card" role="dialog" aria-label="Hand off to another login" ref={ref}>
      <div class="card-title">Hand off to another login</div>
      {targets.length > 1 ? (
        <div class="login-targets" role="radiogroup" aria-label="Login">
          {targets.map((t) => (
            <label key={t.label} class="login-chip tinted" style={colorStyle(t.color)}>
              <input type="radio" name="login-to" checked={to === t.label} onChange={() => setTo(t.label)} /> {t.label}
            </label>
          ))}
        </div>
      ) : null}
      <div>
        The whole conversation goes from <b>{login.label}</b> to{" "}
        <b class="login-name" style={colorStyle(targets.find((t) => t.label === to)?.color)}>
          {to}
        </b>
        {item ? <>, on {item}</> : null}, in this panel. This session stays on the list, on {login.label}.
      </div>
      {ctx && <div class="muted">{to} reads {ctx} of context again, uncached, on its own quota.</div>}
      {state.busy && <div class="muted">A turn is running: the hand-off goes when it ends, and what you write meanwhile goes with it.</div>}
      <label class="check">
        <input type="checkbox" checked={windowToo} onChange={(e) => setWindowToo((e.target as HTMLInputElement).checked)} /> New chats here use {to} too
      </label>
      <div class="actions">
        <button
          class="primary"
          onClick={() => {
            post({ t: "moveLogin", to, moveWindow: windowToo });
            onClose();
          }}
        >
          Continue on {to}
        </button>
        <button onClick={onClose}>Stay</button>
      </div>
    </div>
  );
}

/**
 * The same move in one click, where the login stopped the chat — a usage
 * limit's line, an expired sign-in's card: no card, and new chats in the
 * window follow, as the old login stopped them too.
 */
export function ContinueOn({ targets }: { targets: Array<{ label: string; color: string | null }> }) {
  return (
    <>
      {targets.map((t) => (
        <button key={t.label} class="login-go" style={colorStyle(t.color)} title={`Hand this chat to ${t.label} with the whole conversation; new chats here use ${t.label} too`} onClick={() => post({ t: "moveLogin", to: t.label, moveWindow: true })}>
          Continue on {t.label}
        </button>
      ))}
    </>
  );
}

/** Under the timeline while a usage limit stopped the chat and another login can take it. */
export function LimitMove({ state, targets }: { state: ChatState; targets: Array<{ label: string; color: string | null }> }) {
  if (!state.limitWait || !targets.length || state.loginMove) return null;
  return (
    <div class="limit-move">
      <span class="muted">The usage limit stopped this chat.</span>
      <ContinueOn targets={targets} />
    </div>
  );
}
