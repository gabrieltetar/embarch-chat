// Which words of a reply are links into the atlas (its UI design §3): an
// address, a finding's id or a document's page, and only one that a record of
// this chat printed. The host reads the records and hands the page their
// addresses and pages; text that is not among them stays text, whatever it
// looks like. Pure, so the node tests run it.

import type { AtlasLinks } from "../../src/atlasLinks";

export type { AtlasLinks };

/** What a link in a reply stands for: a fact or a finding by its address, or a page the chat's replies cited. */
export type AtlasThing = { address: string } | { page: string };
export type AtlasPart = string | { text: string; thing: AtlasThing };

/** An address as the label hook reads one in a message: a kind, then its parts; two joined by "," or "/" are two. */
const ADDRESS = /(?<![\w:/.\-])[a-z]+:(?:(?!->|[,/][a-z]+:)[\w.+/$,@%#!~>:\-])+/g;
/** What ends a sentence, not an address. */
const TRAILING = /[.,:!>#~/]+$/;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);

const pageRes = new WeakMap<AtlasLinks, RegExp | null>();
/** `<doc> p<N>` for the documents the records cite; not a range, whose other pages none may have printed. */
function pageRe(links: AtlasLinks): RegExp | null {
  const got = pageRes.get(links);
  if (got !== undefined) return got;
  const docs = [...new Set(Object.keys(links.pages).map((p) => p.slice(0, p.lastIndexOf(" p"))))].sort((a, b) => b.length - a.length);
  const re = docs.length ? new RegExp(`(?<![\\w.\\-/@:])(${docs.map(escape).join("|")})\\s+p\\.?\\s?(\\d{1,5})(?![\\w]|\\s?[-–—]\\s?p?\\d|\\.\\d)`, "g") : null;
  pageRes.set(links, re);
  return re;
}

/** The text cut at its links; null when it holds none. */
export function atlasParts(text: string, links: AtlasLinks | null): AtlasPart[] | null {
  if (!links) return null;
  const hits: Array<{ at: number; text: string; thing: AtlasThing }> = [];
  for (const m of text.matchAll(ADDRESS)) {
    const a = [m[0], m[0].replace(TRAILING, "")].find((x) => has(links.addresses, x));
    if (a) hits.push({ at: m.index!, text: a, thing: { address: a } });
  }
  const re = pageRe(links);
  for (const m of re ? text.matchAll(re) : []) {
    const page = `${m[1]} p${Number(m[2])}`;
    if (has(links.pages, page) && !hits.some((h) => m.index! < h.at + h.text.length && h.at < m.index! + m[0].length)) hits.push({ at: m.index!, text: m[0], thing: { page } });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.at - b.at);
  const out: AtlasPart[] = [];
  let last = 0;
  for (const h of hits) {
    if (h.at > last) out.push(text.slice(last, h.at));
    out.push({ text: h.text, thing: h.thing });
    last = h.at + h.text.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A code span that is one printed address or page, whole; null for any other. */
export function atlasSpan(code: string, links: AtlasLinks | null): AtlasThing | null {
  const parts = atlasParts(code.trim(), links);
  return parts?.length === 1 && typeof parts[0] !== "string" ? parts[0].thing : null;
}
