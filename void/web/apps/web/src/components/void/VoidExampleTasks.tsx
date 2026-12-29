// Void Code: three first tasks to try, under the start screen's field while "First steps" still waits for one
// (VoidFirstSteps.tsx). A click only writes the text into the field; sending stays with the user.
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useScratchProject } from "../../hooks/useScratchProject";
import { Button } from "../ui/button";
import { useVoidFirstSteps } from "./useVoidFirstSteps";

type DraftTarget = Parameters<ReturnType<typeof useComposerDraftStore.getState>["setPrompt"]>[0];

interface ExampleTasksProps {
  readonly target: DraftTarget;
  readonly project: EnvironmentProject | null | undefined;
}

export function VoidExampleTasks(props: ExampleTasksProps) {
  const { state, visible } = useVoidFirstSteps();
  return visible && !state.done.includes("task") ? <ExampleTasks {...props} /> : null;
}

function ExampleTasks({ target, project }: ExampleTasksProps) {
  const gt = useGT();
  const { scratchWorkspaceRootFor } = useScratchProject();
  const setPrompt = useComposerDraftStore((store) => store.setPrompt);
  const withoutProject =
    !project || isScratchProject(project, scratchWorkspaceRootFor(project.environmentId));
  const examples = withoutProject
    ? [
        gt`Explain what you can do for me`,
        gt`Build a small web page to look at`,
        gt`Write a short packing list for a weekend trip`,
      ]
    : [
        gt`Explain this project to me`,
        gt`Look for a bug and suggest a fix`,
        gt`Write a short guide to this project`,
      ];
  // What someone wrote stays; only an example gives way to another one. A yes or no, so typing draws nothing anew.
  const free = useComposerDraftStore((store) => {
    const prompt = store.getComposerDraft(target)?.prompt.trim() ?? "";
    return prompt === "" || examples.includes(prompt);
  });
  if (!free) return null;

  return (
    <div
      data-void-examples=""
      className="absolute inset-x-0 top-full px-4 pt-10 text-center [@media(max-height:34rem)]:static"
    >
      <p className="text-xs text-pretty text-muted-foreground">
        {gt`To try out. A click writes the text into the field, you send it yourself.`}
      </p>
      <div className="mt-2.5 flex flex-wrap justify-center gap-2">
        {examples.map((example) => (
          <Button
            key={example}
            type="button"
            size="sm"
            variant="outline"
            className="h-auto min-h-8 max-w-full whitespace-normal"
            onClick={() => {
              setPrompt(target, example);
              document.querySelector<HTMLElement>('[data-testid="composer-editor"]')?.focus();
            }}
          >
            {example}
          </Button>
        ))}
      </div>
    </div>
  );
}
