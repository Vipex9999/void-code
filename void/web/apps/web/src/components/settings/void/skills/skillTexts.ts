// Void Code: the words for what the extension host says about skills in codes (void/extensions/skills). Texts here are
// msg(), so they can be used outside React too (toasts). void/tests/skills-texts.test.mjs checks that no code of the
// host is left without words.
import { msg, type Msg } from "gt-react";

import { m, type MessageResolver } from "../../../../i18n/messages";
import type { DiscoverCategory } from "./discover.logic";
import { roughTokens, whenOf, type SkillSource, type Usage } from "./skills.logic";

type Text = string | Msg;

/** Names of programs stay as they are in every language. */
const SOURCE_NAMES: Readonly<Record<SkillSource, Text>> = {
  library: msg`Library`,
  "claude-own": "Claude",
  "claude-cloud": "claude.ai",
  codex: "Codex",
  antigravity: "Antigravity",
  "gemini-cli": "Gemini CLI",
  opencode: "OpenCode",
};

export function sourceName(source: string, resolve: MessageResolver = m): string {
  return Object.hasOwn(SOURCE_NAMES, source)
    ? resolve(SOURCE_NAMES[source as SkillSource])
    : source;
}

const CATEGORY_NAMES: Readonly<Record<DiscoverCategory, Text>> = {
  documents: msg({ context: "category of skills" })`Documents`,
  design: msg({ context: "category of skills" })`Design`,
  notes: msg({ context: "category of skills" })`Notes`,
  media: msg({ context: "category of skills" })`Pictures & sound`,
  code: msg({ context: "category of skills" })`Programming`,
  cloud: msg({ context: "category of skills" })`Cloud`,
};

/** null: every category. */
export const categoryName = (
  category: DiscoverCategory | null,
  resolve: MessageResolver = m,
): string =>
  resolve(
    category === null ? msg({ context: "category of skills" })`All` : CATEGORY_NAMES[category],
  );

/** "claude-own:bird-calls" as its two halves. A name can hold a colon, a source cannot. */
export function splitSkillId(id: string): { readonly source: string; readonly name: string } {
  const at = id.indexOf(":");
  return { source: id.slice(0, Math.max(at, 0)), name: id.slice(at + 1) };
}

/** Why something did not work. Nothing was changed then, unless the text says otherwise. */
const ERROR_TEXTS: Readonly<Record<string, Text>> = {
  unreachable: msg`Void Code's service didn't answer. Restart Void Code, then try again.`,
  busy: msg`Skills are being taken over right now. Try again when that is done.`,
  unfinished: msg`An earlier change couldn't be taken back yet. Close programs that have a skill open, then try again.`,
  "unknown-id": msg`It is no longer there. The list has been updated.`,
  gone: msg`The files are no longer there.`,
  "in-use": msg`Another program has a file of it open. Close it, then try again.`,
  "disk-full": msg`There is not enough space on the drive.`,
  "read-only": msg`The drive is write-protected.`,
  "name-taken": msg`There is already a skill with this name in that place.`,
  "name-too-long": msg`The path would be too long for this computer.`,
  "changed-by-you": msg`You changed this skill yourself, so it was not replaced.`,
  renamed: msg`The newer version has another name. Install it as a skill of its own.`,
  changed: msg`It was changed in the meantime, so nothing was overwritten.`,
  "not-text": msg`The file is not plain text, so it can't be edited here.`,
  empty: msg`A skill needs a text.`,
  "too-long": msg`The text is too long to be saved: about 1 MB is the most. Shorten it and save again.`,
  "not-editable": msg`This skill can only be read here.`,
  "nothing-to-undo": msg`This can no longer be undone.`,
  "backup-missing": msg`The backup of it is no longer there.`,
  "linked-parts": msg`It links to files outside its own folder and would no longer work elsewhere.`,
  unsupported: msg`Its folder holds something that can't be copied.`,
  "not-in-library": msg`Only skills in the library can be shared.`,
  "lies-in-claude": msg`It lies in Claude's own folder, so Claude always sees it.`,
  managed: msg`This one belongs to Void Code and is switched on its own page.`,
  "claude-missing": msg`Claude Code was not found on this computer.`,
  "claude-failed": msg`Claude Code reported an error.`,
  "no-effect": msg`Claude Code accepted the change, but nothing happened.`,
  "settings-unreadable": msg`Claude's settings file is damaged. Void Code leaves it as it is.`,
  "settings-busy": msg`Claude is changing its settings right now. Try again in a moment.`,
  "overrides-ignored": msg`Claude's settings hold an unknown entry for skills, so Claude ignores them all.`,
  "newer-version": msg`A newer Void Code has already changed this. Update Void Code.`,
  offline: msg`There is no connection to GitHub. Check your internet connection, then try again.`,
  "github-limit": msg`GitHub doesn't take any more questions from this connection for now. Try again in an hour.`,
  "github-failed": msg`GitHub reported an error. Try again later.`,
  "not-on-github": msg`It is not on GitHub, or not public.`,
  moved: msg`It has moved to another address on GitHub. Open the link in your browser and copy the new one.`,
  "foreign-commit": msg`This version is not part of the repository the link names. It may come from somebody else's copy of it. Open the repository in your browser and copy the link there.`,
  "no-link": msg`This is not a link to GitHub.`,
  "no-skill-there": msg`There is no skill behind this link: no folder with a SKILL.md.`,
  "repo-too-big": msg`This repository is too large to look through. Paste the link to the folder of the skill.`,
  "too-big-to-load": msg`More came than was announced, so it was not loaded any further.`,
  "sum-mismatch": msg`What came is not what was checked, so nothing was installed.`,
  "not-in-list": msg`This skill is no longer in the list.`,
  "looked-too-long": msg`You looked at it a while ago. Open it again, then install it.`,
  revoked: msg`This skill was reported as harmful. Void Code doesn't install it and doesn't turn it on.`,
  "no-file-manager": msg`No file manager could be opened.`,
  "bad-request": msg`Void Code's window and service don't match. Restart Void Code.`,
  failed: msg`Something went wrong. Try again.`,
};

