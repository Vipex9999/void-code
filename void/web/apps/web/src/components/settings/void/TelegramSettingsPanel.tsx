// Void Code: Telegram Remote's own settings (feature.json "panel": "telegram"), on its page in place of the plain option
// rows (plan 4.6). Everything comes from and goes to the Telegram service (useTelegram); keep awake and quiet hours
// on/off go through the extension host, which hands them to the service, so both show the same value.
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  CircleXIcon,
  ExternalLinkIcon,
  HourglassIcon,
  MicIcon,
  SendIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useNowSecond } from "../../../hooks/useNowSecond";
import { ensureLocalApi } from "../../../localApi";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { VoidSection } from "../../void/ui/VoidSection";
import { AdvancedSettings } from "../AdvancedSettings";
import { SettingsRow, SettingsSection } from "../settingsLayout";
import type { ExtensionView } from "./extensions.logic";
import {
  ago,
  BOTFATHER_URL,
  botChatUrl,
  isNewWizardRequest,
  nearestVoiceSpeed,
  parseVoiceStatus,
  strangerSummary,
  telegramStatus,
  validTime,
  VOICE_SPEEDS,
  voiceOptions,
  voiceOptionValue,
  windowBotLang,
  wizardKind,
  type TelegramDetail,
  type TelegramDoneMode,
  type TelegramMode,
  type TelegramSettings,
  type TelegramState,
  type TelegramStatus,
  type TelegramStatusShape,
  type TelegramVoiceEngine,
  type TelegramVoiceReplies,
  type TelegramVoiceStatus,
  type WizardKind,
} from "./telegram.logic";
import { formatDate, formatTime, openLink, relative, serviceError } from "./telegramUi";
import type { ExtensionsHandle } from "./useExtensions";
import { copyText, type TelegramHandle, useTelegram } from "./useTelegram";

/** What the service's POST /settings takes (validateSettings in service.mjs). */
type SettingsPatch = {
  readonly mode?: TelegramMode;
  readonly detail?: TelegramDetail;
  readonly doneMode?: TelegramDoneMode;
  readonly alwaysAsk?: boolean;
  readonly lang?: "de" | "en" | null;
  readonly view?: "flat" | "topic";
  readonly imageCards?: boolean;
  readonly liveCards?: boolean;
  readonly voiceIn?: boolean;
  readonly voiceEcho?: boolean;
  readonly voiceReplies?: TelegramVoiceReplies;
  readonly voiceEngine?: TelegramVoiceEngine;
  readonly voiceName?: string;
  readonly voiceModel?: string;
  readonly voiceSpeed?: number;
  readonly quiet?: {
    readonly from?: string;
    readonly to?: string;
    readonly approvalsLoud?: boolean;
  };
};

/** The search leads to the page, not to a row in its fold. */
const NO_TARGETS: readonly string[] = [];

// A wizard request ("Set up" or "Import" started elsewhere) opens the wizard once per page visit at most.
let handledWizardAt = 0;

