// Void Code: a skill from the net before it is installed: who it is by, what is in it, what the check found, and every
// file to read. The service loads and checks it (void/extensions/skills/install.mjs); this shows it as plain text and
// installs exactly what was shown.
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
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
import { Input } from "../../../ui/input";
import { Spinner } from "../../../ui/spinner";
import { toastManager } from "../../../ui/toast";
import { VoidNotice } from "../../../void/ui/VoidNotice";
import { SettingsGroup } from "../../SettingsGroup";
import { looksLikeLink, wayOf } from "./discover.logic";
import { Look } from "./SkillReport";
import { skillErrorText } from "./skillTexts";
import { useLook, type LookRequest } from "./useLook";
import type { SkillsHandle } from "./useSkills";

/** A skill of the list, with the words the list has for it. */
interface ListedSkill {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly by: string;
}

/** Or one behind a link somebody pastes here; `link`: what stands there already. */
export type InstallRequest = ListedSkill | { readonly link: string };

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
        {request === null ? null : "id" in request ? (
          <Install key={request.id} look={{ id: request.id }} listed={request} {...props} />
        ) : (
          <FromLink start={request.link} {...props} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

/** First the link, then, where it names several skills, which one, and then the same as for one of the list. */
function FromLink({ start, ...props }: InstallProps & { readonly start: string }) {
  const gt = useGT();
  const [link, setLink] = useState(start);
  const [asked, setAsked] = useState<{ readonly link: string; readonly path?: string } | null>(
    null,
  );
  if (asked !== null)
    return (
      <Install
        key={`${asked.link} ${asked.path ?? ""}`}
        look={asked}
        onChoose={(path) => setAsked({ link: asked.link, path })}
        onBack={() => setAsked(null)}
        {...props}
      />
    );
  const ready = looksLikeLink(link);
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) setAsked({ link: link.trim() });
      }}
    >
      <DialogHeader>
        <DialogTitle>{gt`Get a skill from GitHub`}</DialogTitle>
        <DialogDescription>
          {gt`Nobody has chosen these skills for you. Void Code checks them more strictly than the ones in the list, but only install what you trust.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <Input
          autoFocus
          type="text"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          aria-label={gt`Link to the skill on GitHub`}
          placeholder="https://github.com/…"
          value={link}
          onChange={(event) => setLink(event.target.value)}
        />
        <p className="text-muted-foreground text-xs">
          {gt`The link to a repository, or to the folder of a skill in it. Nothing is installed yet.`}
        </p>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="ghost" onClick={props.onClose}>
          {gt`Cancel`}
        </Button>
        <Button type="submit" variant="void-gold" disabled={!ready}>
          {gt`Look`}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Install({
  look: request,
  listed = null,
  change,
  locked,
  onShow,
  onChoose,
  onBack,
  onClose,
}: InstallProps & {
  readonly look: LookRequest;
  readonly listed?: ListedSkill | null;
  readonly onChoose?: (path: string) => void;
  readonly onBack?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { looked, look, used } = useLook(request);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const report = looked.state === "ready" ? looked.report : null;
  const way = report ? wayOf(report) : "free";
  const mine = report?.inTheWay[0]?.id ?? null;
  // There is nothing to decide: it can't be installed, or is there.
  const settled = report !== null && (!report.token || way === "same" || way === "foreign");
  const title = listed?.title ?? report?.name ?? null;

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
      title: gt`${{ name: title ?? "" }} is installed`,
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
        <DialogTitle>
          {title === null ? gt`Get a skill from GitHub` : gt`Install ${{ name: title }}?`}
        </DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {listed?.text ?? report?.description ?? ("link" in request ? request.link : "")}
        </DialogDescription>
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
        ) : looked.state === "several" ? (
          <section className="space-y-2">
            <p className="text-foreground text-sm">
              {gt`There are ${{ count: looked.choices.length }} skills behind this link. Which one do you want?`}
            </p>
            <SettingsGroup>
              {looked.choices.map((path) => (
                <button
                  key={path}
                  type="button"
                  onClick={() => onChoose?.(path)}
                  className="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-start text-foreground text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-4"
                >
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{path}</span>
                  <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                </button>
              ))}
            </SettingsGroup>
          </section>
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
            <Look report={report} by={listed?.by ?? report.from.repo.split("/")[0]!} />
          </>
        )}
      </DialogPanel>
      <DialogFooter variant="bare" className="sm:items-center sm:justify-between">
        {onBack === undefined ? (
          <p className="text-muted-foreground text-xs">
            {settled ? null : gt`You can remove it at any time.`}
          </p>
        ) : (
          <Button variant="ghost" onClick={onBack}>
            {gt`Other link`}
          </Button>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="ghost" onClick={onClose}>
            {settled ? gt({ context: "button, closes the dialog" })`Close` : gt`Cancel`}
          </Button>
          {settled || looked.state === "several" ? null : (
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
