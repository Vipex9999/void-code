// Void Code: setting up Telegram in three steps (plan 4.5), opened from its settings page in place of the
// plain setup dialog: 1 the bot (token, a new bot from BotFather, or a file), 2 pairing with the user's Telegram,
// 3 done. Every step talks to the Telegram service; the token goes there once and never comes back (the window
// sees "123456:••••" at most).
import { useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  CircleDashedIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileIcon,
  HourglassIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { cn, isWindowsPlatform } from "~/lib/utils";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { ensureLocalApi } from "../../../localApi";
import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { QRCodeSvg } from "../../ui/qr-code";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../ui/wizard";
import { VoidStepDots } from "../../void/ui/VoidStepDots";
import { hostText, type ExtensionView } from "./extensions.logic";
import {
  BOTFATHER_URL,
  cleanFilePath,
  displayCode,
  extractToken,
  initialWizardStep,
  minutesLeft,
  pairingPhase,
  setupChecklist,
  suggestBotNames,
  tokenProblem,
  wizardKind,
  type ChecklistItem,
  type PairingPhase,
  type TokenProblem,
  type WizardKind,
} from "./telegram.logic";
import { openLink, serviceError } from "./telegramUi";
import type { ExtensionsHandle } from "./useExtensions";
import { copyText, type TelegramHandle, useTelegram } from "./useTelegram";

type Step = 0 | 1 | 2;

/** A file the user picks is read here only for its token; bigger files are not what they meant to pick. */
const MAX_PICKED_FILE_BYTES = 1024 * 1024;

export function TelegramSetupWizard({
  extension,
  handle,
  kind: asked,
  onClose,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  /** "setup", "import", "token" (replace the token) or "repair" (pair again); anything else counts as setup. */
  kind: string;
  /** `customize`: the user wants to adjust the settings next, so the page opens them. */
  onClose: (customize?: boolean) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const kind = wizardKind(asked);
  const telegram = useTelegram(true, true);
  const state = telegram.state;
  const [chosen, setChosen] = useState<Step | null>(null);
  // A takeover from a file asks in the existing chat first; the pairing step then waits for that tap.
  const [importAsked, setImportAsked] = useState(false);
  // The first step follows what is missing, read once from a fresh answer (the kept one may be old) and then
  // fixed: a token saved in step 1 must not move the wizard on before the user presses "Next".
  if (chosen === null && state && telegram.fresh) setChosen(initialWizardStep(state, kind));
  const step = chosen;
  const steps = [gt`Bot`, gt`Pair`, gt`Done`];
  // Leaving during pairing closes the window on the service; it would otherwise wait (and poll) for 10 minutes.
  const close = (customize?: boolean) => {
    if (step === 1) void telegram.post("pairing/cancel");
    onClose(customize);
  };
  const titles = [gt`Connect Telegram Remote`, gt`Pair with your Telegram`, gt`Done`];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <WizardPopup>
        {/* The smoke test finds every setup window by this marker. */}
        <span hidden data-void-setup="telegram" />
        <WizardHeader
          title={step === null ? gt`Connect Telegram Remote` : titles[step]}
          description={
            // What Telegram Remote is, in full: before the first step, and for whoever opens "Details" later.
            step === 0 || step === 2 ? hostText(extension.description, locale) : undefined
          }
        >
          <VoidStepDots steps={steps} current={step ?? 0} />
        </WizardHeader>
        {step === null ? (
          <WizardPanel>
            <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="sm" aria-hidden />
              {telegram.unreachable
                ? gt`Telegram Remote doesn't answer. Restart Void Code, then try again.`
                : gt`Checking…`}
            </p>
          </WizardPanel>
        ) : step === 0 ? (
          <BotStep
            telegram={telegram}
            kind={kind}
            onLater={() => close()}
            onNext={(takeover) => {
              setImportAsked(takeover);
              // Replacing the token of a paired bot keeps the pairing: nothing else to do. A takeover asks in
              // the existing chat first; a new bot (switching bots drops the old pairing) needs step 2.
              if (kind === "token" && telegram.state?.owner && !takeover) onClose();
              else setChosen(takeover || !telegram.state?.owner ? 1 : 2);
            }}
          />
        ) : step === 1 ? (
          <PairStep
            telegram={telegram}
            importAsked={importAsked}
            onBack={() => {
              void telegram.post("pairing/cancel");
              setChosen(0);
            }}
            onPaired={() => setChosen(2)}
            onClose={() => close()}
          />
        ) : (
          <DoneStep extension={extension} handle={handle} telegram={telegram} onClose={onClose} />
        )}
      </WizardPopup>
    </Dialog>
  );
}

type TokenCheck =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | {
      readonly kind: "ok";
      readonly bot: { readonly username: string | null; readonly name: string | null };
      readonly webhook: { readonly host: string } | null;
      readonly takeover: boolean;
      readonly takeoverFailed: boolean;
      /** Another PC's Void Code marked this bot as its own ("active on <PC>"). */
      readonly usedBy: string | null;
    }
  | { readonly kind: "error"; readonly problem: TokenProblem };

function BotStep({
  telegram,
  kind,
  onLater,
  onNext,
}: {
  telegram: TelegramHandle;
  kind: WizardKind;
  onLater: () => void;
  onNext: (takeover: boolean) => void;
}) {
  const gt = useGT();
  const state = telegram.state;
  const configured = Boolean(state?.configured && !state.secretsError);
  // Without a bot the field stands there anyway; a keyring that opens meanwhile shows the bot it kept.
  const [replacing, setReplacing] = useState(kind === "token");
  const [input, setInput] = useState("");
  const [check, setCheck] = useState<TokenCheck>({ kind: "idle" });
  const [showImport, setShowImport] = useState(kind === "import");
  const submitted = useRef<string | null>(null);
  const timer = useRef<number | null>(null);
  const fieldId = useId();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending check timer on unmount
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const extraction = extractToken(input);

  const submit = async (token: string) => {
    if (submitted.current === token) return;
    submitted.current = token;
    setCheck({ kind: "checking" });
    const answer = await telegram.post("token", { token });
    if (submitted.current !== token) return; // a newer paste took over
    if (!answer.ok) {
      submitted.current = null;
      setCheck({ kind: "error", problem: tokenProblem(answer.error) });
      return;
    }
    // Stored: the token leaves the window's memory; only the bot's name stays.
    setInput("");
    setReplacing(false);
    setCheck(acceptedCheck(answer.body, false));
  };

  const onInput = (value: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    const found = extractToken(value);
    // Only the token stays in the field, not the rest of BotFather's message.
    setInput(found.kind === "token" ? found.token : value);
    if (found.kind !== "token") {
      submitted.current = null;
      setCheck({ kind: "idle" });
      return;
    }
    // A short pause: typing by hand passes through many "valid" lengths before the token is complete.
    timer.current = window.setTimeout(() => void submit(found.token), 400);
  };

  const pasteFromClipboard = async () => {
    try {
      onInput(await navigator.clipboard.readText());
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Couldn't read the clipboard. Paste with Ctrl+V.`,
      });
    }
  };

  const ok = check.kind === "ok";
  const ready = configured && !replacing && check.kind !== "checking";
  const waits = state?.connection?.state;
  if (waits === "no_keyring" || waits === "keyring_locked")
    return (
      <>
        <WizardPanel>
          <KeyringNote telegram={telegram} locked={waits === "keyring_locked"} />
        </WizardPanel>
        <WizardFooter>
          <Button variant="ghost" onClick={onLater}>
            {gt`Later`}
          </Button>
        </WizardFooter>
      </>
    );
  const bot = ok
    ? check.bot
    : state?.bot
      ? { username: state.bot.username, name: state.bot.name }
      : null;

  return (
    <>
      <WizardPanel>
        <div className="space-y-4 text-sm">
          {configured && !replacing ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <CheckIcon aria-hidden className="size-4 shrink-0 text-void-gold-foreground" />
                <span className="[overflow-wrap:anywhere]">
                  {bot?.username
                    ? gt`Bot @${{ bot: bot.username }} is set up (${{ token: state?.token ?? "••••" }})`
                    : gt`A bot is set up (${{ token: state?.token ?? "••••" }})`}
                </span>
              </span>
              <Button size="xs" variant="ghost" onClick={() => setReplacing(true)}>
                {gt`Use another token`}
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={fieldId} className="font-medium text-xs">
                  {gt`Token from @BotFather`}
                </label>
                {configured ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      if (timer.current !== null) window.clearTimeout(timer.current);
                      submitted.current = null;
                      setInput("");
                      setCheck({ kind: "idle" });
                      setReplacing(false);
                    }}
                  >
                    {gt`Keep the current token`}
                  </Button>
                ) : null}
              </div>
              <div className="flex gap-2">
                <Input
                  nativeInput
                  id={fieldId}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  font="mono"
                  placeholder="123456789:AAH…"
                  value={input}
                  aria-describedby={`${fieldId}-hint`}
                  onChange={(event) => onInput(event.target.value)}
                  onPaste={(event) => {
                    // A one-line field drops the line breaks of a pasted message and glues the token to the
                    // words around it; the clipboard's own text keeps them, so the token is found.
                    const text = event.clipboardData.getData("text");
                    if (!text) return;
                    event.preventDefault();
                    onInput(text);
                  }}
                />
                <Button variant="outline" onClick={() => void pasteFromClipboard()}>
                  {gt`Paste`}
                </Button>
              </div>
              <p id={`${fieldId}-hint`} aria-live="polite" className="min-h-4 text-xs">
                <TokenHint extraction={extraction.kind} check={check} />
              </p>
            </div>
          )}

          {ok && check.webhook ? (
            <WebhookNote telegram={telegram} host={check.webhook.host} />
          ) : null}
          {ok && check.usedBy ? (
            <p
              role="alert"
              className="flex items-start gap-1.5 rounded-lg border border-warning/40 px-3 py-2 text-xs"
            >
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
              {gt`This bot is already used by another PC (${{ pc: check.usedBy }}). Create a bot of its own for this PC – two PCs on one bot take each other's messages away.`}
            </p>
          ) : null}
          {ok && check.takeoverFailed ? (
            <p className="text-muted-foreground text-xs">
              {gt`The question in your existing chat couldn't be sent. Pair with the QR code in the next step instead.`}
            </p>
          ) : null}

          <details className="rounded-lg border px-3 py-2">
            <summary className="cursor-pointer text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
              <span className="text-muted-foreground">{gt`No bot yet?`}</span>{" "}
              <span className="font-medium">{gt`Create a new bot`}</span>
            </summary>
            <NewBotGuide pcName={state?.pcName ?? ""} />
          </details>

          <div className="rounded-lg border px-3 py-2">
            <button
              type="button"
              className="w-full cursor-pointer text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              aria-expanded={showImport}
              onClick={() => setShowImport((current) => !current)}
            >
              <span className="text-muted-foreground">{gt`Bot already used by another program?`}</span>{" "}
              <span className="font-medium">{gt`Import from file…`}</span>
            </button>
            {showImport ? (
              <ImportFromFile
                telegram={telegram}
                onAccepted={(body, viaPath) => {
                  setReplacing(false);
                  const accepted = acceptedCheck(body, viaPath);
                  setCheck(accepted);
                  // The question went to the existing chat: the next step waits for that tap.
                  if (accepted.kind === "ok" && accepted.takeover) onNext(true);
                }}
              />
            ) : null}
          </div>
        </div>
      </WizardPanel>
      <WizardFooter
        leading={
          <span className="text-muted-foreground text-xs">
            {gt`Everything runs on this PC. Only Telegram sees the messages.`}
          </span>
        }
      >
        <Button variant="ghost" onClick={onLater}>
          {gt`Later`}
        </Button>
        <Button disabled={!ready} onClick={() => onNext(false)}>
          {gt`Next`}
        </Button>
      </WizardFooter>
    </>
  );
}

