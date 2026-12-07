import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Link } from "../shared/link";
import { MdCtx, inlineHooks, linkHooks, codeHooks } from "../shared/markdown";
import { vscodeApi } from "../shared/vscode";
import { AtlasIndex, ChipSpec, cardKey, chipForAddress, chipForLink, chipLabel, parseMapLink, scanProse } from "./atlasaddr";

export interface CardReply {
  t: "atlasCard";
  key: string;
  card?: AtlasCardDoc;
  error?: string;
}

export interface OpenReply {
  t: "atlasOpened";
  key: string;
  error?: string;
}

interface Why {
  text: string;
  prov: string | null;
  cite: string | null;
}

interface Probe {
  net: { id: string; kind: string; pins: { part: string; pin: string; role: string }[]; more: number } | null;
  firmware: { pin: string; periph: string | null; use: string | null; node: string | null; from: string }[];
  ground: { part: string; net: string } | null;
  nearby_sheet: string[];
  placement: { side: string | null; nearby: { part: string; mm: number }[]; note?: string } | null;
}

export interface AtlasCardDoc {
  address: string;
  was: string | null;
  atlas: { id: string; commit: string; current: boolean; asked: string | null; stale: string[] };
  label: string;
  kind: string;
  title: string;
  why: Why[];
  probe: Probe | null;
  flight: { text: string }[];
  problems: { id: string; text: string }[];
  board_entry: { file: string; line: number } | null;
  svg: string | null;
}

let index: AtlasIndex | null = null;
let uiBase = "";
const results = new Map<string, CardReply>();
const cardListeners = new Map<string, Set<(r: CardReply) => void>>();
const openListeners = new Map<string, Set<(r: OpenReply) => void>>();

export function setAtlasIndex(i: AtlasIndex | null | undefined, ui: string): void {
  index = i && Object.keys(i.addresses).length ? i : null;
  uiBase = ui;
}

export function atlasIndex(): AtlasIndex | null {
  return index;
}

export function atlasCardReply(m: CardReply): void {
  results.set(m.key, m);
  cardListeners.get(m.key)?.forEach((f) => f(m));
}

export function atlasOpenReply(m: OpenReply): void {
  openListeners.get(m.key)?.forEach((f) => f(m));
}

function theme(): "dark" | "light" {
  return document.body.classList.contains("vscode-light") || document.body.classList.contains("vscode-high-contrast-light") ? "light" : "dark";
}

const PROV: Record<string, string> = { "llm-unverified": "proposed", deterministic: "rule" };
const short = (a: string) => a.split(":").pop() ?? a;

function listen<T>(map: Map<string, Set<(r: T) => void>>, key: string, f: (r: T) => void): () => void {
  const set = map.get(key) ?? new Set();
  set.add(f);
  map.set(key, set);
  return () => set.delete(f);
}

function CardBody({ c, onOpen }: { c: AtlasCardDoc; onOpen: () => void }) {
  const state = c.atlas.stale.length ? `stale: ${c.atlas.stale[0]}` : "fresh";
  const p = c.probe;
  const entry = c.kind === "part" || c.kind === "net" ? c.address.split(":") : null;
  return (
    <span class="atlas-card-body">
      <span class="atlas-card-head">
        <b>{c.label}</b> · {c.title}
        <span class={`atlas-card-state ${c.atlas.stale.length ? "stale" : ""}`}>
          {c.atlas.id} · {state}
        </span>
      </span>
      {!c.atlas.current && c.atlas.asked ? <span class="atlas-card-line">written for {c.atlas.asked}; showing {c.atlas.id}</span> : null}
      {c.was ? <span class="atlas-card-line">was {c.was}</span> : null}
      {c.svg ? (
        <img
          class="atlas-crop"
          alt={`map around ${c.label}`}
          title="Open in the atlas"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(c.svg)}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        />
      ) : null}
      {c.why.map((w, i) => (
        <span key={`w${i}`} class="atlas-card-line">
          {w.text}{" "}
          <span class="atlas-card-tag">
            [{PROV[w.prov ?? ""] ?? w.prov}
            {w.cite ? ` · ${w.cite}` : ""}]
          </span>
        </span>
      ))}
      {p?.net ? (
        <span class="atlas-card-line">
          Net {short(p.net.id)} ({p.net.kind}): {p.net.pins.map((x) => `${short(x.part)} ${x.role}`).join(", ")}
          {p.net.more ? `, +${p.net.more}` : ""}
        </span>
      ) : null}
      {(p?.firmware ?? []).map((f, i) => (
        <span key={`f${i}`} class="atlas-card-line">
          Firmware: {f.use ?? "?"} on {short(f.pin)}
          {f.periph ? `, ${short(f.periph)}` : ""}
          {f.node ? `, node ${short(f.node)}` : ""}
          {f.from !== "current" ? ` (${f.from})` : ""}
        </span>
      ))}
      {p?.ground ? <span class="atlas-card-line">Reference: nearest ground test point {short(p.ground.part)} ({short(p.ground.net)})</span> : null}
      {p && p.nearby_sheet.length ? <span class="atlas-card-line">Nearby on the sheet: {p.nearby_sheet.map(short).join(", ")}</span> : null}
      {c.kind === "part" ? (
        <span class="atlas-card-line">
          Side:{" "}
          {p?.placement?.side
            ? `${p.placement.side}${p.placement.nearby.length ? `; nearby, same side: ${p.placement.nearby.map((n) => `${short(n.part)} (${n.mm} mm)`).join(", ")}` : ""}`
            : `not known: ${p?.placement?.note ?? "the atlas has read no board layout"}`}
        </span>
      ) : null}
      {c.flight.map((f, i) => (
        <span key={`fl${i}`} class="atlas-card-line flight">
          In flight: {f.text}
        </span>
      ))}
      {c.problems.map((x) => (
        <span key={x.id} class="atlas-card-line problem">
          {x.id}: {x.text}
        </span>
      ))}
      <span class="atlas-card-actions">
        <button class="secondary" onClick={(e) => (e.stopPropagation(), onOpen())}>
          Open in the atlas
        </button>
        {entry && c.board_entry ? (
          <button class="secondary" onClick={(e) => (e.stopPropagation(), vscodeApi.postMessage({ t: "atlas", board: entry[1], ref: entry[2] }))}>
            Open the board entry
          </button>
        ) : null}
        <button class="secondary" onClick={(e) => (e.stopPropagation(), void navigator.clipboard?.writeText(c.address))}>
          Copy address
        </button>
      </span>
    </span>
  );
}

