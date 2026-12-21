/**
 * Void Code: what is known about the data folder this install came from.
 *
 * Void Code once shared `~/.t3` with T3 Code. When the desktop app moves that folder to `~/.void`
 * (void/desktop/home.cjs), it leaves `void/moved-from-t3.json` in the new one: where the data came from, which
 * folders a running program held back, and whether the clients have been told the new paths yet.
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const MovedMark = Schema.Struct({
  from: Schema.String,
  leftovers: Schema.optional(
    Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String })),
  ),
  announced: Schema.optional(Schema.Boolean),
});
const decodeMark = Schema.decodeUnknownEffect(Schema.fromJsonString(MovedMark));
// The mover may keep more in the file than this server knows; writing it back must not lose that.
const decodeAnything = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export interface VoidFormerHome {
  readonly home: string;
  readonly scratchRoot: string;
  readonly projectsRoot: string;
  /** Folders that could not move along, with the place they belong to now. */
  readonly leftovers: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  readonly announced: boolean;
}

export const voidMovedMarkPath = (path: Path.Path, baseDir: string) =>
  path.join(baseDir, "void", "moved-from-t3.json");

/** The former data folder, or null for an install that never moved (or whose mark cannot be read). */
export const readVoidFormerHome = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  baseDir: string,
): Effect.Effect<VoidFormerHome | null> =>
  fileSystem.readFileString(voidMovedMarkPath(path, baseDir)).pipe(
    Effect.flatMap(decodeMark),
    Effect.map((mark) => {
      const home = path.resolve(mark.from);
      const here = path.resolve(baseDir);
      if (!path.isAbsolute(mark.from) || path.parse(home).root === home || home === here) {
        return null;
      }
      return {
        home,
        scratchRoot: path.join(home, "scratch"),
        projectsRoot: path.join(home, "projects"),
        leftovers: (mark.leftovers ?? []).filter(
          (leftover) => path.isAbsolute(leftover.from) && path.isAbsolute(leftover.to),
        ),
        // Only an explicit "false" asks for the announcement.
        announced: mark.announced !== false,
      };
    }),
    Effect.orElseSucceed(() => null),
  );

export const markVoidMoveAnnounced = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  baseDir: string,
) => {
  const filePath = voidMovedMarkPath(path, baseDir);
  return fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(decodeAnything),
    Effect.flatMap((mark) =>
      writeFileStringAtomically({
        filePath,
        contents: `${JSON.stringify({ ...mark, announced: true }, null, 2)}\n`,
      }),
    ),
  );
};
