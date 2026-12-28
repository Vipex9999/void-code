// Void Code: a skill from the net before it is installed: who it is by, what is in it, what the check found, and every
// file to read. The service loads and checks it (void/extensions/skills/install.mjs); this shows it as plain text and
// installs exactly what was shown.
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  InfoIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useStableCallback } from "../../../../hooks/useStableCallback";
import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../../ui/collapsible";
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
import {
  githubUrl,
  scriptLanguage,
  wayOf,
  worthKnowing,
  type Finding,
  type Report,
} from "./discover.logic";
import { sizeText } from "./SkillDetails.logic";
import { checkText, skillErrorText, sourceName, splitSkillId, tokensText } from "./skillTexts";
import { getSkills, sendSkills, type SkillsHandle } from "./useSkills";

/** A skill of the list, with the words the list has for it. */
export interface InstallRequest {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly by: string;
}

type Looked =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: string }
  | { readonly state: "ready"; readonly report: Report };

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
  const [looked, setLooked] = useState<Looked>({ state: "loading" });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What the service keeps for this window; it lets go of it when the window closes.
  const token = useRef<string | null>(null);
  const report = looked.state === "ready" ? looked.report : null;
  const way = report ? wayOf(report) : "free";
  const mine = report?.inTheWay[0]?.id ?? null;
  // There is nothing to decide: it can't be installed, or is there.
  const settled = report !== null && (!report.token || way === "same" || way === "foreign");

  const forget = useStableCallback(() => {
    if (token.current !== null) void sendSkills("/discover/forget", { token: token.current });
    token.current = null;
  });
  const show = (id: string) => {
    onClose();
    onShow(id);
  };

  const look = useStableCallback(async (isWanted: () => boolean = () => true) => {
    setLooked({ state: "loading" });
    const answer = await sendSkills<Report>("/discover/preview", { id: request.id });
    if (!isWanted()) {
      if (answer.ok && answer.token) void sendSkills("/discover/forget", { token: answer.token });
      return;
    }
    token.current = answer.ok ? answer.token : null;
    setLooked(
      answer.ok ? { state: "ready", report: answer } : { state: "failed", error: answer.error },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- has the skill loaded by a local service, outside React
  useEffect(() => {
    let wanted = true;
    void look(() => wanted);
    return () => {
      wanted = false;
      forget();
    };
  }, [look, forget]);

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
      if (["looked-too-long", "name-taken", "changed", "unknown-id"].includes(answer.error)) {
        token.current = null;
        void look();
      }
      return;
    }
    token.current = null;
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
        ) : (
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
                      ? gt`You have a skill called ${{ name: looked.report.name }} already. It belongs to another program, so it can't be replaced here.`
                      : gt`You have a skill called ${{ name: looked.report.name }} already. If you replace it, yours goes to the archive.`}
                </VoidNotice>
              </SettingsGroup>
            )}
            <Look report={looked.report} by={request.by} />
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

const FREE_LICENSES: ReadonlySet<string> = new Set(["Apache-2.0", "MIT", "BSD", "ISC", "CC0-1.0"]);

