// oxlint-disable effecttsgo/node-builtin-import -- Also asked before the app is ready, synchronously.
// xdg-open and xdg-mime read the program of a start entry only up to its first space, and the .deb lies in
// "/opt/Void Code": KDE and small desktops would find nothing that opens our links. Its command in /usr/bin leads to the
// same program without a space. An AppImage has a script of its own for that (DesktopLinuxUrlHandler.ts).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export function programForLinks(
  program: string,
  leadsTo = (command: string) => NodeFS.realpathSync(command),
): string {
  if (!/\s/u.test(program)) return program;
  const command = `/usr/bin/${NodePath.posix.basename(program)}`;
  try {
    return leadsTo(command) === program ? command : program;
  } catch {
    return program;
  }
}
