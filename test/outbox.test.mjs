import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const require = createRequire(import.meta.url);
const core = require("../test-out/core.js");

const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n) => [n & 255, (n >>> 8) & 255];
const le24 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const bytes = (...parts) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

const png = (w, h) => bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(13), "IHDR", be32(w), be32(h), [8, 6, 0, 0, 0]);
const gif = (w, h) => bytes("GIF89a", le16(w), le16(h), [0, 0, 0]);
const jpeg = (w, h) => bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], "JFIF\0", new Array(9).fill(0), [0xff, 0xc0, 0x00, 0x11, 0x08], [(h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255], new Array(12).fill(0));
const webpX = (w, h) => bytes("RIFF", be32(0), "WEBP", "VP8X", be32(10), [0, 0, 0, 0], le24(w - 1), le24(h - 1));
const webpL = (w, h) => {
  const [a, b] = [w - 1, h - 1];
  return bytes("RIFF", be32(0), "WEBP", "VP8L", be32(0), [0x2f, a & 0xff, ((a >> 8) & 0x3f) | ((b & 0x3) << 6), (b >> 2) & 0xff, (b >> 10) & 0xf], [0, 0, 0, 0, 0]);
};
const webpLossy = (w, h) => bytes("RIFF", be32(0), "WEBP", "VP8 ", be32(0), [0, 0, 0, 0x9d, 0x01, 0x2a], le16(w), le16(h), [0, 0]);

test("tokens are estimated at 3.5 characters each and written short: 999, 1.5K, 12K, 1M", () => {
  assert.equal(core.textTokens(""), 0);
  assert.equal(core.textTokens("abc"), 1);
  assert.equal(core.textTokens("a".repeat(35)), 10);
  assert.deepEqual([999, 1500, 9960, 12_400, 200_000, 1_000_000, 1_250_000].map(core.tokensText), ["999", "1.5K", "10K", "12K", "200K", "1M", "1.3M"]);
});

test("an image costs a token per 28-pixel patch, scaled to 2576 px on its long edge and 3.75 megapixels, at most 4784", () => {
  assert.equal(core.imageTokens(1920, 1080), 69 * 39);
  assert.equal(core.imageTokens(2576, 1456), 4784);
  assert.equal(core.imageTokens(4000, 3000), 4784);
  assert.equal(core.imageTokens(10, 10), 1);
  assert.equal(core.imageTokens(0, 100), 0);
  assert.ok(core.imageTokens(6000, 400) < 4784, "a long strip is scaled by its edge, not capped");
});

test("an image's size is read from its first bytes: PNG, GIF, JPEG and the three WebP kinds; anything else is unknown", () => {
  assert.deepEqual(core.imageSize(png(1920, 1080)), { width: 1920, height: 1080 });
  assert.deepEqual(core.imageSize(gif(320, 240)), { width: 320, height: 240 });
  assert.deepEqual(core.imageSize(jpeg(800, 600)), { width: 800, height: 600 });
  assert.deepEqual(core.imageSize(webpX(1000, 500)), { width: 1000, height: 500 });
  assert.deepEqual(core.imageSize(webpL(300, 200)), { width: 300, height: 200 });
  assert.deepEqual(core.imageSize(webpLossy(640, 480)), { width: 640, height: 480 });
  assert.equal(core.imageSize(bytes("not an image at all")), null);
  assert.equal(core.imageSize(new Uint8Array(0)), null);
  assert.deepEqual(core.imageSizeOfBase64(Buffer.from(png(64, 32)).toString("base64")), { width: 64, height: 32 });
  assert.equal(core.imageSizeOfBase64("%%% not base64"), null);
});

test("@-mentions in a draft: bare paths and quoted ones, each once, never an address inside a word", () => {
  assert.deepEqual(core.mentionsIn('see @src/a.c and @"my dir/b.txt" plus me@mail.com, then @src/a.c#L2-4 and @src/a.c'), [
    { raw: "@src/a.c", target: "src/a.c" },
    { raw: '@"my dir/b.txt"', target: "my dir/b.txt" },
    { raw: "@src/a.c#L2-4", target: "src/a.c#L2-4" },
  ]);
  assert.deepEqual(core.mentionsIn("@start of the draft"), [{ raw: "@start", target: "start" }]);
  assert.deepEqual(core.mentionsIn("no mentions here"), []);
});

