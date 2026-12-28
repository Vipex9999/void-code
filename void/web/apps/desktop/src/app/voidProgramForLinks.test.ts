import { assert, it } from "@effect/vitest";

import { programForLinks } from "./voidProgramForLinks.ts";

const PROGRAM = "/opt/Void Code/void-code";

it("a program in a folder with a space is started by its command, when that leads there", () => {
  const asked: string[] = [];
  const leadsTo = (command: string) => {
    asked.push(command);
    return PROGRAM;
  };
  assert.equal(programForLinks(PROGRAM, leadsTo), "/usr/bin/void-code");
  assert.deepEqual(asked, ["/usr/bin/void-code"]);
  const unpacked = "/home/a b/unpacked/void-code";
  assert.equal(programForLinks(unpacked, leadsTo), unpacked);
  assert.equal(programForLinks("/opt/void/void-code", leadsTo), "/opt/void/void-code");
});

it("without the command the path stays", () => {
  const leadsTo = () => {
    throw new Error("ENOENT");
  };
  assert.equal(programForLinks(PROGRAM, leadsTo), PROGRAM);
});