/** On Linux the token lies in the keyring: as long as that is missing or locked, no token can be read or stored. */
function KeyringNote({ telegram, locked }: { telegram: TelegramHandle; locked: boolean }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-warning/40 px-3 py-2 text-sm">
      <div role="status" className="flex min-w-0 items-start gap-2">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium">
            {locked ? gt`Your keyring is locked` : gt`No keyring can be reached`}
          </p>
          <p className="text-muted-foreground text-xs">
            {locked
              ? gt`Unlock it and Telegram Remote goes on. Your token is still there.`
              : gt`Telegram Remote keeps your token only there. Install gnome-keyring, or turn on “Secret Service” in the keyring you have. Then sign in to your computer again.`}
          </p>
        </div>
      </div>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await telegram.post("retry");
          setBusy(false);
        }}
      >
        {busy ? <Spinner size="xs" /> : null}
        {locked ? gt`Unlock` : gt`Check again`}
      </Button>
    </div>
  );
}

/** What POST /token or /import-file returned, as the step shows it. */
function acceptedCheck(body: Readonly<Record<string, unknown>>, viaPath: boolean): TokenCheck {
  const bot = (body.bot ?? {}) as { username?: unknown; name?: unknown };
  const webhook = body.webhook as { host?: unknown } | null | undefined;
  const takeover = body.takeover as { sent?: unknown } | null | undefined;
  const usedBy = body.usedBy as { pc?: unknown } | null | undefined;
  return {
    kind: "ok",
    bot: {
      username: typeof bot.username === "string" ? bot.username : null,
      name: typeof bot.name === "string" ? bot.name : null,
    },
    webhook: webhook && typeof webhook === "object" ? { host: String(webhook.host ?? "") } : null,
    takeover: viaPath && takeover?.sent === true,
    takeoverFailed: viaPath && !!takeover && takeover.sent === false,
    usedBy: usedBy && typeof usedBy.pc === "string" && usedBy.pc ? usedBy.pc : null,
  };
}

