#!/usr/bin/env node
// A stand-in `embarch-atlas` for the chat's tests: `refs --json` prints an
// `atlas_refs` document (embarch-atlas's refs verb) with invented sections of
// two documents, and never reads an atlas. Env: FAKE_ATLAS_LOG (a file each
// call appends its argv and cwd to), FAKE_ATLAS_FAIL (a stderr line: it exits
// 3 with it), FAKE_ATLAS_JUNK (1: it prints no JSON), FAKE_ATLAS_STALE (1: the
// atlas is behind its commit), FAKE_ATLAS_NOATLAS (1: documents, no built atlas).

import * as fs from "node:fs";

if (process.env.FAKE_ATLAS_LOG) fs.appendFileSync(process.env.FAKE_ATLAS_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\n");
if (process.env.FAKE_ATLAS_FAIL) {
  process.stderr.write(`embarch-atlas: ${process.env.FAKE_ATLAS_FAIL}\n`);
  process.exit(3);
}
if (process.env.FAKE_ATLAS_JUNK) {
  process.stdout.write("not json\n");
  process.exit(0);
}
if (process.argv[2] === "card") {
  const mode = process.env.FAKE_ATLAS_CARD || "ok";
  const address = process.argv[3];
  if (mode === "old") {
    process.stderr.write("embarch-atlas: error: argument verb: invalid choice: 'card'\n");
    process.exit(2);
  }
  if (mode === "fail") {
    process.stderr.write("Traceback (most recent call last):\nKeyError: 'nodes'\n");
    process.exit(1);
  }
  if (mode === "missing") {
    process.stdout.write(JSON.stringify({ schema: 1, address, error: "not in this atlas" }) + "\n");
    process.exit(3);
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#1e1f22"/><circle cx="160" cy="100" r="5" fill="#e5c07b"/></svg>';
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const marks = process.argv.flatMap((a, i) => (process.argv[i - 1] === "--mark" ? [a] : []));
  const asked = arg("--for-atlas");
  const out = JSON.stringify({
    schema: 1, address, was: null, marks,
    atlas: { id: "pl1@a1b2c3d4e5f6", commit: "a1b2c3d4e5f6", current: !asked || asked === "pl1@a1b2c3d4e5f6", asked, stale: process.env.FAKE_ATLAS_STALE ? ["commit differs from HEAD"] : [], planes: { hardware: "fresh" } },
    label: "TP1", kind: "part", mark: "", title: "test point on PH_BUF",
    why: [{ rung: "role", text: "test point on PH_BUF", prov: "deterministic", cite: "sch main p3" }, { rung: "tier", text: "core: pH measurement", prov: "llm-unverified", cite: null }],
    probe: { net: { id: "net:main:PH_BUF", kind: "signal", pins: [{ part: "hw:main:U3", pin: "1", role: "pin 1 (OUT)" }], more: 0 },
             firmware: [{ pin: "pin:PA0", periph: "periph:ADC1", use: "ADC1_IN5", node: "dt:adc1", from: "via grp:main:gain-filter" }],
             ground: { part: "hw:main:TP7", net: "net:main:GND" }, nearby_sheet: ["hw:main:C2"], placement: null, records: [], measured: [] },
    flight: [], problems: [], open: "#atlas?focus=hw%3Amain%3ATP1", board_entry: { file: "boards/main/nets.md", line: 5 },
    svg, svg_view: { w: 320, h: 200, tokens: ["tp-dot"] },
  });
  const done = () => { process.stdout.write(out + "\n"); process.exit(0); };
  if (mode === "slow") setTimeout(done, 6000);
  else done();
} else {
const built = !process.env.FAKE_ATLAS_NOATLAS;
const sec = (doc, kind, part, id, title, page) => ({ doc, kind, part, id, title, level: 1, page });
process.stdout.write(
  JSON.stringify({
    atlas_refs: 1,
    atlas_dir: process.cwd(),
    atlas: built ? "a1" : null,
    commit: built ? "abc" : null,
    stale: built && process.env.FAKE_ATLAS_STALE ? ["the repo is at def, the atlas at abc"] : [],
    sections: [
      sec("tps2595@A", "datasheet", "TPS2595", "7.3", "Protection features", 14),
      sec("tps2595@A", "datasheet", "TPS2595", "8.1", "Application information", 20),
      sec("nrf54l15-rm@B", "reference-manual", "nRF54L15", "6.2", "Clock control", 120),
      sec("nrf54l15-rm@B", "reference-manual", "nRF54L15", "6.9", "Protection of the peripheral bus", 131),
    ],
    symbols: built
      ? [
          { name: "SHELL_HISTORY", prompt: "Enable shell history", type: "bool" },
          { name: "SHELL_CMD_BUFF_SIZE", prompt: "Shell command buffer size", type: "int" },
          { name: "I2C", prompt: "I2C bus drivers", type: "bool" },
          { name: "HIDDEN", prompt: null, type: "int" },
        ]
      : [],
    nodes: built
      ? [
          { path: "/soc/i2c@40003000", labels: ["i2c0"], compats: ["nordic,nrf-twim"], status: "okay", aliases: [] },
          { path: "/soc/i2c@40004000", labels: ["i2c1"], compats: ["nordic,nrf-twim"], status: "okay", aliases: ["sensor-bus"] },
          { path: "/leds/led_0", labels: [], compats: ["gpio-leds"], status: "okay", aliases: [] },
        ]
      : [],
  }) + "\n",
);
}