export function TelegramSettingsPanel({
  extension,
  handle,
  onOpenSetup,
  main,
  setup,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  onOpenSetup: (kind?: WizardKind) => void;
  /** The page's first section with the switch; the state follows it there. */
  main: (rows: ReactNode) => ReactNode;
  /** The page's last section, the setup; it leaves out the button that stands above already. */
  setup: (offeredAbove: boolean) => ReactNode;
}) {
  const telegram = useTelegram(true);
  const [openedAt] = useState(() => Date.now());
  const state = telegram.state;
  const uiLang = windowBotLang(useLocale());
  const answered = state !== null;
  const reportedLang = state?.settings.uiLang;
  const post = telegram.post;

  // The server cannot see the window's language, so the panel tells the service ("Like Void Code"). Runs again
  // only when the language or the reported value changes, so a refused POST is not repeated on every poll.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the window's language to a local service
  useEffect(() => {
    if (!answered || reportedLang === uiLang) return;
    void post("settings", { uiLang });
  }, [answered, reportedLang, uiLang, post]);
  const status = telegramStatus(state, {
    switchOn: extension.enabled,
    unreachable: telegram.unreachable,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the service asks for the wizard (host step), outside React
  useEffect(() => {
    const wizard = state?.wizard ?? null;
    if (!wizard || !isNewWizardRequest(wizard, handledWizardAt, openedAt)) return;
    handledWizardAt = wizard.at;
    onOpenSetup(wizardKind(wizard.kind));
  }, [state?.wizard, openedAt, onOpenSetup]);

  const paired = Boolean(state?.configured && state.owner);
  return (
    <>
      {main(
        <StatusRow
          status={status}
          telegram={telegram}
          extension={extension}
          onOpenSetup={onOpenSetup}
        />,
      )}
      {state && paired ? (
        <PairedSettings
          extension={extension}
          handle={handle}
          telegram={telegram}
          settings={state.settings}
          onOpenSetup={onOpenSetup}
        />
      ) : null}
      {setup(
        status.action === "setup" || status.action === "pair" || status.action === "replace_token",
      )}
    </>
  );
}

function StatusShapeIcon({ shape }: { shape: TelegramStatusShape }) {
  switch (shape) {
    case "dot":
      return <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />;
    case "ring":
      return (
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full border-2 border-muted-foreground/60"
        />
      );
    case "spinner":
      return (
        <>
          <Spinner aria-hidden size="xs" tone="muted" className="motion-reduce:hidden" />
          <HourglassIcon
            aria-hidden
            className="hidden size-3 shrink-0 text-muted-foreground motion-reduce:inline"
          />
        </>
      );
    case "triangle":
      return <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />;
    case "cross":
      return <CircleXIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />;
  }
}

function useStatusText(status: TelegramStatus, telegram: TelegramHandle): string {
  const gt = useGT();
  const locale = useLocale();
  const state = telegram.state;
  const bot = state?.bot?.username ? `@${state.bot.username}` : (state?.token ?? "");
  switch (status.kind) {
    case "unreachable":
      return gt`Telegram Remote doesn't answer. Restart Void Code, then try again.`;
    case "unsupported":
      return gt`Telegram Remote runs in the Void Code app on Windows and Linux.`;
    case "off":
      return gt`Off`;
    case "not_set_up":
      return gt`Not set up yet`;
    case "not_paired":
      return gt`Not paired with your Telegram yet`;
    case "connecting":
      return gt`Connecting…`;
    case "connected":
      return state?.owner?.name
        ? gt`Connected · ${{ bot }} · ${{ name: state.owner.name }}`
        : gt`Connected · ${{ bot }}`;
    case "offline":
      return status.since
        ? gt`Telegram can't be reached since ${{ time: formatTime(status.since, locale) }} · still trying`
        : gt`Telegram can't be reached right now · still trying`;
    case "conflict":
      return gt`Another program or another PC is using this bot`;
    case "unauthorized":
      return gt`Token not valid – was it renewed?`;
    case "bot_mismatch":
      return gt`The stored token belongs to another bot. Enter the token again.`;
    case "blocked":
      return gt`The bot was blocked in Telegram`;
    case "standby":
      return gt`Another Void Code on this PC is polling`;
    case "test_copy":
      return gt`Off in this test run`;
    case "secret_error":
      return gt`The stored token can't be read with this user account`;
    case "no_keyring":
      return gt`No keyring can be reached`;
    case "keyring_locked":
      return gt`Your keyring is locked`;
  }
}

function StatusRow({
  status,
  telegram,
  extension,
  onOpenSetup,
}: {
  status: TelegramStatus;
  telegram: TelegramHandle;
  extension: ExtensionView;
  onOpenSetup: (kind?: WizardKind) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const text = useStatusText(status, telegram);
  const state = telegram.state;
  const [busy, setBusy] = useState<string | null>(null);
  const chatUrl = botChatUrl(state?.bot?.username);
  const now = useNowSecond();
  const contact = ago(state?.connection?.lastContactAt ?? null, now);
  const facts = [
    status.kind === "no_keyring"
      ? gt`Telegram Remote keeps your token only there. Install gnome-keyring, or turn on “Secret Service” in the keyring you have. Then sign in to your computer again.`
      : status.kind === "keyring_locked"
        ? gt`Unlock it and Telegram Remote goes on. Your token is still there.`
        : null,
    status.kind === "connected" && contact
      ? gt`Last contact ${{ when: relative(contact, locale) }}`
      : null,
    state && state.openRequests > 0 && extension.enabled
      ? state.openRequests === 1
        ? gt`1 open request`
        : gt`${{ count: state.openRequests }} open requests`
      : null,
    state?.locked ? gt`Locked: Telegram Remote answers nothing until you unlock it here` : null,
  ].filter((fact): fact is string => fact !== null);

  const run = async (id: string, work: () => Promise<void>) => {
    setBusy(id);
    try {
      await work();
    } finally {
      setBusy(null);
    }
  };

  const sendTest = () =>
    run("test", async () => {
      const answer = await telegram.post("test-message");
      toastManager.add(
        answer.ok
          ? { type: "success", title: gt`Test message is on its way` }
          : {
              type: "error",
              title: gt`Couldn't send the test message`,
              description: serviceError(answer.error, gt),
            },
      );
    });

  const retry = () =>
    run("retry", async () => {
      await telegram.post("retry");
    });

  const removeWebhook = () =>
    run("webhook", async () => {
      const confirmed = await ensureLocalApi().dialogs.confirm(
        gt`Remove the webhook of this bot? A program that receives messages through it stops getting them; Void Code receives them itself instead.`,
      );
      if (!confirmed) return;
      const answer = await telegram.post("webhook/delete");
      if (!answer.ok)
        toastManager.add({
          type: "error",
          title: gt`Couldn't remove the webhook`,
          description: serviceError(answer.error, gt),
        });
    });

  return (
    <SettingsRow
      title={
        // Status changes are read out once, politely (plan 4.5 accessibility).
        <span role="status" aria-live="polite" className="flex items-center gap-2">
          <StatusShapeIcon shape={status.shape} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
        </span>
      }
      description={facts.length > 0 ? facts.join(" · ") : undefined}
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {status.action === "setup" ? (
            <Button size="sm" onClick={() => onOpenSetup("setup")}>
              {gt`Set up`}
            </Button>
          ) : null}
          {status.action === "pair" ? (
            <Button size="sm" onClick={() => onOpenSetup("setup")}>
              {gt`Pair`}
            </Button>
          ) : null}
          {status.action === "replace_token" ? (
            <Button size="sm" onClick={() => onOpenSetup("token")}>
              {gt`Replace token`}
            </Button>
          ) : null}
          {status.action === "retry" || status.kind === "conflict" ? (
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={retry}>
              {busy === "retry" ? <Spinner size="xs" /> : null}
              {status.kind === "keyring_locked" ? gt`Unlock` : gt`Check again`}
            </Button>
          ) : null}
          {status.kind === "unreachable" ? (
            <Button size="sm" variant="outline" onClick={() => void telegram.refresh()}>
              {gt`Try again`}
            </Button>
          ) : null}
          {chatUrl && state?.owner ? (
            <LinkButton url={chatUrl} label={gt`Open in Telegram`} />
          ) : null}
          {status.action === "test" ? (
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={sendTest}>
              {busy === "test" ? <Spinner size="xs" /> : <SendIcon aria-hidden />}
              {gt`Send test`}
            </Button>
          ) : null}
        </div>
      }
    >
      {status.action === "checklist" ? (
        <div className="mt-2 mb-2 max-w-2xl space-y-1.5 text-muted-foreground text-xs leading-normal">
          <p className="font-medium text-foreground">{gt`Only one program at a time can receive a bot's messages.`}</p>
          <ul className="list-disc space-y-0.5 ps-4">
            <li>{gt`Is another program running with this bot? For example old bot scripts, other agent tools or a development build.`}</li>
            <li>{gt`Does a second PC use this bot? Then this PC needs a bot of its own.`}</li>
            <li>{gt`Does the bot send its messages to a web address (webhook)?`}</li>
          </ul>
          {state?.connection?.reason === "webhook" ? (
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={removeWebhook}>
              {busy === "webhook" ? <Spinner size="xs" /> : null}
              {gt`Remove webhook`}
            </Button>
          ) : null}
        </div>
      ) : status.action === "blocked_help" ? (
        <p className="mt-1 mb-2 max-w-2xl text-muted-foreground text-xs leading-normal">
          {gt`Open the chat with the bot in Telegram and tap "Restart" (or "Unblock"). Void Code notices it with the next message.`}
        </p>
      ) : null}
    </SettingsRow>
  );
}

function PairedSettings({
  extension,
  handle,
  telegram,
  settings,
  onOpenSetup,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  telegram: TelegramHandle;
  settings: TelegramSettings;
  onOpenSetup: (kind?: WizardKind) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  // A value just chosen shows at once; the service's answer replaces it.
  const [pending, setPending] = useState<SettingsPatch | null>(null);
  const [hostPending, setHostPending] = useState<Record<string, boolean>>({});
  const shown = merge(settings, pending);
  const keepAwake = hostPending.keepAwake ?? settings.keepAwake;
  const quietOn = hostPending.quietHours ?? settings.quiet.enabled;

  const save = async (patch: SettingsPatch) => {
    setPending((current) => ({
      ...current,
      ...patch,
      quiet: { ...current?.quiet, ...patch.quiet },
    }));
    const answer = await telegram.post("settings", patch);
    setPending(null);
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't save the Telegram Remote setting`,
        description: serviceError(answer.error, gt),
      });
  };

  // Keep awake and quiet hours on/off are also the host's options: changed there, the host tells the service.
  const setHostOption = async (option: "keepAwake" | "quietHours", value: boolean) => {
    setHostPending((current) => ({ ...current, [option]: value }));
    const answer = await handle.setOption(extension.id, option, value);
    await telegram.refresh();
    setHostPending((current) => {
      const next = { ...current };
      delete next[option];
      return next;
    });
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't save the Telegram Remote setting`,
        description: answer.error ?? "",
      });
  };

  return (
    <>
      <VoidSection
        title={gt({ context: "Telegram Remote: what reaches the phone, and when" })`Notifications`}
      >
        <ChoiceRow
          title={gt`When to report`}
          description={
            shown.mode === "always"
              ? gt`Every answer, question and finished run of every thread goes to Telegram. At the PC it waits 45 seconds first; a question you answer there in that time is not sent.`
              : telegram.state?.presenceByWindow
                ? gt`This desktop doesn't tell Void Code when you last used keyboard or mouse. So not at the PC means locked, asleep or another window in front for 3 minutes.`
                : gt`Not at the PC means locked, asleep or idle for 3 minutes.`
          }
          value={shown.mode}
          onChange={(mode) => void save({ mode: mode as TelegramMode })}
          options={[
            { value: "away", label: gt`When I'm not at the PC` },
            { value: "always", label: gt`Always` },
            { value: "followed", label: gt`Only threads I follow`, soon: true },
          ]}
        />
        <SettingsRow
          title={gt`Quiet hours`}
          description={gt`During quiet hours messages arrive without a sound, and in the morning one message sums up the night.`}
          control={
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <QuietHours
                key={`${settings.quiet.from}-${settings.quiet.to}`}
                from={shown.quiet.from}
                to={shown.quiet.to}
                disabled={!quietOn}
                onCommit={(quiet) => void save({ quiet })}
              />
              <Switch
                checked={quietOn}
                aria-label={gt`Quiet hours`}
                onCheckedChange={(checked) => void setHostOption("quietHours", Boolean(checked))}
              />
            </div>
          }
        />
        <ToggleRow
          title={gt`Approvals still ring`}
          checked={shown.quiet.approvalsLoud}
          disabled={!quietOn}
          onChange={(approvalsLoud) => void save({ quiet: { approvalsLoud } })}
        />
      </VoidSection>

      <VoidSection title={gt({ context: "Telegram Remote: how threads look there" })`Display`}>
        <ChoiceRow
          title={gt`How threads appear`}
          description={
            shown.view === "topic"
              ? gt`Every thread gets its own tab in the chat with the bot. What you write in a tab goes to that thread; the chat outside the tabs works as before.`
              : undefined
          }
          status={shown.view === "topic" ? <TabsStatus topics={telegram.state?.topics} /> : null}
          value={shown.view}
          onChange={(view) => void save({ view: view === "topic" ? "topic" : "flat" })}
          options={[
            { value: "flat", label: gt`One chat for everything` },
            { value: "topic", label: gt`One tab per thread` },
          ]}
        />
        {shown.view === "topic" ? <TabsCleanupRow telegram={telegram} /> : null}
        <ToggleRow
          title={gt`Pictures for finished runs, /threads and /status`}
          description={gt`Shows duration, changed files, tasks and limits. Names of tasks and files can go to Telegram with it, but not with "Hint only".`}
          checked={shown.imageCards !== false}
          onChange={(imageCards) => void save({ imageCards })}
        />
        <ToggleRow
          title={gt`Live card while a thread runs`}
          description={gt`While you're away, a running thread shows one silent card with its runtime and steps. When it needs you or is done, the card moves down and rings once.`}
          checked={shown.liveCards !== false}
          onChange={(liveCards) => void save({ liveCards })}
        />
        <ChoiceRow
          title={gt`Content`}
          value={shown.detail}
          onChange={(detail) => void save({ detail: detail as TelegramDetail })}
          options={[
            { value: "full", label: gt`Full` },
            { value: "summary", label: gt`Summary` },
            { value: "hint", label: gt`Hint only` },
          ]}
        />
      </VoidSection>

      <VoiceSection
        telegram={telegram}
        shown={shown}
        botLang={shown.lang ?? shown.uiLang ?? "de"}
        save={save}
      />

      <SecuritySection telegram={telegram} onOpenSetup={onOpenSetup} />

      <VoidSection title={gt`Keep the PC awake`}>
        <ToggleRow
          title={gt`Keep the PC awake while threads run and I'm away`}
          description={gt`The PC doesn't go to sleep then, so your answers from Telegram still reach the thread. A closed laptop lid can still put it to sleep.`}
          checked={keepAwake}
          onChange={(checked) => void setHostOption("keepAwake", checked)}
        />
      </VoidSection>

      {/* The fold says "Advanced" itself, so the heading is only read out. */}
      <SettingsSection title={gt`Advanced`} hideTitle>
        <AdvancedSettings targetIds={NO_TARGETS}>
          <ChoiceRow
            title={gt`Finished runs`}
            description={gt`With "All" every finished run is reported; "None" turns them off.`}
            value={shown.doneMode}
            onChange={(doneMode) => void save({ doneMode: doneMode as TelegramDoneMode })}
            options={[
              { value: "involved", label: gt`Where I was involved` },
              { value: "all", label: gt`All` },
              { value: "none", label: gt`None` },
            ]}
          />
          <ToggleRow
            title={gt`Always ask which thread a message is for`}
            description={gt`Off: a reply to a card or the only open question goes straight to its thread.`}
            checked={shown.alwaysAsk}
            onChange={(alwaysAsk) => void save({ alwaysAsk })}
          />
          <ChoiceRow
            title={gt`Language of the bot`}
            value={shown.lang ?? "auto"}
            onChange={(lang) => void save({ lang: lang === "de" || lang === "en" ? lang : null })}
            options={[
              { value: "auto", label: gt`Like Void Code` },
              // oxlint-disable-next-line t3code/no-untranslated-copy -- a language's own name, the same in every language
              { value: "de", label: "Deutsch" },
              // oxlint-disable-next-line t3code/no-untranslated-copy -- a language's own name, the same in every language
              { value: "en", label: "English" },
            ]}
          />
          <AdvancedActions telegram={telegram} locale={locale} />
        </AdvancedSettings>
      </SettingsSection>
    </>
  );
}

