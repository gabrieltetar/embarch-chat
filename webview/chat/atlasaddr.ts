export interface AtlasIndex {
  atlas: string | null;
  addresses: Record<string, [string, string]>;
}

export interface MapLink {
  focus: string;
  marks: string[];
  atlas: string | null;
  note: string | null;
}

export interface ChipSpec {
  address: string;
  marks: string[];
  atlas: string | null;
  note: string | null;
  label: string;
  mark: string;
  text: string;
}

export const ADDRESS_KINDS = ["hw", "net", "grp", "feat", "periph", "pin", "dt", "prob", "flight", "req", "code"];
export const NOTE_MAX = 200;

const ADDR = "(?:hw|net|grp|feat|periph|pin|dt|prob|flight|req):[A-Za-z0-9_.+@-]+(?::[A-Za-z0-9_.+@/-]+)?";
const LINK = "(?:https?://[A-Za-z0-9.:\\[\\]-]+/)?#atlas\\?[^\\s<>()\\[\\]`'\"]+";
const SCAN = new RegExp(`(${LINK})|(?<![\\w:/#.-])(${ADDR})`, "g");
const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/$/;

function decode(v: string): string {
  try {
    return decodeURIComponent(v.replace(/\+/g, "%20"));
  } catch {
    return v;
  }
}

export function parseMapLink(url: string, uiUrl?: string): MapLink | null {
  const at = url.indexOf("#atlas?");
  if (at < 0) return null;
  const base = url.slice(0, at);
  if (base && base !== uiUrl && !LOOPBACK.test(base)) return null;
  const params = new Map<string, string>();
  for (const pair of url.slice(at + "#atlas?".length).split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    params.set(pair.slice(0, eq), decode(pair.slice(eq + 1)));
  }
  const focus = params.get("focus");
  if (!focus) return null;
  const marks = (params.get("mark") ?? "").split(",").map((m) => m.trim()).filter(Boolean);
  const note = params.get("note");
  return { focus, marks, atlas: params.get("atlas") || null, note: note ? note.slice(0, NOTE_MAX) : null };
}

function known(index: AtlasIndex, address: string): string | null {
  if (index.addresses[address]) return address;
  let a = address;
  while (a.length > 4 && /[.,;:!?)\/-]$/.test(a)) {
    a = a.slice(0, -1);
    if (index.addresses[a]) return a;
  }
  return null;
}

export function chipForLink(link: MapLink, index: AtlasIndex | null, text: string): ChipSpec | null {
  if (!index) return null;
  const focus = index.addresses[link.focus] ? link.focus : null;
  if (!focus) return null;
  const [label, mark] = index.addresses[focus];
  return { address: focus, marks: link.marks.filter((m) => index.addresses[m]), atlas: link.atlas, note: link.note, label, mark, text };
}

export function chipForAddress(address: string, index: AtlasIndex | null): ChipSpec | null {
  if (!index) return null;
  const a = known(index, address);
  if (!a) return null;
  const [label, mark] = index.addresses[a];
  return { address: a, marks: [], atlas: index.atlas, note: null, label, mark, text: a };
}

export function scanProse(text: string, index: AtlasIndex | null, uiUrl?: string): (string | ChipSpec)[] | null {
  if (!index || !Object.keys(index.addresses).length) return null;
  const out: (string | ChipSpec)[] = [];
  let last = 0;
  let found = 0;
  const re = new RegExp(SCAN.source, "g");
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    let chip: ChipSpec | null = null;
    let used = m[0];
    if (m[1]) {
      const link = parseMapLink(m[1], uiUrl);
      chip = link ? chipForLink(link, index, m[1]) : null;
    } else if (m[2]) {
      chip = chipForAddress(m[2], index);
      if (chip) used = chip.address;
    }
    if (!chip) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(chip);
    found++;
    last = m.index + used.length;
    re.lastIndex = last;
  }
  if (!found) return null;
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function chipLabel(c: ChipSpec, index: AtlasIndex | null): string {
  const net = c.marks.find((m) => m.startsWith("net:"));
  const netLabel = net && index?.addresses[net] ? index.addresses[net][0] : null;
  return `${c.label}${netLabel ? ` · ${netLabel}` : ""}${c.mark ? ` ${c.mark}` : ""}`;
}

export function cardKey(c: { address: string; marks: string[]; atlas: string | null }, theme: string): string {
  return [c.atlas ?? "", c.address, [...c.marks].sort().join(","), theme].join("|");
}