export function AtlasChip({ spec }: { spec: ChipSpec }) {
  const th = theme();
  const key = cardKey(spec, th);
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<CardReply | null>(results.get(key) ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => listen(cardListeners, key, setReply), [key]);
  useEffect(() => listen(openListeners, key, (r: OpenReply) => setNotice(r.error ?? null)), [key]);
  const ask = { address: spec.address, marks: spec.marks, atlas: spec.atlas, note: spec.note };
  const openUi = () => {
    setNotice(null);
    vscodeApi.postMessage({ t: "atlasOpen", key, ...ask, theme: th });
  };
  const toggle = () => {
    if (!open && !results.get(key)) vscodeApi.postMessage({ t: "atlasCard", key, ...ask, theme: th });
    setOpen(!open);
  };
  return (
    <span class="atlas-chip-wrap">
      <Link class="atlas-chip" title={`${spec.address}: click for a preview, then open it in the atlas`} onOpen={toggle}>
        ◈ {chipLabel(spec, index)}
      </Link>
      {open ? (
        <span class="atlas-card" data-address={spec.address}>
          {reply?.card ? (
            <CardBody c={reply.card} onOpen={openUi} />
          ) : reply?.error ? (
            <span class="atlas-card-body">
              <span class="atlas-card-line">no preview: {reply.error}</span>
              <span class="atlas-card-actions">
                <button class="secondary" onClick={(e) => (e.stopPropagation(), openUi())}>
                  Open in the atlas
                </button>
              </span>
            </span>
          ) : (
            <span class="atlas-card-body">
              <span class="atlas-card-line">reading {spec.address} from the atlas…</span>
            </span>
          )}
          {notice ? <span class="atlas-card-line notice">{notice}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

function prose(text: string, _ctx: MdCtx, key: string): ComponentChildren[] | null {
  const parts = scanProse(text, index, uiBase);
  if (!parts) return null;
  return parts.map((p, i) => (typeof p === "string" ? p : <AtlasChip key={`${key}ac${i}`} spec={p} />));
}

function link(url: string, key: string): ComponentChildren | null {
  const l = parseMapLink(url, uiBase);
  const spec = l ? chipForLink(l, index, url) : null;
  return spec ? <AtlasChip key={`${key}acl`} spec={spec} /> : null;
}

function code(text: string, key: string): ComponentChildren | null {
  const t = text.trim();
  const l = t.includes("#atlas?") ? parseMapLink(t, uiBase) : null;
  const spec = l ? chipForLink(l, index, t) : chipForAddress(t, index);
  return spec && (l || spec.address === t) ? <AtlasChip key={`${key}acc`} spec={spec} /> : null;
}

export function stepChip(input: Record<string, unknown> | undefined, tool: string): ChipSpec | null {
  if (!index || !input) return null;
  const name = tool.split("__").pop() ?? tool;
  if (!["map_link", "why", "group", "near", "card"].includes(name)) return null;
  const raw = input.entities ?? input.address ?? input.entity ?? input.query ?? input.query_text;
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") return null;
  return chipForAddress(first.trim(), index);
}

inlineHooks.push(prose);
linkHooks.push(link);
codeHooks.push(code);
