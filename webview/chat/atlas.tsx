// Atlas citations become links (decision 16). atlas-use cites every
// hardware fact as `<doc_id> p<N>`, or `<board>:<ref>` for wiring; with the
// chat's repo's atlas known (its doc ids and board labels, from the host),
// each citation in Claude's prose opens that page's text or the board's
// entry. A repo without an atlas gets no links, so nothing that merely looks
// like a citation is turned into one.
//
// A 1.0 atlas's links are stricter (its UI design §3): an address, a finding's
// id or a page is one only when a record of this chat printed it, which the
// host reads (src/atlasLinks.ts). The first click previews it under the link;
// the preview's button opens the Atlas tab.

import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AtlasPreview, PreviewRow } from "../../src/atlasLinks";
import { Link } from "../shared/link";
import { MdCtx, codeHooks, inlineHooks } from "../shared/markdown";
import type { HostToChat } from "../shared/protocol";
import { vscodeApi } from "../shared/vscode";
import { AtlasLinks, AtlasThing, atlasParts, atlasSpan } from "./atlasaddr";

export interface AtlasInfo {
  docs: string[];
  boards: string[];
}

let atlas: AtlasInfo | null = null;
let re: RegExp | null = null;

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function setAtlas(info: AtlasInfo | null): void {
  atlas = info && (info.docs.length || info.boards.length) ? info : null;
  if (!atlas) {
    re = null;
    return;
  }
  const alts: string[] = [];
  if (atlas.docs.length) alts.push(`(${atlas.docs.map(esc).sort((a, b) => b.length - a.length).join("|")})\\s+p\\.?\\s?(\\d{1,4})\\b`);
  if (atlas.boards.length) alts.push(`(?<![\\w:/\\\\])(${atlas.boards.map(esc).join("|")}):([A-Za-z][\\w.+/-]*[\\w+])`);
  re = new RegExp(alts.join("|"), "g");
}

/** The hook markdown runs over plain text: citations out, the rest left to it. */
function citations(text: string, _ctx: MdCtx, key: string): ComponentChildren[] | null {
  if (!re) return null;
  const r = new RegExp(re.source, "g");
  const out: ComponentChildren[] = [];
  let last = 0;
  let n = 0;
  const docAlt = atlas!.docs.length > 0;
  for (let m: RegExpExecArray | null; (m = r.exec(text)); ) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const doc = docAlt ? m[1] : undefined;
    const page = docAlt ? m[2] : undefined;
    const boardLabel = docAlt ? m[3] : m[1];
    const ref = docAlt ? m[4] : m[2];
    const label = m[0];
    out.push(
      <Link
        key={`${key}cite${n++}`}
        class="cite"
        title={doc ? `Open ${doc}, page ${page}` : `Open board ${boardLabel}'s entry for ${ref}`}
        onOpen={() => vscodeApi.postMessage(doc ? { t: "atlas", doc, page: Number(page) } : { t: "atlas", board: boardLabel, ref })}
      >
        {label}
      </Link>,
    );
    last = r.lastIndex;
  }
  if (!n) return null;
  if (last < text.length) out.push(text.slice(last));
  // Its text keeps its line breaks: markdown makes them breaks, after the other hooks.
  return out;
}

inlineHooks.push(citations);

// ----------------------------------------------------------------- what a record of this chat printed

let links: AtlasLinks | null = null;
export function setAtlasLinks(l: AtlasLinks | null | undefined): void {
  links = l ?? null;
}

type PreviewReply = Extract<HostToChat, { t: "atlasPreview" }>;
const waiting = new Set<(r: PreviewReply) => void>();
export function atlasPreviewed(r: PreviewReply): void {
  for (const f of [...waiting]) f(r);
}

/** The server's words as the owner reads them: a draft is no fact, and what was not compared is never called fresh. */
const PROV: Record<string, string> = { proposed: "draft" };
const markOf = (r: PreviewRow) => (r.mark === "stale" ? `stale: ${r.files.join(", ") || "a file under it changed"}` : r.mark === "unknown" ? "not compared" : r.mark);

function Preview({ address, p }: { address: string; p: AtlasPreview }) {
  const printedAt = links?.addresses[address];
  return (
    <>
      {printedAt && p.state && printedAt !== p.state && <span class="atlas-line warn">The working tree has moved since this reply: this is what the atlas says now{p.label ? `, at ${p.label}` : ""}.</span>}
      {p.end.state !== "answered" && (
        <span class="atlas-line warn">
          {p.end.state}
          {p.end.why ? `: ${p.end.why}` : ""}
        </span>
      )}
      {p.rows.map((r) => (
        <span key={r.address} class={`atlas-line ${r.prov === "proposed" ? "draft" : ""}`}>
          <b>{r.address}</b> {r.value}{" "}
          <span class="muted">
            {[r.cites.join("; "), PROV[r.prov ?? ""] ?? r.prov ?? "no provenance"].filter(Boolean).join(" · ")} · <span class={r.mark === "fresh" ? "" : "warn"}>{markOf(r)}</span>
          </span>
        </span>
      ))}
      {p.total > p.rows.length && <span class="atlas-line muted">{p.total - p.rows.length} more in the Atlas tab</span>}
    </>
  );
}

/** A printed address: a click opens its preview under it, asked again each time; the preview's button opens the tab. */
function AtlasLink({ address, label }: { address: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<PreviewReply | null>(null);
  useEffect(() => {
    if (!open) return;
    const on = (r: PreviewReply) => {
      if (r.address === address) setReply(r);
    };
    waiting.add(on);
    vscodeApi.postMessage({ t: "atlasPreview", address });
    return () => void waiting.delete(on);
  }, [open, address]);
  return (
    <>
      <Link class="cite atlas" title={`${address}: click for what the atlas says of it`} onOpen={() => (setReply(null), setOpen(!open))}>
        {label}
      </Link>
      {open && (
        <span class="atlas-preview">
          {reply?.preview ? <Preview address={address} p={reply.preview} /> : <span class={`atlas-line ${reply ? "warn" : "muted"}`}>{reply ? `No preview: ${reply.error}` : "Asking the atlas…"}</span>}
          <button class="secondary" onClick={(e) => (e.stopPropagation(), vscodeApi.postMessage({ t: "atlasOpen", address }))}>
            Open in the Atlas tab
          </button>
        </span>
      )}
    </>
  );
}

/** A printed page: a click lists the facts this chat's replies took from it, each a link of its own. */
function PageLink({ page, label }: { page: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Link class="cite atlas" title={`${page}: click for what the atlas's replies here took from it`} onOpen={() => setOpen(!open)}>
        {label}
      </Link>
      {open && (
        <span class="atlas-preview">
          <span class="atlas-line muted">Printed in this chat from {page}:</span>
          {(links?.pages[page] ?? []).map((a) => (
            <span key={a} class="atlas-line">
              <AtlasLink address={a} label={a} />
            </span>
          ))}
        </span>
      )}
    </>
  );
}

const linkOf = (t: AtlasThing, label: string, key: string) => ("page" in t ? <PageLink key={key} page={t.page} label={label} /> : <AtlasLink key={key} address={t.address} label={label} />);

inlineHooks.push((text, _ctx, key) => atlasParts(text, links)?.map((p, i) => (typeof p === "string" ? p : linkOf(p.thing, p.text, `${key}a${i}`))) ?? null);
codeHooks.push((code, key) => {
  const t = atlasSpan(code, links);
  return t && <code key={key}>{linkOf(t, code, `${key}a`)}</code>;
});
