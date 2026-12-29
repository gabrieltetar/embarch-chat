// The rail on the chat's left edge (decision 94): Usage alone at the top
// (99, the owner's P16), and Memory, Promptu, Library, Suggestions and the 💬 side question at the
// bottom, one one-colour SVG icon each (currentColor, like tools.tsx's Glyph), folded like VS Code's activity bar until the
// pointer is on it, when their names show — over an open card too. A click on
// a name opens what it opens and it stays, whatever the pointer does (the
// owner's call, 2026-11-29): the same name again, another name or a click on
// the chat closes it, and Esc. The composer draws the entries
// into it (composer.tsx), since Library's and Suggestions' menus are the draft's;
// this file holds what they open beside the rail: Promptu's card (95) and
// the Memory menu (98).

import type { ComponentChildren, Ref } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { HookRule, MemoryEntry, MemoryOut, MemoryUse, PatternInfo } from "../../src/promptu/cli";
import type { MemoryPass } from "../../src/memoryPass";
import type { PromptuState, PromptuWeek } from "../../src/promptu/service";
import type { Usage, UsageWindow } from "../../src/usage";
import { LIMIT_NAMES, MODEL_LIMITS, USAGE_AMBER, USAGE_RED, expired, iconHit, limitHit, nextReset, resetsIn } from "../../src/usage";
import { useNow } from "./clock";
import { vscodeApi } from "../shared/vscode";

const post = (m: unknown) => vscodeApi.postMessage(m);

/** Each rail entry's icon: 16 px strokes in `currentColor`, so the theme's foreground colour is theirs (decision 94). */
export type RailIcon = "usage" | "limits" | "memory" | "promptu" | "library" | "bulb" | "aside" | "outbox" | "settings";
const RAIL_ICONS: Record<RailIcon, string> = {
  usage: "M2.5 13.5h11 M4.5 13V8 M8 13V3.5 M11.5 13V6",
  // A clock with a return arrow: it goes on by itself once the limit resets (109).
  limits: "M13.5 8A5.5 5.5 0 1 1 11.9 4.1 M12.2 1.8v2.6H9.6 M8 5v3.2l2 1.3",
  memory: "M8 3v10 M8 4.5C8 3.4 7 2.5 5.8 2.5 4.5 2.5 3.6 3.5 3.7 4.7 2.7 5.1 2.2 6.2 2.6 7.2 2 7.9 2 9 2.7 9.7 2.5 10.8 3.3 11.8 4.4 11.8 4.7 12.8 5.7 13.4 6.7 13.2 7.5 13 8 12.4 8 11.5 M8 4.5C8 3.4 9 2.5 10.2 2.5 11.5 2.5 12.4 3.5 12.3 4.7 13.3 5.1 13.8 6.2 13.4 7.2 14 7.9 14 9 13.3 9.7 13.5 10.8 12.7 11.8 11.6 11.8 11.3 12.8 10.3 13.4 9.3 13.2 8.5 13 8 12.4",
  promptu: "M8 1.5c.4 3.6 1.9 5.1 5.5 6.5-3.6 1.4-5.1 2.9-5.5 6.5-.4-3.6-1.9-5.1-5.5-6.5C6.1 6.6 7.6 5.1 8 1.5z",
  library: "M3 2.5v11 M6.5 2.5v11 M10 3l3 10.5 M2 2.5h5 M2 13.5h5",
  aside: "M2.5 3h11v7.5h-6L5 13.5v-3H2.5z",
  outbox: "M11 5.5L6.3 10.2a1.3 1.3 0 0 0 1.8 1.8l5.1-5.1a2.7 2.7 0 0 0-3.8-3.8L4.2 8.3a4.1 4.1 0 0 0 5.8 5.8l3.9-3.9",
  bulb: "M6 12.5h4 M6.5 14.5h3 M8 1.5a4.5 4.5 0 0 0-2.5 8.2c.6.5 1 1.1 1 2h3c0-.9.4-1.5 1-2A4.5 4.5 0 0 0 8 1.5z",
  // An eight-tooth gear (EMB-164).
  settings:
    "M6.7 3.4L6.9 1.6L9.1 1.6L9.3 3.4L10.4 3.8L11.8 2.7L13.3 4.2L12.2 5.6L12.6 6.7L14.4 6.9L14.4 9.1L12.6 9.3L12.2 10.4L13.3 11.8L11.8 13.3L10.4 12.2L9.3 12.6L9.1 14.4L6.9 14.4L6.7 12.6L5.6 12.2L4.2 13.3L2.7 11.8L3.8 10.4L3.4 9.3L1.6 9.1L1.6 6.9L3.4 6.7L3.8 5.6L2.7 4.2L4.2 2.7L5.6 3.8Z M10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0z",
};

