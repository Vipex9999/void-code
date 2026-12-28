// Void Code: the list "First steps" at the bottom of the sidebar (rules: voidFirstSteps.ts). Every step can be clicked
// at any time; the app ticks it once it is done.
import { useAtomValue } from "@effect/atom-react";
import { isManagedDriverAllowed } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CircleIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { cn } from "../../lib/utils";
import { groupWelcomeAgents } from "../../onboarding/welcomePage.logic";
import { useProjects } from "../../state/entities";
import { primaryServerConfigAtom } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { firstSteps, useVoidFirstSteps } from "./useVoidFirstSteps";
import {
  allDone,
  FIRST_STEPS,
  type FirstStep,
  type FirstStepsState,
  nextFirstStep,
  stepsSeen,
} from "./voidFirstSteps";
import { openVoidFeatures, openVoidTour } from "./voidGuideBus";

// As numbers, so the list only draws again when one of them changes and not with every word of an agent.
const lastMessageAtom = Atom.make((get) => {
  let last: number | null = null;
  for (const thread of get(environmentThreadShells.threadShellsAtom)) {
    if (thread.latestUserMessageAt === null) continue;
    const at = Date.parse(thread.latestUserMessageAt);
    if (last === null || at > last) last = at;
  }
  return last;
}).pipe(Atom.withLabel("void-first-steps-last-message"));

/** Counted as on the Welcome page, so both agree on what is ready. */
const readyAgentsAtom = Atom.make((get) => {
  const config = get(primaryServerConfigAtom);
  return groupWelcomeAgents(
    config?.providers,
    config?.settings,
    (provider) => provider.instanceId,
    (provider) => isManagedDriverAllowed(config?.managedPolicy, provider.driver),
  ).readyCount;
}).pipe(Atom.withLabel("void-first-steps-ready-agents"));

export function VoidFirstSteps() {
  const { state, visible } = useVoidFirstSteps();
  return visible ? <FirstStepsList state={state} /> : null;
}

const SMALL_BUTTON =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function FirstStepsList({ state }: { readonly state: FirstStepsState }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const readyAgents = useAtomValue(readyAgentsAtom);
  const lastMessageAt = useAtomValue(lastMessageAtom);
  const projectCount = useProjects().length;
  const seen = stepsSeen({ since: state.since, readyAgents, projectCount, lastMessageAt });
  const open = seen.filter((step) => !state.done.includes(step)).join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a tick stays in the window's storage even when what caused it goes away again
  useEffect(() => {
    if (open !== "") firstSteps.tick(...(open.split(" ") as FirstStep[]));
  }, [open]);

  const labels: Record<FirstStep, string> = {
    agent: gt`Connect an agent`,
    project: gt`Open a project`,
    tour: gt`Look around`,
    task: gt`Give a first task`,
    features: gt`Pick features`,
  };
  const finished = allDone(state);
  const next = nextFirstStep(state);
  const doneCount = state.done.length;
  const title = finished ? gt`All done` : gt`First steps`;

  const go = (step: FirstStep) => {
    if (isMobile) setOpenMobile(false);
    if (step === "agent") void navigate({ to: "/welcome" });
    else if (step === "project") openCommandPalette({ open: "add-project" });
    else if (step === "tour") openVoidTour();
    else if (step === "features") openVoidFeatures();
    else openTask();
  };
  // The start screen has the examples under its field; from anywhere else the home page opens a new thread.
  const openTask = () => {
    const field = document.querySelector("[data-void-examples]")
      ? document.querySelector<HTMLElement>('[data-testid="composer-editor"]')
      : null;
    if (field) field.focus();
    else void navigate({ to: "/" });
  };
  const hide = () => {
    firstSteps.hide();
    if (finished) return;
    toastManager.add({
      type: "info",
      title: gt`First steps are hidden`,
      description: gt`You find the list under Settings → System → About Void Code.`,
    });
  };

  return (
    <section
      aria-label={title}
      data-void-first-steps={`${doneCount}/${FIRST_STEPS.length}`}
      className="mx-(--sidebar-row-content-inset) shrink-0 rounded-lg border border-sidebar-border/70 px-1.5 pt-1 pb-1.5"
    >
      <div className="flex items-center gap-0.5 ps-1.5">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground">
          {title}
        </h2>
        <span className="shrink-0 pe-1 text-2xs text-muted-foreground tabular-nums">
          {gt`${{ done: doneCount }} of ${{ total: FIRST_STEPS.length }}`}
        </span>
        <button
          type="button"
          className={SMALL_BUTTON}
          aria-expanded={!state.folded}
          aria-label={state.folded ? gt`Show first steps` : gt`Fold first steps`}
          onClick={() => firstSteps.fold(!state.folded)}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform motion-reduce:transition-none",
              state.folded && "rotate-180",
            )}
          />
        </button>
        <button
          type="button"
          className={SMALL_BUTTON}
          aria-label={gt`Hide first steps`}
          onClick={hide}
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      </div>
      <div aria-hidden className="mx-1.5 mt-1 mb-0.5 h-px bg-sidebar-border">
        <div
          className="h-px bg-void-gold transition-[width] duration-200 ease-out motion-reduce:transition-none"
          style={{ width: `${(doneCount / FIRST_STEPS.length) * 100}%` }}
        />
      </div>
      {state.folded ? null : (
        <ul className="mt-1.5 flex flex-col">
          {FIRST_STEPS.map((step) => {
            const done = state.done.includes(step);
            return (
              <li key={step}>
                <button
                  type="button"
                  data-void-first-step={step}
                  data-done={done ? "" : undefined}
                  aria-current={step === next ? "step" : undefined}
                  onClick={() => go(step)}
                  className={cn(
                    "flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    step === next
                      ? "bg-sidebar-row-hover text-sidebar-foreground"
                      : "text-muted-foreground hover:text-sidebar-foreground",
                  )}
                >
                  {done ? (
                    <CheckIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-void-gold-foreground"
                    />
                  ) : (
                    <CircleIcon aria-hidden className="size-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{labels[step]}</span>
                  {done ? <span className="sr-only">{gt`Done`}</span> : null}
                  {step === next ? (
                    <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
