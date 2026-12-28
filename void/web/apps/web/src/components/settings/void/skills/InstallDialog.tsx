// Void Code: a skill from the net before it is installed: who it is by, what is in it, what the check found, and every
// file to read. The service loads and checks it (void/extensions/skills/install.mjs); this shows it as plain text and
// installs exactly what was shown.
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../ui/dialog";
import { Spinner } from "../../../ui/spinner";
import { toastManager } from "../../../ui/toast";
import { VoidNotice } from "../../../void/ui/VoidNotice";
import { SettingsGroup } from "../../SettingsGroup";
import { wayOf } from "./discover.logic";
import { Look } from "./SkillReport";
import { skillErrorText } from "./skillTexts";
import { useLook } from "./useLook";
import type { SkillsHandle } from "./useSkills";

/** A skill of the list, with the words the list has for it. */
export interface InstallRequest {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly by: string;
}

interface InstallProps {
  readonly change: SkillsHandle["change"];
  /** Skills are being taken over. */
  readonly locked: boolean;
  readonly onShow: (id: string) => void;
  readonly onClose: () => void;
}

/** `request` null keeps it closed. */
export function InstallDialog({
  request,
  ...props
}: InstallProps & { readonly request: InstallRequest | null }) {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="max-w-2xl" data-void-skill-install="">
        {request === null ? null : <Install key={request.id} request={request} {...props} />}
      </DialogPopup>
    </Dialog>
  );
}

function Install({
  request,
  change,
  locked,
  onShow,
  onClose,
}: InstallProps & { readonly request: InstallRequest }) {
  const gt = useGT();
  const m = useMessages();
  const { looked, look, used } = useLook({ id: request.id });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const report = looked.state === "ready" ? looked.report : null;
  const way = report ? wayOf(report) : "free";
  const mine = report?.inTheWay[0]?.id ?? null;
  // There is nothing to decide: it can't be installed, or is there.
  const settled = report !== null && (!report.token || way === "same" || way === "foreign");

  const show = (id: string) => {
    onClose();
    onShow(id);
  };

  const install = async () => {
    if (!report?.token) return;
    setBusy(true);
    setProblem(null);
    const answer = await change<{ readonly id: string }>("/discover/install", {
      token: report.token,
      replace: report.inTheWay.map(({ id }) => id),
    });
    setBusy(false);
    if (!answer.ok) {
      setProblem(answer.error);
      // Something is different from what is shown here, so it is looked at anew.
      if (["looked-too-long", "name-taken", "changed", "unknown-id"].includes(answer.error))
        void look();
      return;
    }
    used();
    onClose();
    const toast = toastManager.add({
      type: "success",
      title: gt`${{ name: request.title }} is installed`,
      description: gt`Your agents know it from the next thread on.`,
      actionProps: {
        children: gt`Show`,
        onClick: () => {
          toastManager.close(toast);
          onShow(answer.id);
        },
      },
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Install ${{ name: request.title }}?`}</DialogTitle>
        <DialogDescription>{request.text}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {problem === null ? null : (
          <SettingsGroup>
            <VoidNotice placement="settings" tone="needs-you">
              {skillErrorText(problem, m)}
            </VoidNotice>
          </SettingsGroup>
        )}
        {looked.state === "loading" ? (
          <p role="status" className="flex items-center gap-2 py-6 text-muted-foreground text-sm">
            <Spinner size="xs" tone="muted" />
            {gt`Being loaded from GitHub and checked…`}
          </p>
        ) : looked.state === "failed" ? (
          <SettingsGroup>
            <VoidNotice
              placement="settings"
              tone="needs-you"
              action={
                <Button size="xs" variant="outline" onClick={() => void look()}>
                  {gt`Try again`}
                </Button>
              }
            >
              {skillErrorText(looked.error, m)}
            </VoidNotice>
          </SettingsGroup>
        ) : report === null ? null : (
          <>
            {way === "free" || mine === null ? null : (
              <SettingsGroup>
                <VoidNotice
                  placement="settings"
                  tone="needs-you"
                  action={
                    <Button size="xs" variant="outline" onClick={() => show(mine)}>
                      {gt`Show`}
                    </Button>
                  }
                >
                  {way === "same"
                    ? gt`You have exactly this skill already.`
                    : way === "foreign"
                      ? gt`You have a skill called ${{ name: report.name }} already. It belongs to another program, so it can't be replaced here.`
                      : gt`You have a skill called ${{ name: report.name }} already. If you replace it, yours goes to the archive.`}
                </VoidNotice>
              </SettingsGroup>
            )}
            <Look report={report} by={request.by} />
          </>
        )}
      </DialogPanel>
      <DialogFooter variant="bare" className="sm:items-center sm:justify-between">
        <p className="text-muted-foreground text-xs">
          {settled ? null : gt`You can remove it at any time.`}
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="ghost" onClick={onClose}>
            {settled ? gt({ context: "button, closes the dialog" })`Close` : gt`Cancel`}
          </Button>
          {settled ? null : (
            <Button
              variant="void-gold"
              disabled={locked || busy || report === null}
              onClick={() => void install()}
            >
              {busy ? <Spinner size="xs" /> : null}
              {way === "replace" ? gt`Replace` : gt`Install`}
            </Button>
          )}
        </div>
      </DialogFooter>
    </>
  );
}