function RailGlyph({ name }: { name: RailIcon }) {
  return (
    <svg class="rail-svg" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
      <path d={RAIL_ICONS[name]} />
    </svg>
  );
}

export function RailEntry(p: {
  icon: RailIcon;
  label: string;
  cls: string;
  title: string;
  lit?: boolean;
  count?: number;
  spin?: boolean;
  disabled?: boolean;
  /** A mode toggle, not a menu: `aria-pressed` (the 💬, 57). */
  pressed?: boolean;
  /** What it opens beside the rail shows (a card or a menu): `aria-expanded`, never a pressed toggle (review F8). */
  expanded?: boolean;
  /** The accessible name when it says more than the label: Promptu's lit state (95). */
  ariaLabel?: string;
  btnRef?: Ref<HTMLButtonElement>;
  /** `byKey`: Enter or Space opened it, so what it opens takes the focus (review F10). */
  onClick?: (byKey: boolean) => void;
}) {
  return (
    <button
      ref={p.btnRef}
      class={`rail-entry ${p.cls} ${p.lit ? "lit" : ""} ${p.expanded ? "open" : ""}`}
      title={p.title}
      aria-label={p.ariaLabel ?? p.label}
      {...(p.expanded !== undefined ? { "aria-haspopup": "dialog", "aria-expanded": p.expanded } : {})}
      {...(p.pressed !== undefined ? { "aria-pressed": p.pressed } : {})}
      disabled={p.disabled}
      // The draft keeps the focus, so a menu's keys still come through the input (86).
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => p.onClick?.(e.detail === 0)}
    >
      <span class="rail-icon">
        <RailGlyph name={p.icon} />
        {p.count ? <span class="count">{p.count}</span> : null}
        {p.spin && <span class="spinner" />}
      </span>
      <span class="rail-label">{p.label}</span>
    </button>
  );
}

/**
 * What the rail opens beside it (review F10): a dialog of its own that takes
 * the focus when the keys opened it — never on a click, so typing in the
 * draft goes on — and that Esc closes, the focus going back where it was.
 */
export function RailPop(p: { cls: string; label: string; focusIn: boolean; onClose: () => void; style?: Record<string, string>; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!p.focusIn) return;
    const b = box.current;
    (b?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)") ?? b)?.focus();
  }, []);
  return (
    <div
      class={`rail-pop ${p.cls}`}
      style={p.style}
      ref={box}
      role="dialog"
      aria-label={p.label}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        p.onClose();
      }}
    >
      {p.children}
    </div>
  );
}