/**
 * Voice messages both ways (plan 7.1, 7.2). Voice notes become text with Void Code's own speech recognition (Settings
 * → Voice); answers can come back as a voice message, spoken by Windows or by a voice model Void Code installed;
 * on Linux only the voice models speak.
 * What this PC offers comes from the service (voice/status), once per visit.
 */
function VoiceSection({
  telegram,
  shown,
  botLang,
  save,
}: {
  telegram: TelegramHandle;
  shown: TelegramSettings;
  botLang: "de" | "en";
  save: (patch: SettingsPatch) => Promise<void>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [status, setStatus] = useState<TelegramVoiceStatus | null>(null);
  const [checked, setChecked] = useState(false);
  const post = telegram.post;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the local service once what this PC can do
  useEffect(() => {
    let alive = true;
    void post("voice/status").then((answer) => {
      if (!alive) return;
      setStatus(parseVoiceStatus(answer.body));
      setChecked(true);
    });
    return () => {
      alive = false;
    };
  }, [post]);

  const windowsVoices = telegram.state?.platform === "win32";
  const listenOn = shown.voiceIn !== false;
  const replies = shown.voiceReplies ?? "voice";
  const engine = shown.voiceEngine ?? "system";
  const voiceName = shown.voiceName ?? "";
  const voiceModel = shown.voiceModel ?? "";
  const options = voiceOptions(status, engine, botLang, { voiceName, voiceModel });
  // "auto" stands for "the first voice for the language" (both names empty in the settings).
  const selected = voiceOptionValue(engine, voiceName, voiceModel) || "auto";
  const openVoiceSettings = (hash?: string) =>
    void navigate({ to: "/settings/voice", ...(hash ? { hash } : {}) });

  return (
    <VoidSection title={gt`Voice messages`}>
      <ToggleRow
        title={gt`Turn voice messages into text`}
        description={gt`A voice message reaches the thread as text, made by Void Code's speech recognition on this PC.`}
        status={
          listenOn ? (
            <span className="flex items-center gap-1.5">
              {checked ? (
                <MicIcon className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <Spinner aria-hidden size="xs" tone="muted" className="motion-reduce:hidden" />
              )}
              {!checked
                ? gt`Checking the speech recognition…`
                : status?.listen === "ready"
                  ? gt`Speech recognition is ready.`
                  : status?.listen === "no_model"
                    ? gt`No speech recognition model yet. Until there is one, the thread gets voice messages as a file.`
                    : status?.listen === "unsupported"
                      ? gt`This PC has no speech recognition. The thread gets voice messages as a file.`
                      : gt`Couldn't check the speech recognition right now.`}
            </span>
          ) : null
        }
        action={
          listenOn && checked && status?.listen === "no_model" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => openVoiceSettings("voice-transcription")}
            >
              {gt`Set up`}
            </Button>
          ) : null
        }
        checked={listenOn}
        onChange={(voiceIn) => void save({ voiceIn })}
      />
      <ToggleRow
        title={gt`Show what was understood`}
        description={gt`The text comes back as a quiet reply to your voice message.`}
        checked={shown.voiceEcho === true}
        disabled={!listenOn}
        onChange={(voiceEcho) => void save({ voiceEcho })}
      />
      <ChoiceRow
        title={gt`Answer with a voice message`}
        description={
          replies === "always"
            ? gt`Every finished answer also comes as a voice message after its text, without a sound.`
            : replies === "voice"
              ? gt`When your last message to a thread was a voice message, its finished answer also comes as a voice message after the text, without a sound.`
              : gt`Answers come as text only.`
        }
        value={replies}
        onChange={(value) =>
          void save({ voiceReplies: value === "off" || value === "always" ? value : "voice" })
        }
        options={[
          { value: "off", label: gt`Never` },
          { value: "voice", label: gt`When I spoke` },
          { value: "always", label: gt`Always` },
        ]}
      />
      {replies !== "off" ? (
        <>
          {windowsVoices ? (
            <ChoiceRow
              title={gt`Who speaks`}
              value={engine}
              onChange={(value) =>
                void save({
                  voiceEngine: value === "t3" ? "t3" : "system",
                  voiceName: "",
                  voiceModel: "",
                })
              }
              options={[
                { value: "system", label: gt`A Windows voice` },
                { value: "t3", label: gt`A voice model of Void Code` },
              ]}
            />
          ) : null}
          <ChoiceRow
            // Not just "Voice": T3 Code calls its page of that name by another German word.
            title={gt`Speaking voice`}
            description={
              checked && options.length === 0
                ? engine === "system"
                  ? gt`Windows has no voice for the bot's language here. Add one under Windows Settings → Time & language → Speech → Add voices; until then a voice model of Void Code speaks, if one is installed.`
                  : windowsVoices
                    ? gt`No voice model for the bot's language is installed. Until there is one, a Windows voice speaks.`
                    : gt`No voice model for the bot's language is installed. Until there is one, answers come as text only.`
                : undefined
            }
            action={
              checked && options.length === 0 && engine === "t3" ? (
                <Button size="sm" variant="outline" onClick={() => openVoiceSettings()}>
                  {gt`Set up`}
                </Button>
              ) : null
            }
            value={selected}
            onChange={(value) => {
              const option = options.find((one) => one.value === value);
              void save({
                voiceName: option?.voiceName ?? "",
                voiceModel: option?.voiceModel ?? "",
              });
            }}
            options={[{ value: "auto", label: gt`Automatic` }, ...options]}
          />
          <ChoiceRow
            title={gt`Speed`}
            value={String(nearestVoiceSpeed(shown.voiceSpeed))}
            onChange={(value) =>
              void save({ voiceSpeed: VOICE_SPEEDS.find((one) => String(one) === value) ?? 1 })
            }
            options={[
              { value: String(VOICE_SPEEDS[0]), label: gt`Slower` },
              { value: String(VOICE_SPEEDS[1]), label: gt`Normal` },
              { value: String(VOICE_SPEEDS[2]), label: gt`Faster` },
            ]}
          />
        </>
      ) : null}
    </VoidSection>
  );
}