function TokenHint({ extraction, check }: { extraction: string; check: TokenCheck }) {
  const gt = useGT();
  if (check.kind === "checking")
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <Spinner size="xs" aria-hidden />
        {gt`Checking with Telegram…`}
      </span>
    );
  if (check.kind === "ok")
    return (
      <span className="flex items-center gap-1.5 text-foreground">
        <CheckIcon aria-hidden className="size-3.5 text-void-gold-foreground" />
        {check.bot.username ? gt`Found @${{ bot: check.bot.username }}` : gt`Bot found`}
      </span>
    );
  if (check.kind === "error") return <ProblemText problem={check.problem} />;
  switch (extraction) {
    case "none":
      return (
        <span className="text-muted-foreground">
          {gt`No token found yet. It looks like 123456789:AAH… – you can paste BotFather's whole message.`}
        </span>
      );
    case "partial":
      return (
        <span className="text-warning-foreground">
          {gt`That looks like part of a token. Copy BotFather's whole message instead – Void Code finds the token in it.`}
        </span>
      );
    case "several":
      return (
        <span className="text-warning-foreground">{gt`Several tokens found. Paste just one.`}</span>
      );
    case "too_long":
      return (
        <span className="text-warning-foreground">{gt`That is too much text for a token.`}</span>
      );
    default:
      return (
        <span className="text-muted-foreground">
          {gt`Paste the token or BotFather's whole message; Void Code finds the token in it.`}
        </span>
      );
  }
}

