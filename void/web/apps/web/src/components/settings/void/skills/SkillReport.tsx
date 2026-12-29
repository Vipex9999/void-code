// Void Code: what is known about a skill from the net, part by part: who it is by, what the check found, and every file to
// read as plain text. For the window before installing (InstallDialog.tsx) and for a newer version (UpdateReview.tsx).
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  InfoIcon,
  ScanSearchIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../../ui/collapsible";
import { Spinner } from "../../../ui/spinner";
import { SettingsGroup } from "../../SettingsGroup";
import {
  githubUrl,
  runsUnasked,
  scriptLanguage,
  worthKnowing,
  type FileAnswer,
  type Finding,
  type Report,
} from "./discover.logic";
import { sizeText } from "./SkillDetails.logic";
import { checkText, skillErrorText, sourceName, splitSkillId, tokensText } from "./skillTexts";
import { getSkills } from "./useSkills";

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
        ) : from.source === "link" ? (
          <Found icon={InfoIcon} title={gt`Not in Void Code's list`} action={null}>
            {gt`Nobody has chosen this skill for you. Only install it if you trust its maker.`}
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
            {runsUnasked(report.tools)
              ? gt`Installing starts nothing. Your agent can run them later, and this skill lets it do so without asking you.`
              : gt`Installing starts nothing. Your agent can run them later. Whether it asks first is up to you, under Model & permissions.`}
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
            icon={ScanSearchIcon}
            title={notes.length === 0 ? gt`No known warning signs` : gt`What the check can't tell`}
            action={null}
          >
            {gt`Void Code looks for hidden characters, programs and disguised code. It can't judge whether the instructions are harmless.`}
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

export const Quiet = ({ children }: { readonly children: ReactNode }) => (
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

export function Found({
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
export function Findings({ findings }: { readonly findings: readonly Finding[] }) {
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
export function Fold({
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