const dayOf = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : "");
const whenOf = (iso: string | null | undefined): string => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}`.trim() : "");

/** The icon's marker (95): a sheet waits, or a run was missed. */
export function weekMarked(w: PromptuWeek | null | undefined): boolean {
  return !!w && !("error" in w) && ((w.open > 0 && !!w.sheetWeek) || w.missed);
}

/** The weekly pass in one line (95): last run, next run, a run in progress, a missed one, a waiting sheet with its open count; an error from the binary, one line. */
export function weekLine(w: PromptuWeek): string {
  if ("error" in w) return `Weekly pass: ${w.error}`;
  const parts: string[] = [];
  if (w.running) parts.push("running now");
  else parts.push(w.last ? `last run ${dayOf(w.last.at) || w.last.week}${w.last.status === "ok" ? "" : ` (${w.last.status})`}` : "no run yet");
  if (w.missed) parts.push(`missed since ${whenOf(w.missedSince)}`);
  if (w.next) parts.push(`next ${whenOf(w.next)}`);
  if (w.sheetWeek && w.open > 0) parts.push(`${w.open} open on the ${w.sheetWeek} sheet`);
  return `Weekly pass: ${parts.join(" · ")}`;
}

/**
 * The weekly line (95) and what a click on it does: with a sheet waiting it
 * opens a new chat with the review skill typed, unsent; otherwise it runs the
 * pass, unless one is going, when it only says so. A failed run adds one line.
 */
export function WeekLine(p: { week: PromptuWeek; runError: string | null }) {
  const w = p.week;
  const bad = "error" in w;
  const sheet = !bad && w.open > 0 && !!w.sheetWeek;
  const running = !bad && w.running;
  const act = bad ? null : sheet ? "open" : running ? null : "run";
  const title = sheet ? "Open the sheet in a new chat: the review skill is typed, nothing is sent" : running ? "A weekly pass is running" : "Run the weekly pass now";
  return (
    <>
      {act ? (
        <button class="promptu-week promptu-week-act muted" title={title} onClick={() => post({ t: "promptuWeek", op: act })}>
          {weekLine(w)}
        </button>
      ) : (
        <div class={`promptu-week ${bad ? "warn" : "muted"}`} title={bad ? undefined : title}>
          {weekLine(w)}
        </div>
      )}
      {p.runError && <div class="warn promptu-week-error">{p.runError}</div>}
    </>
  );
}

/**
 * Promptu's card (95), opened by a click on its icon: on or off, what it
 * does, the weekly pass, a pattern for the next prompt, Quick mode — nothing
 * else. The icon itself is not a switch: it lights when the next Enter runs
 * the pass.
 */
export function PromptuCard(p: {
  state: PromptuState;
  lit: boolean;
  forced: string | null;
  onForce: (name: string | null) => void;
  focusIn: boolean;
  onClose: () => void;
}) {
  const s = p.state;
  const off = !s.available;
  return (
    <RailPop cls="promptu-card" label="Promptu" focusIn={p.focusIn} onClose={p.onClose}>
      <label class="promptu-switch">
        <input type="checkbox" checked={s.enabled && !off} disabled={off} onChange={(e) => post({ t: "promptuSettings", enabled: (e.target as HTMLInputElement).checked })} />
        <span>
          <b>Promptu</b> {off ? "not installed" : s.enabled ? "on" : "off"}
        </span>
      </label>
      <div class="muted promptu-what">At the start of a task, Enter turns your prompt into a better one: Promptu asks only what is missing, then writes it into the draft. Nothing is sent until you press Enter again.</div>
      {off && s.why && <div class="warn">{s.why}</div>}
      {!off && s.week && <WeekLine week={s.week} runError={s.weekRunError} />}
      <label class="promptu-row">
        <span>Pattern for the next prompt</span>
        <select disabled={off || !s.enabled} value={p.forced ?? ""} onChange={(e) => p.onForce((e.target as HTMLSelectElement).value || null)}>
          <option value="">Auto — Promptu picks</option>
          {s.patterns.map((x: PatternInfo) => (
            <option key={x.name} value={x.name} title={x.summary}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
      <label class="promptu-switch">
        <input type="checkbox" checked={s.quick} disabled={off || !s.enabled} onChange={(e) => post({ t: "promptuSettings", quick: (e.target as HTMLInputElement).checked })} />
        <span>
          <b>Quick mode</b> <span class="muted">— no questions: every recommendation taken, the prompt still in your draft to check</span>
        </span>
      </label>
    </RailPop>
  );
}

// ------------------------------------------------------------ the Memory menu (98)

/** Each stale flag in words (contract §5's vocabulary; an unknown one shows as it is). */
export const FLAG_TEXT: Record<string, string> = {
  review_by_past: "review-by passed",
  source_missing: "source missing",
  bad_frontmatter: "frontmatter broken",
  no_kind: "no kind",
  no_review_by: "no review-by",
  no_source: "no source",
  no_domain: "no domain",
  unindexed: "not in the index",
  dead_link: "points nowhere",
};

const KIND_ORDER = ["preference", "rule", "trap", "reference", "status"];

export function usedTitle(used: MemoryUse[]): string {
  return used.map((u) => `pre-filled ${u.question} in ${u.pattern}, ${u.date}${u.changed ? " (you changed it)" : ""}`).join("\n");
}

/** Where a click on an entry goes: its file — the index line instead when the file is not there. */
export function entryTarget(e: MemoryEntry, index: string | null): { file: string; line?: number } {
  if (e.flags.includes("dead_link") && index) return { file: index, line: e.line_no ?? undefined };
  if (e.id === "claude-md") return { file: e.file, line: e.line_no ?? undefined };
  return { file: e.file };
}

/**
 * The tree: scope, then domain, then kind (decision 98, SYNTHESIS §9.8).
 * A `CLAUDE.md` contributes its sections as rows, with no kind.
 */
export function memoryTree(d: MemoryOut): Array<{ id: string; label: string; files: string[]; domains: Array<{ name: string | null; kinds: Array<{ kind: string | null; entries: MemoryEntry[] }> }>; count: number; stale: number }> {
  return d.scopes.map((s) => {
    const es = d.entries.filter((e) => e.scope === s.id);
    const order = [...s.domains, null];
    const names = [...new Set(es.map((e) => e.domain))].sort((a, b) => {
      const x = order.indexOf(a);
      const y = order.indexOf(b);
      return (x < 0 ? order.length : x) - (y < 0 ? order.length : y);
    });
    return {
      id: s.id,
      label: s.label,
      files: s.files,
      count: es.length,
      stale: es.filter((e) => e.stale).length,
      domains: names.map((name) => {
        const inDomain = es.filter((e) => e.domain === name);
        const kinds = [...new Set(inDomain.map((e) => e.kind))].sort((a, b) => (a === null ? 99 : KIND_ORDER.indexOf(a)) - (b === null ? 99 : KIND_ORDER.indexOf(b)));
        return { name, kinds: kinds.map((kind) => ({ kind, entries: inDomain.filter((e) => e.kind === kind) })) };
      }),
    };
  });
}

const SCOPE_LABEL: Record<string, string> = { hooks: "Enforced" };

function HookRow({ h }: { h: HookRule }) {
  return (
    <button class={`mem-row hook-row ${h.problem ? "stale" : ""}`} title={`${h.matches ?? h.name}\n${h.file}`} onClick={() => post({ t: "promptuOpen", file: h.file })}>
      <span class="mem-title">{h.name}</span>
      <span class={`mem-flag hook-action ${h.action ?? "none"}`}>{h.action ?? "no action"}</span>
      {h.matches && <span class="muted mem-file">{h.matches}</span>}
      <span class="muted mem-age">{h.applies}</span>
      {h.problem && <span class="mem-flag">{h.problem}</span>}
    </button>
  );
}

const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

function Row({ e, index }: { e: MemoryEntry; index: string | null }) {
  const t = entryTarget(e, index);
  return (
    <button class={`mem-row ${e.stale ? "stale" : ""}`} title={`${e.line ?? e.title}\n${e.file}`} onClick={() => post({ t: "promptuOpen", file: t.file, line: t.line })}>
      <span class="mem-title">{e.title}</span>
      {e.id === "claude-md" && <span class="muted mem-file">{base(e.file)}</span>}
      {e.age_days !== null && <span class="muted mem-age">{e.age_days}d</span>}
      {e.flags.map((f) => (
        <span key={f} class="mem-flag">
          {FLAG_TEXT[f] ?? f}
        </span>
      ))}
      {e.enforced_by && (
        <span class="mem-enforced" role="link" title={`enforced by ${e.enforced_by}`} onClick={(ev) => { ev.stopPropagation(); post({ t: "promptuOpen", file: e.enforced_by! }); }}>
          enforced by {base(e.enforced_by)}
        </span>
      )}
      {e.used.length > 0 && (
        <span class="mem-used" title={usedTitle(e.used)}>
          used ×{e.used.length}
        </span>
      )}
    </button>
  );
}

/** The pass line's words: when it last ran, and whether it is due (98). */
export function passText(p: MemoryPass): string {
  const when = p.last === null ? "no pass recorded" : `last pass ${p.last}${p.days === null ? "" : p.days === 0 ? " (today)" : ` (${p.days} d ago)`}`;
  return `${when}${p.due ? " — due" : ""}`;
}

export function MemoryPanel({ mem, pass, onRefresh, focusIn, onClose }: { mem: { loading: boolean; data?: MemoryOut; error?: string }; pass: MemoryPass | null; onRefresh: () => void; focusIn: boolean; onClose: () => void }) {
  const d = mem.data;
  return (
    <RailPop cls="memory-pop" label="Memory" focusIn={focusIn} onClose={onClose}>
      <div class="mem-head">
        <b>Memory</b>
        {d && (
          <span class="muted">
            {" "}
            · {base(d.project_root)} · {d.counts?.entries ?? d.entries.length} entries, {d.counts?.stale ?? d.entries.filter((e) => e.stale).length} stale
          </span>
        )}
        <button class="icon" title="Read it again" onClick={onRefresh}>
          ↻
        </button>
      </div>
      {pass && (
        <button class={`mem-pass ${pass.due ? "due" : ""}`} title="Start the memory pass in a new chat" onClick={() => post({ t: "memoryPassStart" })}>
          <span>Memory pass</span> <span class="muted">{passText(pass)}</span>
        </button>
      )}
      {mem.loading && !d && (
        <div class="muted">
          <span class="spinner" /> Reading…
        </div>
      )}
      {mem.error && <div class="warn">{mem.error}</div>}
      {d && (
        <div class="mem-tree">
          {memoryTree(d).map((s) => (
            <details key={s.id} open={s.id === "auto"} class="mem-scope">
              <summary>
                {SCOPE_LABEL[s.id] ?? s.label}{" "}
                <span class="muted">
                  {s.id === "hooks" ? (d.hooks ?? []).length : s.count} · {s.id === "hooks" ? (d.hooks ?? []).filter((h) => h.problem).length : s.stale} {s.id === "hooks" ? "with a problem" : "stale"}
                </span>
                {s.id === "user" && (d.used_claude_md?.length ?? 0) > 0 && (
                  <span class="mem-used" title={usedTitle(d.used_claude_md!)}>
                    CLAUDE.md used ×{d.used_claude_md!.length}
                  </span>
                )}
              </summary>
              {s.id === "hooks" && (d.hooks ?? []).map((h) => <HookRow key={h.file} h={h} />)}
              {s.id === "hooks" && (d.hooks ?? []).length === 0 && <div class="muted mem-empty">No hook rules enforced here.</div>}
              {s.id !== "hooks" && s.count === 0 && <div class="muted mem-empty">{s.id === "auto" ? (d.memory.exists ? "No memories yet." : "No auto-memory folder for this project yet.") : "Nothing here."}</div>}
              {s.domains.map((dom) =>
                s.id === "auto" ? (
                  <div key={dom.name ?? "-"} class="mem-domain">
                    <div class="mem-domain-name">{dom.name ?? "No domain"}</div>
                    {dom.kinds.map((k) => (
                      <div key={k.kind ?? "-"} class="mem-kind">
                        <div class="q-head">{k.kind ?? "no kind"}</div>
                        {k.entries.map((e) => (
                          <Row key={e.file} e={e} index={d.memory.index} />
                        ))}
                      </div>
                    ))}
                  </div>
                ) : (
                  dom.kinds.flatMap((k) => k.entries).map((e) => <Row key={`${e.file}:${e.line_no}`} e={e} index={d.memory.index} />)
                ),
              )}
            </details>
          ))}
          <div class="muted mem-note">A click opens the entry's file beside the chat, to read or edit.</div>
        </div>
      )}
    </RailPop>
  );
}

// ------------------------------------------------------------ the Usage card (99)

const pct = (w: UsageWindow) => `${Math.round(w.used * 100)} %`;
/** A window's share in a line: its percent, "reset" past its reset (review F14), or "not reported". */
const share = (w: UsageWindow | null, now: number) => (!w ? "not reported" : expired(w, now) ? "reset" : pct(w));

/** One line for the icon's name and tooltip: each window's share, or that there is no reading. */
export function usageSummary(u: Usage | null, now = Date.now()): string {
  if (!u) return "no reading yet";
  if (iconHit(u, now)) return `${(u.limit && LIMIT_NAMES[u.limit]) || "usage limit"} reached`;
  return `session ${share(u.session, now)}, weekly ${share(u.weekly, now)}`;
}

/**
 * The time a reading shows at, the page drawn again at each reset still
 * ahead, so a window greys by itself when it resets (review F14).
 */
export function useUsageNow(u: Usage | null): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const next = nextReset(u);
    if (next === null) return;
    // A timer's longest wait is about 24 days; a reset further off waits in steps.
    const t = window.setTimeout(() => setTick((n) => n + 1), Math.min(Math.max(0, next - Date.now()) + 250, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [u, tick]);
  return Date.now();
}

/** A clock time, with the day when it is more than a day from now. */
function clock(resetsAt: number, now: number): string {
  const d = new Date(resetsAt * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return Math.abs(resetsAt * 1000 - now) > 86_400_000 ? `${d.toLocaleDateString([], { weekday: "short" })} ${time}` : time;
}

/** When a window resets: in how long, and the clock time (with the day past a day). */
function resetText(resetsAt: number | null, now: number): string {
  if (!resetsAt) return "reset time not reported";
  return `resets ${resetsIn(resetsAt, now)} (${clock(resetsAt, now)})`;
}

/** How old a window's reading is: each keeps its own, as last heard (review F15). */
function heardAgo(at: number, now: number): string {
  const min = Math.max(0, Math.round((now - at) / 60000));
  if (min < 1) return "just now";
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
}

/** One window on the card; past its reset it shows as reset, grey, its bar empty (review F14). */
function UsageRow({ name, w, now, heard }: { name: string; w: UsageWindow | null; now: number; heard: number }) {
  const gone = expired(w, now);
  const level = !w || gone ? "none" : w.used >= USAGE_RED ? "red" : w.used >= USAGE_AMBER ? "amber" : "ok";
  return (
    <div class={`usage-row ${level}`}>
      <div class="usage-head">
        <span>{name}</span>
        <b>{!w ? "not reported" : gone ? "reset" : `${pct(w)} used`}</b>
      </div>
      <div class="usage-bar" aria-hidden="true">
        <span style={{ width: `${w && !gone ? Math.round(w.used * 100) : 0}%` }} />
      </div>
      {w && (
        <div class="muted usage-reset">
          {gone ? `reset at ${clock(w.resetsAt!, now)}; a chat's next reply reports it again` : `${resetText(w.resetsAt, now)} · reported ${heardAgo(w.at ?? heard, now)}`}
        </div>
      )}
    </div>
  );
}