/** Everything there is to know about it. */
export function Look({ report, by }: { readonly report: Report; readonly by: string }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  // Which files are open, and whether the list of them is.
  const [listed, setListed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const files = useRef<HTMLDivElement>(null);
  const { from, scripts, stops } = report;
  const notes = worthKnowing(report.notes);
  const language = scriptLanguage(scripts);
  const size = report.files.reduce((sum, file) => sum + file.size, 0);
  const count = report.files.length;
  const readable = report.token !== null;

  const show = (file: string) => {
    setListed(true);
    setOpen(file);
    // Once it is open.
    window.setTimeout(() => files.current?.scrollIntoView({ block: "nearest" }), 60);
  };
  const lookAt = (file: string | undefined) =>
    readable && file !== undefined && report.files.some(({ path }) => path === file) ? (
      <Button
        size="xs"
        variant="outline"
        aria-label={gt`Look at ${{ name: file }}`}
        onClick={() => show(file)}
      >
        {gt`Look`}
      </Button>
    ) : null;

  return (
    <>
      <SettingsGroup>
        <Fact label={gt`By`}>
          {by}{" "}
          <Quiet>
            {"· "}
            <a
              href={githubUrl(from)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
            >
              {gt`${{ repository: from.repo }} on GitHub`}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
          </Quiet>
        </Fact>
        <Fact label={gt({ context: "date of a skill" })`As of`}>
          {from.date === null
            ? gt`Unknown`
            : new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(from.date)}{" "}
          <Quiet>
            {readable
              ? gt`· ${{ version: from.commit.slice(0, 7) }}, stays that way until you update it`
              : `· ${from.commit.slice(0, 7)}`}
          </Quiet>
        </Fact>
        <Fact label={gt`License`}>
          {report.license === null ? (
            gt`None found`
          ) : (
            <>
              {report.license.replace(/-(?=\d)/, " ")}{" "}
              {FREE_LICENSES.has(report.license) ? <Quiet>{gt`· free to use`}</Quiet> : null}
            </>
          )}
        </Fact>
        <Fact label={gt`Contents`}>
          {count === 1 ? gt`1 file` : gt`${{ count }} files`}, {sizeText(size, locale)}{" "}
          <Quiet>{gt`· ${{ tokens: tokensText(report.tokens, locale, m) }} per thread`}</Quiet>
        </Fact>
        {readable && report.agents.length > 0 ? (
          <Fact label={gt`Then in`}>
            {new Intl.ListFormat(locale, { type: "conjunction" }).format(report.agents)}{" "}
            <Quiet>{gt`· from the next thread on`}</Quiet>
          </Fact>
        ) : null}
      </SettingsGroup>
      <SettingsGroup>
        {stops.length > 0 ? (
          <Found
            icon={CircleAlertIcon}
            warns
            title={gt`Void Code doesn't install this skill`}
            action={null}
          >
            <Findings findings={stops} />
          </Found>
        ) : null}
        {scripts.length > 0 ? (
          <Found
            icon={FileCodeIcon}
            title={
              language === null
                ? scripts.length === 1
                  ? gt`Contains 1 script`
                  : gt`Contains ${{ count: scripts.length }} scripts`
                : scripts.length === 1
                  ? gt`Contains 1 ${{ language }} script`
                  : gt`Contains ${{ count: scripts.length }} ${{ language }} scripts`
            }
            action={lookAt(scripts[0]?.path)}
          >
            {gt`Installing starts nothing. Your agent can run them later. Whether it asks first is up to you, under Model & permissions.`}
          </Found>
        ) : null}
        {notes.length > 0 ? (
          <Found
            icon={InfoIcon}
            title={gt`Good to know`}
            action={lookAt(notes.flatMap(({ places }) => places).at(0)?.file)}
          >
            <Findings findings={notes} />
            {report.tools.length > 0 ? (
              <p className="[overflow-wrap:anywhere]">
                {gt`Without asking: ${{ tools: report.tools.join(", ") }}`}
              </p>
            ) : null}
          </Found>
        ) : null}
        {stops.length === 0 ? (
          <Found
            icon={ShieldCheckIcon}
            title={notes.length === 0 ? gt`Check found nothing` : gt`Check passed`}
            action={null}
          >
            {gt`No hidden characters, no programs, no disguised code. That is no guarantee.`}
          </Found>
        ) : null}
        {report.cloud === true ? (
          <Found icon={InfoIcon} title={gt`Also comes from claude.ai`} action={null}>
            {gt`That copy is turned off, so that Claude doesn't have it twice.`}
          </Found>
        ) : null}
        {report.others.length > 0 ? (
          <Found icon={InfoIcon} title={gt`Others have this name too`} action={null}>
            {gt`They stay as they are: ${{
              sources: report.others.map((id) => sourceName(splitSkillId(id).source, m)).join(", "),
            }}`}
          </Found>
        ) : null}
      </SettingsGroup>
      <div ref={files}>
        <SettingsGroup>
          {readable ? (
            <FileText token={report.token!} path="SKILL.md" label={gt`Read the instructions`} />
          ) : null}
          <Fold
            open={listed}
            onOpenChange={setListed}
            label={count === 1 ? gt`See the file` : gt`See all ${{ count }} files`}
          >
            <div className="pb-2">
              {report.files.map((file) =>
                readable ? (
                  <FileText
                    key={file.path}
                    inner
                    token={report.token!}
                    path={file.path}
                    label={file.path}
                    size={sizeText(file.size, locale)}
                    open={open === file.path}
                    onOpenChange={(next) => setOpen(next ? file.path : null)}
                  />
                ) : (
                  <p
                    key={file.path}
                    className="flex gap-3 px-3 py-1 text-muted-foreground text-xs sm:px-4"
                  >
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.path}</span>
                    {sizeText(file.size, locale)}
                  </p>
                ),
              )}
            </div>
          </Fold>
        </SettingsGroup>
      </div>
    </>
  );
}

const Quiet = ({ children }: { readonly children: ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-x-3 px-3 py-2 text-xs sm:flex-row sm:px-4">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 text-foreground [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}

function Found({
  icon: Icon,
  warns = false,
  title,
  action,
  children,
}: {
  readonly icon: LucideIcon;
  readonly warns?: boolean;
  readonly title: string;
  readonly action: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-2.5 text-xs sm:px-4">
      <Icon
        aria-hidden
        className={cn(
          "mt-px size-4 shrink-0",
          warns ? "text-warning-foreground" : "text-muted-foreground",
        )}
      />
      <div className="min-w-0 flex-1 space-y-0.5 text-muted-foreground">
        <p className="font-medium text-foreground">{title}</p>
        {typeof children === "string" ? <p className="text-pretty">{children}</p> : children}
      </div>
      {action}
    </div>
  );
}

/** What was found, each with the first place it stands at. */
function Findings({ findings }: { readonly findings: readonly Finding[] }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <ul className="space-y-0.5">
      {findings.map(({ code, count, places }) => {
        const [first] = places;
        return (
          <li key={code} className="[overflow-wrap:anywhere]">
            {checkText(code, m)}{" "}
            {first === undefined ? null : (
              <span className="opacity-80">
                {first.line === null
                  ? first.file
                  : gt`${{ file: first.file }}, line ${{ line: first.line }}`}
                {count > 1 ? ` (+${count - 1})` : null}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A line that opens what is below it. */
function Fold({
  open,
  onOpenChange,
  label,
  size,
  inner = false,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly label: string;
  readonly size?: string | undefined;
  readonly inner?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger
        className={cn(
          "flex w-full cursor-pointer items-center gap-3 px-3 text-start text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-4",
          inner ? "py-1 text-muted-foreground" : "rounded-xl py-2.5 text-foreground",
        )}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
        {size === undefined ? null : <span className="shrink-0">{size}</span>}
      </CollapsibleTrigger>
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </Collapsible>
  );
}

type FileAnswer = { readonly text: string | null; readonly cut: boolean };

/** One file as plain text, read when it is opened. Nothing in it is drawn or run. */
function FileText({
  token,
  path,
  label,
  size,
  inner = false,
  open: asked,
  onOpenChange,
}: {
  readonly token: string;
  readonly path: string;
  readonly label: string;
  readonly size?: string;
  readonly inner?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [own, setOwn] = useState(false);
  const [file, setFile] = useState<FileAnswer | { readonly error: string } | null>(null);
  const open = asked ?? own;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file from a local service, outside React
  useEffect(() => {
    if (!open || file !== null) return;
    let current = true;
    const parameters = new URLSearchParams({ token, path });
    void getSkills<FileAnswer>(`/discover/file?${parameters}`).then((answer) => {
      if (current) setFile(answer.ok ? answer : { error: answer.error });
    });
    return () => {
      current = false;
    };
  }, [open, file, token, path]);
  return (
    <Fold open={open} onOpenChange={onOpenChange ?? setOwn} label={label} size={size} inner={inner}>
      <div className="px-3 pb-3 sm:px-4">
        {file === null ? (
          <Spinner size="xs" tone="muted" />
        ) : "error" in file ? (
          <p className="text-muted-foreground text-xs">{skillErrorText(file.error, m)}</p>
        ) : file.text === null ? (
          <p className="text-muted-foreground text-xs">{gt`No text: a picture or something like it.`}</p>
        ) : (
          <pre
            tabIndex={0}
            aria-label={path}
            className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-background p-3 font-mono text-2xs text-muted-foreground leading-relaxed [overflow-wrap:anywhere]"
          >
            {file.text}
            {file.cut ? `\n\n… ${gt`The rest is too long to show here.`}` : null}
          </pre>
        )}
      </div>
    </Fold>
  );
}