test("dropping a mention takes it and one space out, wherever it is; restoring puts it back at the end, once", () => {
  assert.equal(core.dropMention("see @a now", "@a"), "see now");
  assert.equal(core.dropMention("see @a", "@a"), "see");
  assert.equal(core.dropMention("@a now", "@a"), "now");
  assert.equal(core.dropMention("x\n@a y", "@a"), "x\ny");
  assert.equal(core.dropMention("x @a\ny", "@a"), "x\ny");
  assert.equal(core.dropMention("@a @a twice", "@a"), "twice");
  assert.equal(core.dropMention("keep @ab and @a.c", "@a"), "keep @ab and @a.c", "only the whole mention");
  assert.equal(core.dropMention('read @"my dir/b.txt" please', '@"my dir/b.txt"'), "read please");
  assert.equal(core.restoreMention("see", "@a"), "see @a");
  assert.equal(core.restoreMention("see ", "@a"), "see @a");
  assert.equal(core.restoreMention("", "@a"), "@a");
  assert.equal(core.restoreMention("see @a now", "@a"), "see @a now", "already there");
});

test("a draft is a message, a command, one the panel answers, a side question, or empty", () => {
  assert.equal(core.draftKind("", false, true), "empty");
  assert.equal(core.draftKind("  hi ", false, true), "message");
  assert.equal(core.draftKind("/compact", false, true), "command");
  assert.equal(core.draftKind("/copy 2", false, true), "page");
  assert.equal(core.draftKind("/rewind", false, false), "page");
  assert.equal(core.draftKind("/mcp", false, true), "page");
  assert.equal(core.draftKind("/mcp", false, false), "command", "only a chat this window runs answers /mcp itself");
  assert.equal(core.draftKind("/remote-control phone", false, true), "page");
  assert.equal(core.draftKind("/btw which port?", false, true), "aside");
  assert.equal(core.draftKind("which port?", true, true), "aside");
  assert.equal(core.draftKind("", true, true), "aside");
});

const SEL = { kind: "selection", path: "/work/x/src/main.c", startLine: 10, endLine: 12, text: "int a;\nint b;\nint c;", label: "src/main.c#L10-12" };
const TERM = { name: "west build", index: 0, pid: 4101 };
const IMG = { id: 1, mediaType: "image/png", data: "", width: 1920, height: 1080 };
const TEXT_INFO = { target: "src/util.c", kind: "text", path: "/work/x/src/util.c", chars: 700, lines: 30, bytes: 700 };
const input = (over = {}) => ({
  text: "why does @src/util.c fail?",
  aside: false,
  ours: true,
  images: [IMG],
  terminals: [TERM],
  editor: SEL,
  editorOff: false,
  editorSent: false,
  mentions: { "src/util.c": TEXT_INFO },
  dropped: [],
  off: [],
  pastes: [],
  ...over,
});
const byKind = (o) => Object.fromEntries(o.rows.map((r) => [r.kind, r.status]));

test("a message carries the selection, the terminal, the image and the @ file, each with its estimate; the terminal's is unknown until it goes", () => {
  const o = core.outbox(input());
  assert.equal(o.draft, "message");
  assert.deepEqual(byKind(o), { selection: "goes", terminal: "goes", image: "goes", mention: "goes" });
  const row = (k) => o.rows.find((r) => r.kind === k);
  assert.equal(row("selection").tokens, core.textTokens(core.ideBlock(SEL)), "the block Claude Code sends, wording included");
  assert.equal(row("selection").detail, "3 lines");
  assert.equal(row("terminal").tokens, null);
  assert.equal(row("image").tokens, core.imageTokens(1920, 1080));
  assert.equal(row("image").label, "PNG 1920×1080");
  assert.equal(row("mention").tokens, core.charTokens(700));
  assert.equal(row("mention").detail, "30 lines");
  assert.equal(o.words.tokens, core.textTokens("why does @src/util.c fail?"));
  assert.equal(o.tokens, row("selection").tokens + row("image").tokens + row("mention").tokens + o.words.tokens);
  assert.equal(o.unknown, 1);
  assert.equal(o.going, 4);
  assert.equal(o.sendable, true);
});

test("what is off stays listed and is left out of the total; an editor item already sent shows as sent and costs nothing", () => {
  const o = core.outbox(input({ off: [core.imageRowKey(IMG), core.terminalRowKey(TERM)], editorSent: true }));
  assert.deepEqual(byKind(o), { selection: "sent", terminal: "off", image: "off", mention: "goes" });
  assert.equal(o.going, 1);
  assert.equal(o.unknown, 0);
  assert.equal(o.tokens, core.charTokens(700) + o.words.tokens);
  const dismissed = core.outbox(input({ editorOff: true }));
  assert.equal(byKind(dismissed).selection, "off", "× on the chip is the same as off");
});

test("a command goes alone: the selection and terminals wait, images and @ files still go", () => {
  const o = core.outbox(input({ text: "/review @src/util.c" }));
  assert.equal(o.draft, "command");
  assert.deepEqual(byKind(o), { selection: "waits", terminal: "waits", image: "goes", mention: "goes" });
});