function ProblemText({ problem }: { problem: TokenProblem }) {
  const gt = useGT();
  const text = (() => {
    switch (problem) {
      case "invalid":
        return gt`Telegram doesn't know this token. Copy it again from @BotFather.`;
      case "unreachable":
        return gt`Telegram can't be reached right now. Check the internet connection and try again.`;
      case "no_token":
        return gt`No bot token found.`;
      case "several":
        return gt`The file holds several tokens. Paste the right one instead.`;
      case "file_unreadable":
        return gt`The file can't be read. Check the path.`;
      case "file_too_large":
        return gt`The file is too large for a settings file.`;
      case "file_binary":
        return gt`That is not a text file.`;
      case "file_empty":
        return gt`The file is empty.`;
      case "path":
        return gt`Enter the full path of the file, for example ${{ example: isWindowsPlatform(navigator.platform) ? "C:\\Users\\you\\telegram.local.json" : "/home/you/telegram.local.json" }}.`;
      case "secret_store":
        return gt`The token couldn't be stored safely with this user account.`;
      case "no_keyring":
        return gt`No keyring can be reached. Install gnome-keyring, or turn on “Secret Service” in the keyring you have. Then sign in to your computer again.`;
      case "keyring_locked":
        return gt`Your keyring is locked. Unlock it and try again.`;
      case "unsupported":
        return gt`Telegram Remote runs in the Void Code app on Windows and Linux.`;
      case "busy":
        return gt`Telegram Remote is still starting. Try again in a moment.`;
      case "service":
        return gt`Something went wrong. Try again.`;
    }
  })();
  return (
    <span role="alert" className="flex items-center gap-1.5 text-destructive">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {text}
    </span>
  );
}

function WebhookNote({ telegram, host }: { telegram: TelegramHandle; host: string }) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  if (state === "done")
    return <p className="text-muted-foreground text-xs">{gt`Webhook removed.`}</p>;
  return (
    <div className="space-y-2 rounded-lg border border-warning/40 px-3 py-2 text-xs">
      <p className="flex items-start gap-1.5">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
        {gt`This bot sends its messages to a web address (${{ host }}), a so-called webhook. Void Code can only receive them once it is removed.`}
      </p>
      <Button
        size="xs"
        variant="outline"
        disabled={state === "busy"}
        onClick={async () => {
          const confirmed = await ensureLocalApi().dialogs.confirm(
            gt`Remove the webhook of this bot? A program that receives messages through it stops getting them; Void Code receives them itself instead.`,
          );
          if (!confirmed) return;
          setState("busy");
          const answer = await telegram.post("webhook/delete");
          setState(answer.ok ? "done" : "failed");
        }}
      >
        {state === "busy" ? <Spinner size="xs" /> : null}
        {gt`Remove webhook`}
      </Button>
      {state === "failed" ? (
        <p role="alert" className="text-destructive">
          {gt`Couldn't remove the webhook`}
        </p>
      ) : null}
    </div>
  );
}

/** The rolls in turn, as the random source for one suggestion. */
function fromRolls(rolls: readonly number[]): () => number {
  let next = 0;
  return () => rolls[next++ % rolls.length] ?? 0;
}

