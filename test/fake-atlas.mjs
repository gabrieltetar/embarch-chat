#!/usr/bin/env node
// A stand-in `embarch-atlas` for the chat's tests, never reading an atlas:
// `names --json` prints invented rows as the 1.0 verb does, `serve --data`
// answers one `about` with the reply the real server gave on the atlas's own
// made-up store (fixtures/atlas/about-part-hull-U4.json). Env: FAKE_ATLAS_LOG (a file each
// call appends its argv, cwd and stdin to), FAKE_ATLAS_FAIL (a stderr line: it
// exits 3 with it), FAKE_ATLAS_JUNK (1: it prints no JSON), FAKE_ATLAS_OLD (1:
// a 0.x atlas, which knows neither verb).

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const [verb] = process.argv.slice(2);
const asked = verb === "serve" ? fs.readFileSync(0, "utf8") : "";
if (process.env.FAKE_ATLAS_LOG) fs.appendFileSync(process.env.FAKE_ATLAS_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), ...(asked ? { asked: JSON.parse(asked) } : {}) }) + "\n");
if (process.env.FAKE_ATLAS_OLD) {
  process.stderr.write(`usage: embarch-atlas [-h] {init,refs,mcp} ...\nembarch-atlas: error: argument verb: invalid choice: '${verb}' (choose from init, refs, mcp)\n`);
  process.exit(2);
}
if (process.env.FAKE_ATLAS_FAIL) {
  process.stderr.write(`embarch-atlas: ${process.env.FAKE_ATLAS_FAIL}\n`);
  process.exit(3);
}
if (process.env.FAKE_ATLAS_JUNK) {
  process.stdout.write("not json\n");
  process.exit(0);
}
if (verb === "serve") {
  process.stdout.write(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "atlas", "about-part-hull-U4.json"), "utf8"));
  process.exit(0);
}
const rows = [
  ["chip:nrf54l15", ["nRF54L15", "nrf54l15"], "nrf54l15-rm p1"],
  ["limit:nrf54l15:bus-protection-delay", ["bus protection delay", "bus-protection-delay"], "nrf54l15-rm p131 Table 9"],
  ["net:main:VBUS_SW", ["VBUS_SW", "main:VBUS_SW"], "main-schematic p2"],
  ["node:app:/leds/led_0", ["/leds/led_0", "gpio-leds"], "zephyr/zephyr.dts /leds/led_0"],
  ["node:app:/soc/i2c@40003000", ["/soc/i2c@40003000", "i2c0", "nordic,nrf-twim"], "zephyr/zephyr.dts /soc/i2c@40003000"],
  ["node:app:/soc/i2c@40004000", ["/soc/i2c@40004000", "i2c1", "press-sensor", "nordic,nrf-twim"], "zephyr/zephyr.dts /soc/i2c@40004000"],
  ["node:boot:/soc/i2c@40004000", ["/soc/i2c@40004000", "i2c1", "nordic,nrf-twim"], "zephyr/zephyr.dts /soc/i2c@40004000"],
  ["pad:main:U3:4", ["4", "PROTECT", "U3-4", "U3-PROTECT"], "main-schematic p2"],
  ["sym:app:CONFIG_I2C", ["CONFIG_I2C", "I2C"], "app/prj.conf:4"],
  ["sym:app:CONFIG_SHELL_CMD_BUFF_SIZE", ["CONFIG_SHELL_CMD_BUFF_SIZE", "SHELL_CMD_BUFF_SIZE"], "app/prj.conf:9"],
  ["sym:app:CONFIG_SHELL_HISTORY", ["CONFIG_SHELL_HISTORY", "SHELL_HISTORY"], "app/prj.conf:8"],
  ["sym:boot:CONFIG_SHELL_HISTORY", ["CONFIG_SHELL_HISTORY", "SHELL_HISTORY"], null],
  ["sym:probe:PA5.GPIO_Label", ["PA5.GPIO_Label"], "probe/probe.ioc:88"],
  ["limit:tps2595:short-circuit-protection", ["short circuit protection", "short-circuit-protection"], "tps2595-datasheet p14 Table 6"],
  ["timing:tps2595:turn-on-delay", ["turn-on delay", "turn-on-delay"], "tps2595-datasheet p20"],
  ["type:tps2595", ["TPS2595", "tps2595"], "tps2595-datasheet p1"],
  ["use:app:periph:I2C1#protection", ["I2C1", "I2C1#protection"], null],
];
process.stdout.write("[" + rows.map((r) => JSON.stringify(r)).join(",\n") + "]\n");
