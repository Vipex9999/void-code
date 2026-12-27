// Void Code: what the rows of Skills & Plugins do, with the words for what did not work.
import { useGT } from "gt-react";
import { useState } from "react";

import { toastManager } from "../../../ui/toast";
import { skillErrorText, splitSkillId } from "./skillTexts";
import { resultsOf, type SkillsHandle, type SwitchAnswer } from "./useSkills";

export function useSkillActions(handle: SkillsHandle) {
  const gt = useGT();
  // What is being switched right now, and to what. The switch shows it until the list says the same.
  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(new Map());

  const nameOf = (id: string) =>
    [...(handle.view?.skills ?? []), ...(handle.view?.plugins ?? [])].find(
      (entry) => entry.id === id,
    )?.name ?? splitSkillId(id).name;

  /** Switches skills and plugins; true when every one of them did. */
  const turn = async (ids: readonly string[], on: boolean): Promise<boolean> => {
    setPending((current) => new Map([...current, ...ids.map((id) => [id, on] as const)]));
    const answer: SwitchAnswer = await handle.change("/switch", { ids, on });
    setPending((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
    const failed = resultsOf(ids, answer).filter((result) => !result.ok);
    const [first] = failed;
    if (!first) return true;
    toastManager.add({
      type: "error",
      title:
        failed.length === 1
          ? gt`Couldn't switch ${{ name: nameOf(first.id) }}`
          : gt`Couldn't switch ${{ count: failed.length }} of ${{ total: ids.length }}`,
      description:
        failed.length === 1 || !answer.ok
          ? skillErrorText(first.error)
          : failed
              .slice(0, 5)
              .map((result) => `${nameOf(result.id)}: ${skillErrorText(result.error)}`)
              .join("\n"),
    });
    return false;
  };

  const share = async (id: string, on: boolean) => {
    const answer = await handle.change("/share", { id, on });
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't change ${{ setting: nameOf(id) }}`,
        description: skillErrorText(answer.error),
      });
  };

  const openFolder = async (id: string) => {
    const answer = await handle.change("/open-folder", { id });
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't open the folder`,
        description: skillErrorText(answer.error),
      });
  };

  return { pending, turn, share, openFolder };
}

export type SkillActions = ReturnType<typeof useSkillActions>;