function NewBotGuide({ pcName }: { pcName: string }) {
  const gt = useGT();
  // Two random values per suggestion; "Suggest another name" draws new ones.
  const [rolls, setRolls] = useState<readonly [number, number]>(() => [
    Math.random(),
    Math.random(),
  ]);
  const suggestion = suggestBotNames(pcName, fromRolls(rolls));
  return (
    <div className="mt-3 flex flex-col gap-4 sm:flex-row">
      <a
        href={BOTFATHER_URL}
        onClick={(event) => {
          event.preventDefault();
          openLink(BOTFATHER_URL, gt);
        }}
        className="shrink-0 self-start rounded-md bg-white p-1.5"
      >
        <QRCodeSvg
          value={BOTFATHER_URL}
          size={96}
          level="M"
          marginSize={2}
          title={gt`QR code for @BotFather`}
        />
      </a>
      <ol className="min-w-0 flex-1 list-decimal space-y-2 ps-4 text-xs marker:text-muted-foreground">
        <li>
          <span className="me-2">{gt`Open @BotFather (scan the code or use the button).`}</span>
          <Button size="xs" variant="outline" onClick={() => openLink(BOTFATHER_URL, gt)}>
            {gt`Open BotFather`}
            <ExternalLinkIcon aria-hidden />
          </Button>
        </li>
        <li>
          {gt`Send the command`} <code className="rounded bg-muted px-1 font-mono">/newbot</code>
        </li>
        <li className="space-y-1">
          <div>{gt`Name:`}</div>
          <CopyLine value={suggestion.name} label={gt`Copy name`} />
        </li>
        <li className="space-y-1">
          <div>{gt`Username:`}</div>
          <CopyLine value={suggestion.username} label={gt`Copy username`} />
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setRolls([Math.random(), Math.random()])}
          >
            {gt`Suggest another name`}
          </Button>
          <p className="text-muted-foreground">
            {gt`Name taken? Just type another one – it has to end in "bot".`}
          </p>
        </li>
        <li>{gt`Copy the token from BotFather's answer and paste it above.`}</li>
      </ol>
    </div>
  );
}

/** A value with a copy button that says "Copied" for a moment. */
function CopyLine({ value, label }: { value: string; label: string }) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the "Copied" timer on unmount
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <div className="flex min-w-0 items-center gap-2">
      <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono">{value}</code>
      <Button
        size="xs"
        variant="ghost"
        aria-label={label}
        onClick={async () => {
          if (!(await copyText(value))) {
            toastManager.add({ type: "error", title: gt`Couldn't copy` });
            return;
          }
          setCopied(true);
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? (
          <CheckIcon aria-hidden className="text-void-gold-foreground" />
        ) : (
          <CopyIcon aria-hidden />
        )}
        <span aria-live="polite">{copied ? gt`Copied` : gt`Copy`}</span>
      </Button>
    </div>
  );
}

function ImportFromFile({
  telegram,
  onAccepted,
}: {
  telegram: TelegramHandle;
  onAccepted: (body: Readonly<Record<string, unknown>>, viaPath: boolean) => void;
}) {
  const gt = useGT();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TokenProblem | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pathId = useId();

  const importPath = async () => {
    const clean = cleanFilePath(path);
    if (!clean) {
      setProblem("path");
      return;
    }
    setBusy(true);
    setProblem(null);
    const answer = await telegram.post("import-file", { path: clean });
    setBusy(false);
    if (!answer.ok) setProblem(tokenProblem(answer.error));
    else onAccepted(answer.body, true);
  };

  // A picked file: the window cannot know its path, so only the token is taken from it (read here, sent to the
  // service once) and pairing follows with the QR code instead of a question in the existing chat.
  const importPicked = async (file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    if (file.size > MAX_PICKED_FILE_BYTES) {
      setProblem("file_too_large");
      return;
    }
    let text = "";
    try {
      text = await file.text();
    } catch {
      setProblem("file_unreadable");
      return;
    }
    const found = extractToken(text);
    if (found.kind !== "token") {
      setProblem(
        found.kind === "several" ? "several" : found.kind === "empty" ? "file_empty" : "no_token",
      );
      return;
    }
    setBusy(true);
    const answer = await telegram.post("token", { token: found.token });
    setBusy(false);
    if (!answer.ok) setProblem(tokenProblem(answer.error));
    else onAccepted(answer.body, false);
  };

  return (
    <div className="mt-3 space-y-2 text-xs">
      <label htmlFor={pathId} className="block text-muted-foreground">
        {gt`Where the file is on this PC. Only the bot token and your chat are read from it; the file stays as it is.`}
      </label>
      <div className="flex gap-2">
        <Input
          nativeInput
          id={pathId}
          size="sm"
          spellCheck={false}
          // oxlint-disable-next-line t3code/no-untranslated-copy -- an example file path
          placeholder="C:\Users\…\telegram.local.json"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void importPath();
          }}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !path.trim()}
          onClick={() => void importPath()}
        >
          {busy ? <Spinner size="xs" /> : null}
          {gt`Import`}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
        <span>{gt`Tip: Shift + right-click on the file → "Copy as path".`}</span>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <FileIcon aria-hidden />
          {gt`Choose file (token only)`}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,.env,.txt,.cfg,.ini,text/plain,application/json"
          className="hidden"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            void importPicked(file);
          }}
        />
      </div>
      {problem ? (
        <p aria-live="polite">
          <ProblemText problem={problem} />
        </p>
      ) : null}
    </div>
  );
}

interface PairingLinks {
  readonly deepLink: string;
  readonly code: string;
  readonly botUsername: string;
}