/**
 * The Usage card (99), opened by a click on its icon: the 5-hour session's and the
 * week's share of the Claude plan used, with when each resets, as the
 * newest `rate_limit_event` any chat of this window heard says them.
 */
export function UsageCard(p: { usage: Usage | null; focusIn: boolean; onClose: () => void }) {
  const now = useNow(30_000, true);
  const u = p.usage;
  return (
    <RailPop cls="usage-card" label="Claude plan usage" focusIn={p.focusIn} onClose={p.onClose}>
      <div class="usage-title">
        <b>Claude plan usage</b>
      </div>
      {!u && <div class="muted">No reading yet: Claude Code reports it with a chat's reply, so it shows once a chat of this window has had one.</div>}
      {u && (
        <>
          {limitHit(u, now) && (
            <div class="warn">{u.grace ? "Limit reached — the turn under way is finishing." : `You've hit your ${(u.limit && LIMIT_NAMES[u.limit]) || "usage limit"}.`}</div>
          )}
          <UsageRow name="Session (5 hours)" w={u.session} now={now} heard={u.at} />
          <UsageRow name="Weekly" w={u.weekly} now={now} heard={u.at} />
          {MODEL_LIMITS.map((k) => {
            const w = u.models?.[k];
            return w ? <UsageRow key={k} name={k === "seven_day_opus" ? "Weekly · Opus only" : "Weekly · Sonnet only"} w={w} now={now} heard={u.at} /> : null;
          })}
          <div class="muted usage-note">
            Each window as Claude Code last reported it. The icon turns amber from {Math.round(USAGE_AMBER * 100)} % and red from {Math.round(USAGE_RED * 100)} %{MODEL_LIMITS.some((k) => u.models?.[k]) ? " of the session or the week; a per-model line never colours it" : ""}.
          </div>
        </>
      )}
    </RailPop>
  );
}