/** Whether Telegram has its tabs on for this bot; nothing while they work. */
function TabsStatus({ topics }: { topics: TelegramState["topics"] }) {
  const gt = useGT();
  if (topics?.enabled === false)
    return (
      <span className="text-warning-foreground">
        {gt`Telegram has not turned tabs on for this bot yet. Until then everything stays in one chat.`}
      </span>
    );
  if (topics && !topics.active && topics.enabled)
    return gt`Telegram's tabs are failing right now; messages go to the chat until they work again.`;
  return null;
}

function TabsCleanupRow({ telegram }: { telegram: TelegramHandle }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const cleanup = async () => {
    setBusy(true);
    const answer = await telegram.post("topics/cleanup").finally(() => setBusy(false));
    const deleted = Number(answer.body.deleted ?? 0);
    toastManager.add(
      answer.ok
        ? { type: "success", title: gt`Tabs removed: ${{ count: deleted }}` }
        : {
            type: "error",
            title: gt`Couldn't clean up the tabs`,
            description: serviceError(answer.error, gt),
          },
    );
  };
  return (
    <SettingsRow
      title={gt`Remove tabs of finished threads`}
      control={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void cleanup()}>
          {busy ? <Spinner size="xs" /> : null}
          {gt`Remove`}
        </Button>
      }
    />
  );
}

