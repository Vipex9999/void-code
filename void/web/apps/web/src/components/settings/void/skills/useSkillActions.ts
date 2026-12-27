// Void Code: what the rows of Skills & Plugins do, with the words for what did not work.
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { toastManager } from "../../../ui/toast";
import { skillErrorText, splitSkillId } from "./skillTexts";
import { resultsOf, type SkillsHandle, type SwitchAnswer } from "./useSkills";

export function useSkillActions(handle: SkillsHandle) {
  const gt = useGT();
  // What is being switched right now, and to what. The switch shows it until the list says the same.
  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(new Map());
  // The messages that a skill was put away, by their change: each goes once its skill is back.
  const told = useRef(new Map<string, ReturnType<typeof toastManager.add>>());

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

  const open = async (which: { readonly id: string } | { readonly changeId: string }) => {
    const answer = await handle.change("/open-folder", which);
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't open the folder`,
        description: skillErrorText(answer.error),
      });
  };
  const openFolder = (id: string) => open({ id });
  const openArchived = (changeId: string) => open({ changeId });

  /** Takes one change back: an edited text, or a skill that was put away. */
  const undo = async (changeId: string, name: string): Promise<boolean> => {
    const answer = await handle.change("/undo", { changeId });
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't undo the change to ${{ name }}`,
        description: skillErrorText(answer.error),
      });
    return answer.ok;
  };

  const archive = async (id: string): Promise<boolean> => {
    const name = nameOf(id);
    const answer = await handle.change<{ readonly changeId: string }>("/archive", { id });
    if (!answer.ok) {
      toastManager.add({
        type: "error",
        title: gt`Couldn't put ${{ name }} away`,
        description: skillErrorText(answer.error),
      });
      return false;
    }
    const toast = toastManager.add({
      type: "success",
      title: gt`${{ name }} is put away`,
      // Its row is gone, so this is the quick way back; the list of archived skills below is the lasting one.
      timeout: 0,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toast);
          void undo(answer.changeId, name);
        },
      },
    });
    told.current.set(answer.changeId, toast);
    return true;
  };

  /** Brings an archived skill back from the list below. */
  const restore = async (changeId: string, name: string) => {
    const answer = await handle.change("/undo", { changeId });
    if (!answer.ok) {
      toastManager.add({
        type: "error",
        title: gt`Couldn't bring ${{ name }} back`,
        description: skillErrorText(answer.error),
      });
      return;
    }
    const before = told.current.get(changeId);
    if (before !== undefined) toastManager.close(before);
    // Its row can be far above, out of sight.
    toastManager.add({ type: "success", title: gt`${{ name }} is back` });
  };

  return { pending, turn, share, openFolder, openArchived, undo, restore, archive };
}

export type SkillActions = ReturnType<typeof useSkillActions>;
