// Void Code: a second folder with the name of Cloud Sync in the cloud. Google Drive makes one when two PCs were set up at
// the same time, and then each may use its own without anybody noticing. Said on the page, in the setup and where one
// looks for threads that are missing, with the way out: one new folder for all PCs.
import { useGT, useLocale } from "gt-react";
import { FoldersIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../ui/button";
import { VoidNotice } from "../../void/ui/VoidNotice";
import { VoidSection } from "../../void/ui/VoidSection";
import { SettingsGroup } from "../SettingsGroup";

function useTwinsText(twins: readonly string[]) {
  const gt = useGT();
  const quoted = twins.map((name) => gt`“${{ name }}”`);
  const names = new Intl.ListFormat(useLocale()).format(quoted);
  return gt`Beside “Void Code” your cloud also has ${{ names }}. That happens when two PCs were set up at the same time. Each of them may use a folder of its own then, and threads are missing on the other one. The threads on your PCs are not affected.`;
}

function Steps() {
  const gt = useGT();
  const steps = [
    gt`Press “Sync now” on each of your PCs. Then each one has everything that lies in its folder.`,
    gt`On this PC, create a new, empty folder in your cloud, for example “Cloud Sync”.`,
    gt`On the page of Cloud Sync, press “Choose another folder…”, take “Another folder” and then the new one. Set a password and save your threads.`,
    gt`Wait until your cloud has uploaded everything. Then choose the same folder on your other PC. It has to ask for that password there. If it wants a new one, the folder has not arrived yet: go back and wait.`,
    gt`When all threads are on both PCs, delete the old folders in your cloud.`,
  ];
  return (
    <ol className="list-decimal space-y-1.5 ps-5 text-muted-foreground text-xs marker:text-foreground">
      {steps.map((step) => (
        <li key={step} className="text-pretty">
          {step}
        </li>
      ))}
    </ol>
  );
}

/** On the page: everything at once, with the button that begins it. */
export function CloudTwinsSection({
  twins,
  onOpenSetup,
}: {
  readonly twins: readonly string[];
  readonly onOpenSetup: () => void;
}) {
  const gt = useGT();
  const text = useTwinsText(twins);
  return (
    <VoidSection title={gt`Two folders in your cloud`}>
      <div data-void-cloud-twins="" className="space-y-3 px-3 py-3 sm:px-4">
        <p className="flex items-start gap-2 text-sm">
          <FoldersIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="min-w-0 text-pretty">{text}</span>
        </p>
        <Steps />
        <Button size="sm" variant="outline" onClick={onOpenSetup}>
          {gt`Choose another folder…`}
        </Button>
      </div>
    </VoidSection>
  );
}

/** In a dialog: the sentence, and the steps when they are wanted. */
export function CloudTwins({ twins }: { readonly twins: readonly string[] }) {
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const text = useTwinsText(twins);
  if (twins.length === 0) return null;
  return (
    <SettingsGroup>
      <div data-void-cloud-twins="">
        <VoidNotice
          placement="settings"
          tone="needs-you"
          icon={<FoldersIcon aria-hidden className="text-warning" />}
          action={
            <Button
              size="xs"
              variant="outline"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
            >
              {open ? gt`Show less` : gt`What to do`}
            </Button>
          }
        >
          {text}
        </VoidNotice>
        <div id={id} hidden={!open} className="px-3 pb-3 sm:px-4">
          <p className="mb-2 text-xs">{gt`You find these steps on the page of Cloud Sync, too.`}</p>
          <Steps />
        </div>
      </div>
    </SettingsGroup>
  );
}