function SecuritySection({
  telegram,
  onOpenSetup,
}: {
  telegram: TelegramHandle;
  onOpenSetup: (kind?: WizardKind) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const state = telegram.state;
  const [busy, setBusy] = useState<string | null>(null);
  if (!state?.owner) return null;
  const owner = state.owner;
  const who = owner.username
    ? owner.name
      ? `${owner.name} (@${owner.username})`
      : `@${owner.username}`
    : (owner.name ?? "");
  const since = owner.pairedAt ? formatDate(owner.pairedAt, locale) : null;
  const strangers = strangerSummary(state.strangers, state.pairing?.foreign);

  const unpair = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Unpair your Telegram? The bot stops answering you until you pair again.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy("unpair");
    const answer = await telegram.post("unpair").finally(() => setBusy(null));
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't unpair`,
        description: serviceError(answer.error, gt),
      });
  };

  const lock = async (locked: boolean) => {
    setBusy("lock");
    const answer = await telegram.post("lock", { locked }).finally(() => setBusy(null));
    if (!answer.ok)
      toastManager.add({
        type: "error",
        title: locked ? gt`Couldn't lock Telegram Remote` : gt`Couldn't unlock Telegram Remote`,
        description: serviceError(answer.error, gt),
      });
  };

  return (
    <VoidSection title={gt`Security`}>
      <SettingsRow
        title={
          since ? gt`Paired since ${{ date: since }} with ${{ who }}` : gt`Paired with ${{ who }}`
        }
        control={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void unpair()}
            >
              {busy === "unpair" ? <Spinner size="xs" /> : null}
              {gt`Unpair`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => onOpenSetup("repair")}
            >
              {gt`Pair again`}
            </Button>
          </div>
        }
      />
      <ToggleRow
        title={gt`PIN for starting and approving from the phone`}
        description={gt`Coming soon.`}
        checked={false}
        disabled
        onChange={() => undefined}
      />
      <SettingsRow
        title={gt`Token ${{ token: state.token ?? "••••" }}`}
        control={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <LinkButton url={BOTFATHER_URL} label={gt`Renew with BotFather`} />
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => onOpenSetup("token")}
            >
              {gt`Replace`}
            </Button>
          </div>
        }
      />
      <SettingsRow
        title={
          strangers.attempts === 0
            ? gt`Attempts by others: none`
            : strangers.names.length > 0
              ? gt`Attempts by others: ${{ count: strangers.attempts }} (${{ names: strangers.names.join(", ") }}) – ignored`
              : gt`Attempts by others: ${{ count: strangers.attempts }} – ignored`
        }
      />
      <SettingsRow
        title={state.locked ? gt`Unlock Telegram Remote` : gt`Lock Telegram Remote`}
        description={
          state.locked
            ? undefined
            : gt`Telegram Remote then answers nothing until you unlock it here.`
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void lock(!state.locked)}
          >
            {busy === "lock" ? <Spinner size="xs" /> : null}
            {state.locked
              ? gt({ context: "button: let Telegram Remote answer again" })`Unlock`
              : gt({ context: "button: Telegram Remote answers nothing more" })`Lock`}
          </Button>
        }
      />
    </VoidSection>
  );
}

