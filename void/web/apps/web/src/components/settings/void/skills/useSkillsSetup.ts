// Void Code: taking the skills over into the library, and undoing that. The host does the work and reports how far it
// is; hiding happens here, in T3 Code's settings, which the host does not touch.
import { useGT } from "gt-react";
import { useState } from "react";

import { toastManager } from "../../../ui/toast";
import type { SkillsOperation, SkillsView } from "./skills.logic";
import { asksByItself, setupStep, type SetupChoice, type SetupStep } from "./skillsSetup.logic";
import { skillErrorText } from "./skillTexts";
import type { HideInVoid } from "./useHideInVoid";
import type { SkillsHandle } from "./useSkills";

const KEY = "void:skills-setup";

interface Remembered {
  /** What a take-over hid, so that undoing it shows the same ones again. */
  readonly hid: readonly string[];
  /** The start of the operation whose result was read last. */
  readonly seen: number | null;
}

function remembered(): Remembered {
  try {
    const { hid, seen } = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Remembered;
    return { hid: Array.isArray(hid) ? hid : [], seen: typeof seen === "number" ? seen : null };
  } catch {
    return { hid: [], seen: null };
  }
}

export interface SkillsSetup {
  readonly step: SetupStep;
  readonly open: boolean;
  /** There is a take-over that can be undone. */
  readonly canUndo: boolean;
  readonly show: () => void;
  /** Closes it. Without an answer it asks again when the page is opened the next time. */
  readonly close: () => void;
  /** Choosing nothing is an answer too, and closes it. Returns null, or the code of what stands in the way. */
  readonly start: (choices: readonly SetupChoice[]) => Promise<string | null>;
  readonly undo: () => Promise<void>;
}

/** `asked`: the page was opened to take skills over (?setup=skills). */
export function useSkillsSetup(
  handle: SkillsHandle,
  hiding: HideInVoid,
  asked: boolean,
  onClose: (() => void) | undefined,
): SkillsSetup {
  const gt = useGT();
  const { view, change } = handle;
  const operation: SkillsOperation | null = view?.operation ?? null;
  const [memory, setMemory] = useState(remembered);
  const [shown, setShown] = useState(false);
  const [closed, setClosed] = useState(false);
  const [watched, setWatched] = useState<number | null>(null);
  // Remembered while it is running, so that a service that comes back without it is noticed.
  if (operation?.phase === "running" && watched !== operation.startedAt)
    setWatched(operation.startedAt);
  const step = setupStep(operation, watched, memory.seen);

  const remember = (change: Partial<Remembered>) => {
    const next = { ...remembered(), ...change };
    setMemory(next);
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Without storage a result may be shown once more; nothing is lost.
    }
  };

  const show = () => setShown(true);
  const leave = () => {
    setShown(false);
    setClosed(true);
    onClose?.();
  };
  const close = () => {
    if (step.step === "finished") remember({ seen: step.operation.startedAt });
    if (step.step !== "running") setWatched(null);
    if (step.step === "choose" && view !== null && asksByItself(view)) void change("/setup/later");
    leave();
  };

  /** The old result is out of the way before the new one comes. */
  const putAside = () => {
    if (operation) remember({ seen: operation.startedAt });
    setWatched(null);
  };

  const skillsOf = (view: SkillsView, ids: readonly string[]) =>
    view.skills.filter(({ id }) => ids.includes(id));

  const start = async (choices: readonly SetupChoice[]): Promise<string | null> => {
    if (view === null) return "unreachable";
    putAside();
    // It may only be open because nothing was answered yet, and must not close with the answer.
    setShown(true);
    const answer = await change<{ readonly operation: SkillsOperation | null }>("/setup", {
      choices,
    });
    if (!answer.ok) return answer.error;
    if (answer.operation === null) leave();
    // At once and not when the host is done: until then the page may long be closed.
    const hide = choices.filter(({ action }) => action === "hide").map(({ id }) => id);
    if (hide.length > 0 && (await hiding.setHidden(skillsOf(view, hide), true)))
      remember({ hid: [...new Set([...remembered().hid, ...hide])] });
    return null;
  };

  const undo = async () => {
    if (view === null) return;
    if (view.setup.backupAt !== null) {
      putAside();
      const answer = await change("/setup/undo");
      if (!answer.ok) {
        toastManager.add({
          type: "error",
          title: gt`Couldn't undo taking the skills over`,
          description: skillErrorText(answer.error),
        });
        return;
      }
      setShown(true);
    }
    const { hid } = remembered();
    if (hid.length > 0 && (await hiding.setHidden(skillsOf(view, hid), false)))
      remember({ hid: [] });
  };

  return {
    step,
    open: view !== null && (shown || (!closed && (asked || asksByItself(view)))),
    canUndo: view !== null && (view.setup.backupAt !== null || memory.hid.length > 0),
    show,
    close,
    start,
    undo,
  };
}