test("a command the panel answers and a side question send nothing with them: everything waits, and no @ file is listed", () => {
  const page = core.outbox(input({ text: "/copy" }));
  assert.deepEqual(byKind(page), { selection: "waits", terminal: "waits", image: "waits" });
  assert.equal(page.words, null);
  assert.equal(page.sendable, true);
  const aside = core.outbox(input({ text: "which port @src/util.c?", aside: true }));
  assert.deepEqual(byKind(aside), { selection: "waits", terminal: "waits", image: "waits" });
  assert.equal(aside.sendable, true);
  assert.equal(core.outbox(input({ text: "", aside: true })).sendable, false, "an empty side question asks nothing");
});

test("with no words, only an image or a terminal that is on sends; the editor item alone never does", () => {
  assert.equal(core.outbox(input({ text: "", terminals: [] })).sendable, true);
  assert.equal(core.outbox(input({ text: "", terminals: [], off: [core.imageRowKey(IMG)] })).sendable, false);
  assert.equal(core.outbox(input({ text: "", images: [], off: [core.terminalRowKey(TERM)] })).sendable, false);
  assert.equal(core.outbox(input({ text: "", images: [], terminals: [] })).sendable, false);
});

test("an @ that names nothing on disk is just text; a dropped mention is listed off until it is back in the draft", () => {
  const missing = core.outbox(input({ text: "ask @nobody", mentions: { nobody: { target: "nobody", kind: "missing" } } }));
  assert.equal(missing.rows.some((r) => r.kind === "mention"), false);
  const unasked = core.outbox(input({ text: "ask @src/other.c", mentions: {} }));
  assert.equal(unasked.rows.some((r) => r.kind === "mention"), false, "not listed before the host says what it is");
  const m = { raw: "@src/util.c", target: "src/util.c" };
  const dropped = core.outbox(input({ text: "why does fail?", dropped: [m] }));
  const row = dropped.rows.find((r) => r.kind === "mention");
  assert.deepEqual([row.status, row.on, row.mention], ["off", false, m]);
  const back = core.outbox(input({ dropped: [m] }));
  assert.deepEqual(back.rows.filter((r) => r.kind === "mention").map((r) => r.status), ["goes"], "once, as it goes");
});

test("a long paste adds its marking to the words' estimate", () => {
  const paste = "line\n".repeat(10).trim();
  const plain = core.outbox(input({ text: `look: ${paste}` }));
  const marked = core.outbox(input({ text: `look: ${paste}`, pastes: [paste] }));
  assert.equal(marked.words.pastes, 1);
  assert.ok(marked.words.tokens > plain.words.tokens);
});

test("an @ file's facts come from disk: text with its lines or a range, an image's size, a folder's entries, binary or missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "outbox-"));
  try {
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "a.c"), "one\ntwo\nthree\n");
    fs.writeFileSync(path.join(dir, "shot.png"), png(800, 600));
    fs.writeFileSync(path.join(dir, "blob.bin"), Buffer.from([1, 0, 2, 3]));
    const got = await core.mentionInfo(["src/a.c", "src/a.c#L2-3", "src/a.c#L3-9", "shot.png", "src", "blob.bin", "nope.c", path.join(dir, "src", "a.c"), 7, "src/a.c"], dir);
    assert.deepEqual(
      got.map((i) => [i.target, i.kind, i.chars ?? i.width ?? i.entries ?? i.bytes, i.lines ?? i.height, i.range]),
      [
        ["src/a.c", "text", 14, 3, undefined],
        ["src/a.c#L2-3", "text", 9, 2, [2, 3]],
        ["src/a.c#L3-9", "text", 5, 1, [3, 9]],
        ["shot.png", "image", 800, 600, undefined],
        ["src", "folder", 1, undefined, undefined],
        ["blob.bin", "binary", 4, undefined, undefined],
        ["nope.c", "missing", undefined, undefined, undefined],
        [path.join(dir, "src", "a.c"), "text", 14, 3, undefined],
      ],
    );
    assert.deepEqual(await core.mentionInfo(["src/a.c"], ""), [{ target: "src/a.c", kind: "missing" }], "a relative path with no folder names nothing");
    assert.deepEqual(await core.mentionInfo("src/a.c", dir), []);
    const many = await core.mentionInfo(Array.from({ length: 80 }, (_, i) => `f${i}`), dir);
    assert.equal(many.length, core.MENTION_LOOKUPS_MAX);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a range past a file's end says how many of its lines are there", () => {
  const o = core.outbox(input({ mentions: { "src/util.c": { ...TEXT_INFO, lines: 1, chars: 5, range: [3, 9] } } }));
  assert.equal(o.rows.find((r) => r.kind === "mention").detail, "lines 3–9, 1 of them in the file");
  const big = core.outbox(input({ mentions: { "src/util.c": { ...TEXT_INFO, lines: null, chars: 9 * 1024 * 1024, bytes: 9 * 1024 * 1024 } } }));
  assert.equal(big.rows.find((r) => r.kind === "mention").detail, "9 MB, counted by size");
});