function AdvancedActions({ telegram, locale }: { telegram: TelegramHandle; locale: string }) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);

  const setupBot = async () => {
    setBusy("setup");
    const answer = await telegram.post("setup-bot").finally(() => setBusy(null));
    const steps = (answer.body.steps ?? {}) as Readonly<Record<string, string>>;
    const failed = Object.entries(steps)
      .filter(([, value]) => value !== "ok")
      .map(([step]) => step);
    toastManager.add(
      answer.ok && answer.body.ok !== false && failed.length === 0
        ? { type: "success", title: gt`The bot is set up again` }
        : {
            type: "error",
            title: gt`Some steps of the bot setup failed`,
            description: failed.join(", ") || serviceError(answer.error, gt),
          },
    );
  };

  const copyDiagnostics = async () => {
    setBusy("diagnostics");
    const answer = await telegram.get("diagnostics").finally(() => setBusy(null));
    // The service never puts the token into diagnostics (logs go through its redactor).
    const copied =
      answer.ok &&
      (await copyText(
        JSON.stringify({ at: new Date().toISOString(), locale, ...answer.body }, null, 2),
      ));
    toastManager.add(
      copied
        ? { type: "success", title: gt`Diagnostics copied` }
        : { type: "error", title: gt`Couldn't copy the diagnostics` },
    );
  };

  return (
    <>
      <SettingsRow
        title={gt`Set up the bot again`}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void setupBot()}
          >
            {busy === "setup" ? <Spinner size="xs" /> : null}
            {gt`Set up`}
          </Button>
        }
      />
      <SettingsRow
        title={gt`Copy diagnostics`}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void copyDiagnostics()}
          >
            {busy === "diagnostics" ? <Spinner size="xs" /> : null}
            {gt`Copy`}
          </Button>
        }
      />
    </>
  );
}