export function skillErrorText(
  code: string | null | undefined,
  resolve: MessageResolver = m,
): string {
  const text = code && Object.hasOwn(ERROR_TEXTS, code) ? ERROR_TEXTS[code] : undefined;
  return resolve(text ?? ERROR_TEXTS.failed!);
}

const PROBLEM_TEXTS: Readonly<Record<string, (name: string, source: string) => Text>> = {
  "broken-link": (name, source) =>
    msg`${{ name }} (${{ source }}): the link leads to a folder that is gone.`,
  "linked-outside": (name, source) =>
    msg`${{ name }} (${{ source }}): left out, because its text lies outside its own folder.`,
  unreadable: (name, source) => msg`${{ name }} (${{ source }}): the file can't be read.`,
  "switched-off-twice": (name, source) =>
    msg`${{ name }} (${{ source }}): there is a switched-off copy of it as well.`,
  "plugin-missing": (name) =>
    msg`${{ name }}: Claude lists this plugin, but its files are missing.`,
  "overrides-ignored": () =>
    msg`Claude's settings hold an unknown entry for skills, so Claude ignores them all.`,
  "state-unreadable": () =>
    msg`Void Code's notes on your skills are damaged. Your skills are still there, but Void Code may not know which ones it switched off.`,
  "change-unfinished": () =>
    msg`A change couldn't be taken back yet. Close programs that have a skill open; Void Code then tries again by itself.`,
  "usage-failed": () => msg`The uses couldn't be counted. Void Code tries again later.`,
  revoked: (name) => msg`${{ name }} was reported as harmful and is off now. Nothing used it.`,
  "revoked-used": (name) =>
    msg`${{ name }} was reported as harmful and is off now. Change your passwords on another device.`,
  "revoked-still-on": (name) =>
    msg`${{ name }} was reported as harmful, but couldn't be turned off. Close programs that have it open and delete its folder.`,
  "not-connected": () =>
    msg`The library couldn't be entered into Antigravity. Void Code tries again with the next change.`,
};

export function skillProblemText(
  problem: { readonly source: string; readonly name: string; readonly code: string },
  resolve: MessageResolver = m,
): string {
  const build = Object.hasOwn(PROBLEM_TEXTS, problem.code)
    ? PROBLEM_TEXTS[problem.code]
    : undefined;
  return build
    ? resolve(build(problem.name, sourceName(problem.source, resolve)))
    : `${problem.name}: ${problem.code}`;
}

const HISTORY_TEXTS: Readonly<Record<string, Text>> = {
  edited: msg`Text changed`,
  undone: msg`Change taken back`,
  "switched-on": msg`Turned on`,
  "switched-off": msg`Turned off`,
  shared: msg`Shared with Claude and Antigravity`,
  unshared: msg`No longer shared with Claude and Antigravity`,
  adopted: msg`Taken over into the library`,
  "given-back": msg`Given back to where it came from`,
  archived: msg`Archived`,
  restored: msg`Brought back`,
  installed: msg`Installed`,
  updated: msg`Updated`,
};

export const historyText = (kind: string, resolve: MessageResolver = m): string =>
  Object.hasOwn(HISTORY_TEXTS, kind) ? resolve(HISTORY_TEXTS[kind]!) : kind;

