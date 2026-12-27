// Void Code: "Hide only in Void Code". T3 Code's setting `disabledSkills` is one list of names, kept away from Claude,
// Codex and OpenCode in this app alone; the skill itself stays on. Pure functions, useHideInVoid.ts reads and writes.
import type { Skill } from "./skills.logic";

type Named = Pick<Skill, "id" | "name" | "source">;

/** How Claude calls the skills it gets from claude.ai. A bare name means every skill of that name, theirs too. */
const CLOUD_PREFIX = "anthropic-skills:";

const lower = (name: string) => name.toLowerCase();
const nameFor = (skill: Named) =>
  skill.source === "claude-cloud" ? `${CLOUD_PREFIX}${skill.name}` : skill.name;

/** The list has no say over Antigravity and Gemini CLI, so hiding would be a promise nobody keeps. */
export const canHide = (skill: Pick<Skill, "source">) =>
  skill.source !== "antigravity" && skill.source !== "gemini-cli";

export function hiddenIds(names: readonly string[], skills: readonly Named[]): ReadonlySet<string> {
  const listed = new Set(names.map(lower));
  return new Set(
    skills
      .filter(
        (skill) =>
          canHide(skill) && (listed.has(lower(skill.name)) || listed.has(lower(nameFor(skill)))),
      )
      .map(({ id }) => id),
  );
}

/** The whole list with the skills hidden or shown again. Names of others stay as they are, and so does the order. */
export function withHidden(
  names: readonly string[],
  skills: readonly Named[],
  hide: boolean,
): readonly string[] {
  if (hide) {
    const hidden = hiddenIds(names, skills);
    const added = skills.filter((skill) => canHide(skill) && !hidden.has(skill.id)).map(nameFor);
    return added.length === 0 ? names : [...names, ...new Set(added)];
  }
  // One from claude.ai may be hidden through its bare name, and stays hidden as long as that is listed.
  const gone = new Set(
    skills.filter(canHide).flatMap((skill) => [lower(skill.name), lower(nameFor(skill))]),
  );
  const kept = names.filter((name) => !gone.has(lower(name)));
  return kept.length === names.length ? names : kept;
}
