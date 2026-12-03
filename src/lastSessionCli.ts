// `node dist/last-session.js [--cwd <path>] [--turns N] [--config-dir <dir>] [--handoff --session <id>]`:
// the previous session's last turns, for a session started with nothing to
// pick up from. `--settings <file>` names the VS Code user settings whose
// folder rules pick the desk for `--cwd`; with none, the default desk. The login is CLAUDE_CONFIG_DIR, as for `claude` itself.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DeskClient, expandHome } from "./desk/client";
import { DeskConfig, FolderRule, folderDeskEndpoint } from "./logins";
import { formatLastSession, lastSession, postHandoffLine } from "./lastSession";
import { projectsRoot } from "./wire/transcript";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
function readSettings(file: string): Record<string, unknown> {
  try {
    const bare = fs.readFileSync(file, "utf8").replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? "").replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(bare);
  } catch {
    return {};
  }
}
const turns = arg("--turns");
const configDir = arg("--config-dir");
const s = lastSession({
  cwd: path.resolve(arg("--cwd") ?? process.cwd()),
  turns: turns ? Number(turns) : undefined,
  root: configDir ? path.join(configDir, "projects") : projectsRoot(),
});
console.log(formatLastSession(s));
const finish = () => {
  process.exitCode = s ? 0 : 1;
};
if (argv.includes("--handoff")) {
  const settings = readSettings(arg("--settings") ?? path.join(os.homedir(), ".config", "Code", "User", "settings.json"));
  const desk = folderDeskEndpoint(
    (settings["embarchChat.folderRules"] as FolderRule[] | undefined) ?? [],
    (settings["embarchChat.desks"] as Record<string, DeskConfig> | undefined) ?? {},
    [path.resolve(arg("--cwd") ?? process.cwd())],
    settings["embarchChat.deskUrl"] as string | undefined,
    settings["embarchChat.deskTokenPath"] as string | undefined,
  );
  postHandoffLine(new DeskClient({ baseUrl: desk.url, tokenPath: expandHome(desk.tokenPath) }), arg("--session"), s).then((line) => {
    console.log(`\n${line}`);
    finish();
  });
} else finish();