/** What the check of a skill from the net found. The same words serve for what stops it and for what is worth knowing. */
const CHECK_TEXTS: Readonly<Record<string, Text>> = {
  "too-many-files": msg`It has too many files.`,
  "too-big": msg`It is too large.`,
  "bad-path": msg`A file name leads out of its folder or can't be used on every computer.`,
  link: msg`It holds links to other places.`,
  "bundled-packages": msg`It brings packages of other programs along.`,
  "self-starting": msg`It holds files that other programs start by themselves.`,
  "nested-skill": msg`There is another skill inside it.`,
  program: msg`It holds a program.`,
  archive: msg`It holds a packed file nobody can look into here.`,
  "unknown-file": msg`It holds a file Void Code can't read.`,
  "text-too-long": msg`One of its files is too long to be checked.`,
  "hidden-text": msg`It holds characters nobody can see.`,
  "hidden-code": msg`It holds code that is disguised or packed.`,
  "fetch-and-run": msg`It downloads something and starts it right away.`,
  "runs-packages": msg`It downloads packages and starts them right away.`,
  "agent-files": msg`It mentions or changes the settings of your agents.`,
  "turns-off-asking": msg`It lets an agent act without asking you.`,
  stays: msg`It sets up something that keeps running on your computer.`,
  "reads-secrets": msg`It works with stored passwords or keys.`,
  "needs-key": msg`It needs a key or an account of a service.`,
  "runs-on-load": msg`It would start commands as soon as an agent reads it.`,
  "no-skill": msg`It has no valid SKILL.md.`,
  hooks: msg`It wants to start by itself while your agent works.`,
  "bad-name": msg`Its name doesn't match its folder.`,
  "allowed-tools": msg`Your agent may use some tools for it without asking.`,
  scripts: msg`It holds scripts.`,
  "no-license": msg`There is no licence with it, so it is open what you may do with it.`,
};

export const checkText = (code: string, resolve: MessageResolver = m): string =>
  Object.hasOwn(CHECK_TEXTS, code) ? resolve(CHECK_TEXTS[code]!) : code;

/** Why taking over leaves something as it is. */
const KEPT_REASONS: Readonly<Record<string, Text>> = {
  "in-library": msg`Already in the library`,
  linked: msg`Belongs to another program`,
  "already-off": msg`Already turned off`,
  "has-hooks": msg`Works by itself, without being called`,
  "not-counted": msg`Uses unknown`,
  "in-use": msg`In use`,
  "kept-up-to-date": msg`From claude.ai, updated there`,
  "claude-app-needs-it": msg`For the Claude app, already hidden or off`,
};

export const keptReasonText = (reason: string, resolve: MessageResolver = m): string =>
  Object.hasOwn(KEPT_REASONS, reason) ? resolve(KEPT_REASONS[reason]!) : reason;

/** "today", "5 weeks ago", "in September", "in September 2025". */
export function whenText(
  at: number,
  now: number,
  locale: string,
  resolve: MessageResolver = m,
): string {
  const when = whenOf(at, now);
  if (when.unit !== "month")
    return new Intl.RelativeTimeFormat(locale, {
      // "last week" would say less than "1 week ago".
      numeric: when.unit === "day" ? "auto" : "always",
    }).format(-when.ago, when.unit);
  const month = new Intl.DateTimeFormat(locale, {
    month: "long",
    ...(when.thisYear ? {} : { year: "numeric" }),
  }).format(at);
  return resolve(msg`in ${{ month }}`);
}

export function tokensText(tokens: number, locale: string, resolve: MessageResolver = m): string {
  return resolve(
    msg`about ${{ tokens: new Intl.NumberFormat(locale).format(roughTokens(tokens)) }} tokens`,
  );
}

/** The two short lines at the right of a row: how often, and when or what it costs. */
export function usageLines(
  usage: Usage,
  tokens: number,
  now: number,
  locale: string,
  resolve: MessageResolver = m,
): readonly [string, string] {
  const costs = tokensText(tokens, locale, resolve);
  switch (usage.kind) {
    case "counting":
      return ["…", costs];
    case "unknown":
      return [resolve(msg`Uses unknown`), costs];
    case "never":
      return [resolve(msg`Never used`), costs];
    case "used": {
      const uses = new Intl.NumberFormat(locale).format(usage.uses);
      return [
        usage.uses === 1 ? resolve(msg`Once`) : resolve(msg`${{ uses }} times`),
        usage.lastUsedAt === null ? costs : whenText(usage.lastUsedAt, now, locale, resolve),
      ];
    }
  }
}