function QuietHours({
  from,
  to,
  disabled,
  onCommit,
}: {
  from: string;
  to: string;
  disabled: boolean;
  onCommit: (quiet: { from?: string; to?: string }) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState({ from, to });
  const commit = (key: "from" | "to") => {
    const value = validTime(draft[key]);
    if (!value) {
      setDraft((current) => ({ ...current, [key]: key === "from" ? from : to }));
      return;
    }
    if (value !== (key === "from" ? from : to)) onCommit({ [key]: value });
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Input
        nativeInput
        type="time"
        size="sm"
        className="w-auto"
        disabled={disabled}
        aria-label={gt`Quiet hours start`}
        value={draft.from}
        onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
        onBlur={() => commit("from")}
      />
      <span className="flex items-center gap-2">
        <span className="text-muted-foreground text-xs">
          {gt({ context: "quiet hours end" })`to`}
        </span>
        <Input
          nativeInput
          type="time"
          size="sm"
          className="w-auto"
          disabled={disabled}
          aria-label={gt`Quiet hours end`}
          value={draft.to}
          onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
          onBlur={() => commit("to")}
        />
      </span>
    </div>
  );
}

/** Opens something in Telegram. Its words are long, so in a narrow window they are cut rather than the row. */
function LinkButton({ url, label }: { url: string; label: string }) {
  const gt = useGT();
  return (
    <Button
      size="sm"
      variant="outline"
      className="min-w-0 max-w-full"
      onClick={() => openLink(url, gt)}
    >
      <span className="min-w-0 truncate">{label}</span>
      <ExternalLinkIcon aria-hidden />
    </Button>
  );
}

function ToggleRow({
  title,
  description,
  status,
  action,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  description?: string;
  status?: ReactNode;
  /** Something to do about what the status says, before the switch. */
  action?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      status={status}
      control={
        <>
          {action}
          <Switch
            checked={checked}
            disabled={disabled}
            aria-label={title}
            onCheckedChange={(value) => onChange(Boolean(value))}
          />
        </>
      }
    />
  );
}

function ChoiceRow({
  title,
  description,
  status,
  action,
  value,
  options,
  onChange,
}: {
  title: string;
  description?: string | undefined;
  status?: ReactNode;
  action?: ReactNode;
  value: string;
  options: readonly { value: string; label: string; soon?: boolean }[];
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <SettingsRow
      title={title}
      description={description}
      status={status}
      control={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          {action}
          <Select value={value} onValueChange={(next) => next !== null && onChange(String(next))}>
            <SelectTrigger size="sm" className="w-auto" aria-label={title}>
              <SelectValue>
                {options.find((option) => option.value === value)?.label ?? options[0]?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value} disabled={option.soon === true}>
                  {option.label}
                  {option.soon ? (
                    <span className="text-2xs text-muted-foreground"> {gt`(coming soon)`}</span>
                  ) : null}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </span>
      }
    />
  );
}

function merge(settings: TelegramSettings, patch: SettingsPatch | null): TelegramSettings {
  if (!patch) return settings;
  return {
    ...settings,
    ...(patch.mode ? { mode: patch.mode } : {}),
    ...(patch.detail ? { detail: patch.detail } : {}),
    ...(patch.doneMode ? { doneMode: patch.doneMode } : {}),
    ...(patch.alwaysAsk !== undefined ? { alwaysAsk: patch.alwaysAsk } : {}),
    ...(patch.lang !== undefined ? { lang: patch.lang } : {}),
    ...(patch.view ? { view: patch.view } : {}),
    ...(patch.imageCards !== undefined ? { imageCards: patch.imageCards } : {}),
    ...(patch.liveCards !== undefined ? { liveCards: patch.liveCards } : {}),
    ...(patch.voiceIn !== undefined ? { voiceIn: patch.voiceIn } : {}),
    ...(patch.voiceEcho !== undefined ? { voiceEcho: patch.voiceEcho } : {}),
    ...(patch.voiceReplies ? { voiceReplies: patch.voiceReplies } : {}),
    ...(patch.voiceEngine ? { voiceEngine: patch.voiceEngine } : {}),
    ...(patch.voiceName !== undefined ? { voiceName: patch.voiceName } : {}),
    ...(patch.voiceModel !== undefined ? { voiceModel: patch.voiceModel } : {}),
    ...(patch.voiceSpeed !== undefined ? { voiceSpeed: patch.voiceSpeed } : {}),
    quiet: { ...settings.quiet, ...patch.quiet },
  };
}