function PairStep({
  telegram,
  importAsked,
  onBack,
  onPaired,
  onClose,
}: {
  telegram: TelegramHandle;
  importAsked: boolean;
  onBack: () => void;
  onPaired: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const state = telegram.state;
  const [links, setLinks] = useState<PairingLinks | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [mode, setMode] = useState<"import" | "qr">(importAsked ? "import" : "qr");
  // The owner's pairedAt when this step began: re-pairing keeps the old owner until the new one is confirmed.
  // The step only opens once the service answered, so the state is known here.
  const [baseline] = useState<number | null>(() => telegram.state?.owner?.pairedAt ?? null);
  const started = useRef(false);
  const paired = useRef(false);
  const reportPaired = useStableCallback(onPaired);

  const start = useStableCallback(async () => {
    setMode("qr");
    setStarting(true);
    setStartError(null);
    setConfirmError(null);
    const answer = await telegram.post("pairing/start");
    setStarting(false);
    const body = answer.body;
    if (!answer.ok || typeof body.deepLink !== "string" || typeof body.code !== "string") {
      setStartError(answer.error ?? "service");
      return;
    }
    setLinks({
      deepLink: body.deepLink,
      code: body.code,
      botUsername: typeof body.botUsername === "string" ? body.botUsername : "",
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens a pairing window on the service once per step
  useEffect(() => {
    // A takeover already has its window (the question in the existing chat); the ref keeps it to one start even
    // when React runs the effect twice. Leaving the step cancels the window (see close and onBack).
    if (started.current || importAsked) return;
    started.current = true;
    void start();
  }, [importAsked, start]);

  const phase: PairingPhase = pairingPhase(state, baseline, now);
  const phaseKind = phase.kind;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the service reports the pairing; the step follows it
  useEffect(() => {
    if (phaseKind === "paired" && !paired.current) {
      paired.current = true;
      reportPaired();
      return;
    }
    // The takeover question ran out (3 min) or was declined: pairing continues with the QR code.
    if (mode === "import" && (phaseKind === "expired" || phaseKind === "idle")) void start();
  }, [phaseKind, mode, reportPaired, start]);

  const confirm = async (fromId: number) => {
    setConfirming(true);
    setConfirmError(null);
    const answer = await telegram.post("pairing/confirm", { fromId });
    setConfirming(false);
    if (answer.ok) {
      paired.current = true;
      reportPaired();
      return;
    }
    setConfirmError(answer.error ?? "service");
  };

  const decline = async () => {
    await telegram.post("pairing/cancel");
    await start();
  };

  // The service reports a conflict while pairing (plan 4.5): the user's "Start" never reaches this PC then.
  const conflict = state?.connection?.state === "conflict" && phaseKind !== "confirming";
  const pausedUntil = state?.pairing?.pausedUntil ?? null;
  const foreign = state?.pairing?.foreign ?? [];
  const foreignAttempts = foreign.reduce((sum, f) => sum + f.failures, 0);

  return (
    <>
      <WizardPanel>
        <div className="space-y-4 text-sm">
          {mode === "import" ? (
            <ImportWaiting
              botUsername={state?.bot?.username ?? null}
              minutes={"expiresAt" in phase ? minutesLeft(phase.expiresAt, now) : null}
              onQr={() => void start()}
            />
          ) : startError ? (
            <div className="space-y-2">
              <p role="alert" className="text-destructive">
                {startError === "no_token"
                  ? gt`Set up the bot first.`
                  : serviceError(startError, gt)}
              </p>
              <Button size="sm" variant="outline" onClick={() => void start()}>
                {gt`Try again`}
              </Button>
            </div>
          ) : !links || starting ? (
            <p role="status" className="flex items-center gap-2 text-muted-foreground">
              <Spinner size="sm" aria-hidden />
              {gt`Preparing the pairing…`}
            </p>
          ) : (
            <div className="flex flex-col gap-4 sm:flex-row">
              <div className="shrink-0 self-center rounded-lg bg-white p-2 sm:self-start">
                <QRCodeSvg
                  value={links.deepLink}
                  size={152}
                  level="M"
                  marginSize={2}
                  title={gt`QR code to pair with Telegram`}
                />
              </div>
              <div className="min-w-0 flex-1 space-y-3">
                <p>{gt`Scan it with the phone camera and tap "Start" in Telegram.`}</p>
                <div className="space-y-1">
                  <CopyLine value={links.deepLink} label={gt`Copy link`} />
                </div>
                <PairingState
                  phase={phase}
                  conflict={conflict}
                  now={now}
                  confirming={confirming}
                  onConfirm={(fromId) => void confirm(fromId)}
                  onDecline={() => void decline()}
                  onRenew={() => void start()}
                />
                {confirmError ? (
                  <p role="alert" className="text-destructive text-xs">
                    {confirmError === "expired" ||
                    confirmError === "stale" ||
                    confirmError === "no_candidate"
                      ? gt`That took too long. Get a new code and try again.`
                      : serviceError(confirmError, gt)}
                  </p>
                ) : null}
                <div className="space-y-1.5 text-muted-foreground text-xs">
                  <p className="flex flex-wrap items-center gap-2">
                    {gt`Telegram Desktop on this PC?`}
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => openLink(links.deepLink, gt)}
                    >
                      {gt`Open in Telegram`}
                      <ExternalLinkIcon aria-hidden />
                    </Button>
                  </p>
                  <p>
                    {gt`"Start" does nothing? Send the bot this code:`}{" "}
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground tracking-wider">
                      {displayCode(links.code)}
                    </code>
                  </p>
                </div>
              </div>
            </div>
          )}
          {conflict ? <PairingConflict telegram={telegram} /> : null}
          {pausedUntil ? (
            <p className="text-warning-foreground text-xs">
              {gt`Too many wrong codes were sent to the bot. Pairing pauses for a minute.`}
            </p>
          ) : foreignAttempts > 0 ? (
            <p className="text-muted-foreground text-xs">
              {gt`${{ count: foreignAttempts }} attempts by others – ignored.`}
            </p>
          ) : null}
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button variant="ghost" onClick={onBack}>
          {gt`Back`}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {gt`Later`}
        </Button>
      </WizardFooter>
    </>
  );
}

/** The checklist from the extension page, in the wizard: a countdown would wait for a "Start" that cannot come. */
function PairingConflict({ telegram }: { telegram: TelegramHandle }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="space-y-1.5 rounded-lg border border-warning/40 px-3 py-2 text-xs">
      <p className="flex items-start gap-1.5 font-medium">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
        {gt`Another program or another PC is using this bot`}
      </p>
      <p className="text-muted-foreground">{gt`Only one program at a time can receive a bot's messages.`}</p>
      <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground">
        <li>{gt`Is another program running with this bot? For example old bot scripts, other agent tools or a development build.`}</li>
        <li>{gt`Does a second PC use this bot? Then this PC needs a bot of its own.`}</li>
        <li>{gt`Does the bot send its messages to a web address (webhook)?`}</li>
      </ul>
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await telegram.post("retry");
          setBusy(false);
        }}
      >
        {busy ? <Spinner size="xs" /> : null}
        {gt`Check again`}
      </Button>
    </div>
  );
}

function PairingState({
  phase,
  conflict,
  now,
  confirming,
  onConfirm,
  onDecline,
  onRenew,
}: {
  phase: PairingPhase;
  conflict: boolean;
  now: number;
  confirming: boolean;
  onConfirm: (fromId: number) => void;
  onDecline: () => void;
  onRenew: () => void;
}) {
  const gt = useGT();
  if (phase.kind === "confirming") {
    const who = phase.candidate.username
      ? phase.candidate.name
        ? `${phase.candidate.name} (@${phase.candidate.username})`
        : `@${phase.candidate.username}`
      : (phase.candidate.name ?? gt`Someone`);
    return (
      <div
        role="status"
        aria-live="polite"
        className="space-y-2 rounded-lg border border-void-gold/50 bg-void-gold-surface px-3 py-2"
      >
        <p className="font-medium">{gt`${{ who }} – is that you?`}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={confirming} onClick={() => onConfirm(phase.candidate.fromId)}>
            {confirming ? <Spinner size="xs" /> : null}
            {gt`Yes, pair`}
          </Button>
          <Button size="sm" variant="ghost" disabled={confirming} onClick={onDecline}>
            {gt`No, that's not me`}
          </Button>
        </div>
      </div>
    );
  }
  if (phase.kind === "expired")
    return (
      <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">{gt`The code has expired.`}</span>
        <Button size="xs" variant="outline" onClick={onRenew}>
          {gt`New code`}
        </Button>
      </div>
    );
  // PairingConflict below says what is wrong; a spinner here would suggest it still works.
  if (conflict) return null;
  const minutes = phase.kind === "waiting" ? minutesLeft(phase.expiresAt, now) : null;
  return (
    // The text changes once a minute, so the countdown is read out at most once a minute.
    <p
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 text-muted-foreground text-xs"
    >
      <Spinner size="xs" aria-hidden className="motion-reduce:hidden" />
      <HourglassIcon aria-hidden className="hidden size-3 motion-reduce:inline" />
      {minutes !== null
        ? gt`Waiting for "Start" … ${{ minutes }} min left`
        : gt`Waiting for "Start" …`}
    </p>
  );
}

function ImportWaiting({
  botUsername,
  minutes,
  onQr,
}: {
  botUsername: string | null;
  minutes: number | null;
  onQr: () => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-3">
      <p>
        {botUsername
          ? gt`Void Code asked in your existing chat with @${{ bot: botUsername }} whether it may take the bot over. Tap "Yes, that's me" there.`
          : gt`Void Code asked in your existing chat whether it may take the bot over. Tap "Yes, that's me" there.`}
      </p>
      <p
        role="status"
        aria-live="polite"
        className="flex items-center gap-2 text-muted-foreground text-xs"
      >
        <Spinner size="xs" aria-hidden className="motion-reduce:hidden" />
        <HourglassIcon aria-hidden className="hidden size-3 motion-reduce:inline" />
        {minutes !== null
          ? gt`Waiting for your answer … ${{ minutes }} min left`
          : gt`Waiting for your answer …`}
      </p>
      <Button size="sm" variant="outline" onClick={onQr}>
        {gt`Pair with a QR code instead`}
      </Button>
    </div>
  );
}

function DoneStep({
  extension,
  handle,
  telegram,
  onClose,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  telegram: TelegramHandle;
  onClose: (customize?: boolean) => void;
}) {
  const gt = useGT();
  const state = telegram.state;
  const [finishing, setFinishing] = useState<"done" | "customize" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = setupChecklist(state);
  const settings = state?.settings;

  const finish = async (customize: boolean) => {
    setError(null);
    if (!extension.enabled) {
      setFinishing(customize ? "customize" : "done");
      const answer = await handle.setEnabled(extension.id, true);
      setFinishing(null);
      if (!answer.ok) {
        setError(
          answer.error === "setup-required"
            ? gt`Something is still missing. Check the steps under Setup.`
            : (answer.error ?? gt`Couldn't turn Telegram Remote on.`),
        );
        return;
      }
      toastManager.add({ type: "success", title: gt`Telegram Remote is on` });
    }
    onClose(customize);
  };

  const modeText =
    settings?.mode === "always"
      ? gt`Reports always`
      : settings?.mode === "followed"
        ? gt`Reports threads you follow`
        : gt`Reports when you're not at the PC`;

  return (
    <>
      <WizardPanel>
        <div className="space-y-4 text-sm">
          <ul className="space-y-2" aria-live="polite">
            {items.map((item) => (
              <ChecklistRow key={item.id} item={item} telegram={telegram} />
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            {settings?.quiet.enabled
              ? gt`${{ mode: modeText }} · quiet hours ${{ from: settings.quiet.from }}–${{ to: settings.quiet.to }}`
              : modeText}
          </p>
          <p className="text-muted-foreground text-xs">
            {gt`Only your Telegram account gets answers; messages from anyone else are ignored. Approvals never happen by a plain "yes".`}
          </p>
          {error ? (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          ) : null}
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button variant="ghost" disabled={finishing !== null} onClick={() => void finish(true)}>
          {finishing === "customize" ? <Spinner size="xs" /> : null}
          {gt`Customize`}
        </Button>
        <Button disabled={finishing !== null} onClick={() => void finish(false)}>
          {finishing === "done" ? <Spinner size="xs" /> : null}
          {gt`Finish`}
        </Button>
      </WizardFooter>
    </>
  );
}

function ChecklistRow({ item, telegram }: { item: ChecklistItem; telegram: TelegramHandle }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const title: Record<ChecklistItem["id"], string> = {
    bot: gt`Bot set up (commands, description, name)`,
    threads: gt`Access to your threads`,
    agents: gt`Agents write to you on their own`,
    welcome: gt`Welcome message sent`,
  };
  const again = async () => {
    setBusy(true);
    await telegram.post(item.id === "bot" ? "setup-bot" : "retry");
    setBusy(false);
  };
  let icon: ReactNode;
  let note: ReactNode = null;
  switch (item.state) {
    case "ok":
      icon = <CheckIcon aria-hidden className="size-4 text-void-gold-foreground" />;
      break;
    case "working":
      icon = (
        <>
          <Spinner size="sm" aria-hidden className="motion-reduce:hidden" />
          <HourglassIcon
            aria-hidden
            className="hidden size-4 text-muted-foreground motion-reduce:inline"
          />
        </>
      );
      note = gt`in progress…`;
      break;
    case "failed":
      icon = <TriangleAlertIcon aria-hidden className="size-4 text-warning" />;
      note = (
        <span className="flex items-center gap-2">
          {gt`skipped`}
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void again()}>
            {busy ? <Spinner size="xs" /> : null}
            {gt`Again`}
          </Button>
        </span>
      );
      break;
    case "later":
      icon = <CircleDashedIcon aria-hidden className="size-4 text-muted-foreground" />;
      note = gt`comes with a later version`;
      break;
    case "skipped":
      icon = <CircleDashedIcon aria-hidden className="size-4 text-muted-foreground" />;
      note = gt`skipped`;
      break;
  }
  return (
    <li className="flex items-center gap-3">
      <span className="grid size-5 shrink-0 place-items-center">{icon}</span>
      <span className={cn("min-w-0 flex-1", item.state === "ok" ? "" : "text-muted-foreground")}>
        {title[item.id]}
      </span>
      {note ? <span className="shrink-0 text-muted-foreground text-xs">{note}</span> : null}
    </li>
  );
}
