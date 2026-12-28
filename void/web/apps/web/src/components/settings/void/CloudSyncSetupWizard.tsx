// Void Code: setting up Cloud Sync in three steps, opened from its settings page in place of the plain setup dialog:
// 1 which cloud, 2 the password (a new one on the first PC, the same one on every other, and what to do when it is lost), 3 the threads: saving them on
// the first PC, choosing what to fetch on the others. The passwords go to the service once and never come back.
import { useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  CloudIcon,
  ExternalLinkIcon,
  FolderIcon,
  FolderOpenIcon,
  type LucideIcon,
  ServerIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { ensureLocalApi } from "../../../localApi";
import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { Radio, RadioGroup } from "../../ui/radio-group";
import { Spinner } from "../../ui/spinner";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../ui/wizard";
import { VoidStepDots } from "../../void/ui/VoidStepDots";
import { SettingsGroup } from "../SettingsGroup";
import { CloudSyncAnewStep } from "./CloudSyncAnewStep";
import { ErrorLine, Field, NewPasswordFields, Waiting } from "./CloudSyncParts";
import { CloudSyncRestore, Problem } from "./CloudSyncRestoreDialog";
import { CloudTwins } from "./CloudSyncTwins";
import {
  bytesText,
  isNewPassword,
  isPasswordError,
  mayStartAnew,
  saveSummary,
  type CloudAccess,
  type CloudError,
  type CloudLook,
  type CloudSaveThread,
} from "./cloudSync.logic";
import { cloudErrorText, pickFolder, runningText } from "./cloudSyncUi";
import { hostText, type ExtensionView } from "./extensions.logic";
import { openLink } from "./telegramUi";
import type { ExtensionsHandle } from "./useExtensions";
import { useCloudPreview, useCloudSync, type CloudSyncHandle } from "./useCloudSync";

/**
 * What the second step is about. create: the first password of an empty cloud. enter: the one another PC has set.
 * reset: another one instead of it, on a PC that still has the key. ask: what a new start would throw away. anew: the
 * password of the new start.
 */
type WayStep = "create" | "enter" | "reset" | "ask" | "anew";

/** The way into the cloud, once the first step has tried it, and what it found there. */
interface Way extends Omit<CloudLook, "vault"> {
  readonly access: CloudAccess;
  readonly step: WayStep;
  /** The key in the cloud is missing or damaged. */
  readonly broken: CloudError | null;
  /** Start anew without having seen what is there. */
  readonly unseen: boolean;
}

const NOTHING_FOUND = { known: false, changed: false, twins: [] } as const;

export function CloudSyncSetupWizard({
  extension,
  handle,
  onClose,
}: {
  readonly extension: ExtensionView;
  readonly handle: ExtensionsHandle;
  readonly kind: string;
  readonly onClose: (customize?: boolean) => void;
}) {
  const gt = useGT();
  const cloud = useCloudSync(extension.enabled, extension.enabled);
  const [way, setWay] = useState<Way | null>(null);
  const [created, setCreated] = useState<boolean | null>(null);
  const step = created !== null ? 2 : way ? 1 : 0;

  const close = async () => {
    onClose();
    // Nothing goes on behind a closed window: a sign-in that waits, or a cloud that does not answer. Asked anew, as
    // what this window last heard may be a second old, and the order to stop would also forget a run that waits.
    const now = await cloud.refresh();
    if (now?.login) void cloud.post("login/cancel");
    if (["look", "connect", "password"].includes(now?.running?.kind ?? ""))
      void cloud.post("cancel");
  };

  const go = (step: WayStep, more: Partial<Way> = {}) => setWay(way && { ...way, ...more, step });
  // The page has just said that somebody started anew, and the old password would not fit any more.
  const others = cloud.state?.connected && cloud.state.report?.error?.code === "other_vault";
  const title =
    step === 0
      ? gt`Connect your cloud`
      : step === 2
        ? created
          ? gt`Save your threads`
          : gt`Fetch threads`
        : way?.step === "enter"
          ? gt`Enter the password`
          : way?.step === "reset"
            ? gt`Set a new password`
            : way?.step === "ask"
              ? gt`Start anew in this cloud`
              : gt`Set a password`;
  const description =
    step === 0
      ? gt`Your threads travel through it from one PC to the other, encrypted. Nothing goes through a server of Void Code.`
      : step === 2
        ? created
          ? undefined
          : gt`Your threads on this PC stay. Newer states are added to them, and nothing gets lost.`
        : way?.step === "enter"
          ? others
            ? gt`Somebody started anew in this cloud on another PC. Enter the password that was set there.`
            : gt`Cloud Sync is set up in this cloud already. Enter the password you chose for it.`
          : way?.step === "reset"
            ? gt`It takes the place of the forgotten one. Your other PCs stay connected and don't have to enter anything.`
            : way?.step === "ask"
              ? gt`Everything in the cloud is deleted then. Your threads on this PC and on the others stay.`
              : gt`Your threads are encrypted with it before they leave this PC. You need it once on every other PC.`;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : void close())}>
      <WizardPopup size={(step === 2 && !created) || way?.step === "ask" ? "wide" : "default"}>
        {/* The smoke test finds every setup window by this marker. */}
        <span hidden data-void-setup="cloud-sync" />
        <WizardHeader title={title} description={description}>
          <VoidStepDots steps={[gt`Cloud`, gt`Password`, gt`Threads`]} current={step} />
        </WizardHeader>
        {!extension.enabled ? (
          <OffStep extension={extension} handle={handle} onLater={() => void close()} />
        ) : cloud.state?.state !== "ready" ? (
          <>
            <WizardPanel>
              {cloud.unreachable || cloud.state?.error ? (
                <Problem
                  error={cloud.state?.error ?? { code: "unreachable", text: "" }}
                  onAgain={() => void (cloud.state?.error ? cloud.post("retry") : cloud.refresh())}
                />
              ) : (
                <Waiting>{gt`Cloud Sync is starting…`}</Waiting>
              )}
            </WizardPanel>
            <WizardFooter>
              <Button variant="outline" onClick={() => void close()}>{gt`Later`}</Button>
            </WizardFooter>
          </>
        ) : created === null && way === null ? (
          <CloudStep cloud={cloud} onLater={() => void close()} onNext={setWay} />
        ) : created === null && way?.step === "ask" ? (
          <CloudSyncAnewStep
            cloud={cloud}
            known={way.known}
            broken={way.broken}
            onBack={() => (way.broken ? setWay(null) : go("enter"))}
            onAgreed={(unseen) => go("anew", { unseen })}
          />
        ) : created === null && way !== null ? (
          <PasswordStep
            // Another question, other fields.
            key={way.step}
            cloud={cloud}
            way={way}
            onBack={() =>
              way.step === "reset" ? go("enter") : way.step === "anew" ? go("ask") : setWay(null)
            }
            onStep={(next, broken) => go(next, { broken: broken ?? null })}
            onConnected={setCreated}
          />
        ) : created ? (
          <SaveStep cloud={cloud} onClose={() => onClose()} />
        ) : (
          <CloudSyncRestore
            cloud={cloud}
            later={gt`Later`}
            onLater={() => onClose()}
            onStarted={() => onClose()}
          />
        )}
      </WizardPopup>
    </Dialog>
  );
}

function OffStep({
  extension,
  handle,
  onLater,
}: {
  readonly extension: ExtensionView;
  readonly handle: ExtensionsHandle;
  readonly onLater: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Where it cannot run at all, the check says why.
  const missing = extension.checks.find(({ required, state }) => required && state === "error");
  const turnOn = async () => {
    setBusy(true);
    const answer = await handle.setEnabled(extension.id, true).finally(() => setBusy(false));
    if (!answer.ok) setProblem(gt`Couldn't turn Cloud Sync on. Try again.`);
  };
  return (
    <>
      <WizardPanel>
        <div className="space-y-3 text-sm">
          {problem ? <ErrorLine>{problem}</ErrorLine> : null}
          <p>
            {missing
              ? hostText(missing.detail, locale)
              : gt`Cloud Sync is off. Turn it on, then choose your cloud.`}
          </p>
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button variant="ghost" onClick={onLater}>{gt`Later`}</Button>
        {missing ? null : (
          <Button variant="void-gold" disabled={busy} onClick={() => void turnOn()}>
            {busy ? <Spinner size="xs" /> : null}
            {gt`Turn on`}
          </Button>
        )}
      </WizardFooter>
    </>
  );
}

const NEXTCLOUD = "nextcloud";
const SERVER = "server";
const PICKED = "picked";
const FOUND = "found:";

function CloudStep({
  cloud,
  onLater,
  onNext,
}: {
  readonly cloud: CloudSyncHandle;
  readonly onLater: () => void;
  readonly onNext: (way: Way) => void;
}) {
  const gt = useGT();
  const [found, setFound] = useState<readonly { name: string; folder: string }[] | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [localHttp, setLocalHttp] = useState(false);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CloudError | null>(null);
  /** The cloud whose key cannot be read: a new start is possible there. */
  const [closed, setClosed] = useState<CloudAccess | null>(null);
  const { get } = cloud;
  const login = cloud.state?.login ?? null;
  const signingIn = loginUrl !== null;
  const closing = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an answer that comes after the end must not open the browser
  useEffect(() => {
    closing.current = false;
    return () => {
      closing.current = true;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the local service once, outside React
  useEffect(() => {
    let over = false;
    void get<{ readonly folders: readonly { name: string; folder: string }[] }>("clouds").then(
      (answer) => {
        if (!over) setFound(answer.ok ? answer.body.folders : []);
      },
    );
    return () => {
      over = true;
    };
  }, [get]);

  const fail = (error: CloudError) => {
    // Another window, or this one before, has cancelled it.
    setProblem(error.code === "cancelled" ? null : error);
    setBusy(false);
  };

  /** Asks before a password goes readable through the own network. */
  const askLocalHttp = async () => {
    const agreed = await ensureLocalApi().dialogs.confirm(
      gt`Connect without encryption? This address does not begin with https. Whoever listens in on your network can read the password of your cloud. Your threads stay encrypted either way.`,
    );
    if (agreed) setLocalHttp(true);
    return agreed;
  };

  const look = async (access: CloudAccess, allowed = localHttp): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const way = access.kind === "webdav" && allowed ? { ...access, localHttp: true } : access;
    const answer = await cloud.post<CloudLook>("look", { access: way });
    if (answer.ok) {
      setBusy(false);
      const { vault, known, changed, twins } = answer.body;
      const found = { known, changed, twins, broken: null, unseen: false };
      onNext({ access: way, step: vault ? "enter" : "create", ...found });
    } else if (answer.error.code === "insecure_local" && !allowed) {
      if (await askLocalHttp()) return look(access, true);
      setBusy(false);
    } else if (mayStartAnew(answer.error.code)) {
      fail(answer.error);
      setClosed(way);
    } else fail(answer.error);
  };

  const signIn = async (allowed = localHttp): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const answer = await cloud.post<{ readonly url: string }>("login", {
      address,
      localHttp: allowed,
      deviceName: cloud.state?.device.name,
    });
    if (closing.current) return;
    if (answer.ok) {
      setLoginUrl(answer.body.url);
      openLink(answer.body.url, gt);
    } else if (answer.error.code === "insecure_local" && !allowed) {
      if (await askLocalHttp()) return signIn(true);
      setBusy(false);
    } else fail(answer.error);
  };
  const stopSignIn = () => {
    setLoginUrl(null);
    setBusy(false);
    void cloud.post("login/cancel");
  };

  const loginState = signingIn ? (login?.state ?? null) : null;
  const granted = useStableCallback(() => {
    setLoginUrl(null);
    void look({ kind: "nextcloud" });
  });
  const refused = useStableCallback(() => {
    setLoginUrl(null);
    fail(login?.error ?? { code: "other", text: "" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sign-in happens in the browser, outside React
  useEffect(() => {
    if (loginState === "granted") granted();
    if (loginState === "failed") refused();
  }, [loginState, granted, refused]);

  const choose = (next: string) => {
    setProblem(null);
    setClosed(null);
    setLocalHttp(false);
    // The address of one is none for the other.
    if (next !== choice) setAddress("");
    setChoice(next);
  };
  /** The window for it opens with a button only: whoever goes through the choices with the arrow keys passes by here. */
  const chooseFolder = async () => {
    choose(PICKED);
    const folder = await pickFolder(gt, picked ?? undefined);
    if (folder) setPicked(folder);
  };

  const access: CloudAccess | null =
    choice === PICKED && picked
      ? { kind: "folder", folder: picked }
      : choice?.startsWith(FOUND)
        ? { kind: "folder", folder: choice.slice(FOUND.length) }
        : choice === SERVER && address.trim() && name.trim() && password
          ? { kind: "webdav", address: address.trim(), name: name.trim(), password }
          : null;
  const possible =
    choice === PICKED || (choice === NEXTCLOUD ? address.trim() !== "" : access !== null);

  const next = () => {
    if (!possible || busy) return;
    if (choice === PICKED && !picked) void chooseFolder();
    else if (choice === NEXTCLOUD) void signIn();
    else if (access) void look(access);
  };

  if (signingIn)
    return (
      <>
        <WizardPanel>
          <div className="space-y-3">
            <Waiting>{gt`Sign in to your Nextcloud in the browser and allow the access.`}</Waiting>
            <p className="text-muted-foreground text-xs">
              {gt`It goes on here by itself afterwards. Void Code never sees your Nextcloud password, only an access of its own that you can take back there at any time.`}
            </p>
          </div>
        </WizardPanel>
        <WizardFooter
          leading={
            <Button variant="outline" onClick={() => openLink(loginUrl, gt)}>
              {gt`Open the page again`}
              <ExternalLinkIcon />
            </Button>
          }
        >
          <Button variant="ghost" onClick={stopSignIn}>
            {gt({ context: "button, closes the dialog" })`Cancel`}
          </Button>
        </WizardFooter>
      </>
    );

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      <WizardPanel>
        <div className="space-y-4">
          {problem ? (
            <ErrorLine
              action={
                closed ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      onNext({
                        ...NOTHING_FOUND,
                        access: closed,
                        step: "ask",
                        broken: problem,
                        unseen: false,
                      })
                    }
                  >
                    {gt`Start anew…`}
                  </Button>
                ) : null
              }
            >
              {cloudErrorText(problem, gt)}
            </ErrorLine>
          ) : null}
          {cloud.state?.connected ? (
            <p className="text-muted-foreground text-xs">
              {gt`This PC is connected already. If you choose another cloud, it takes the place of the one before.`}
            </p>
          ) : null}
          {found === null ? (
            <Waiting>{gt`Looking for your cloud folders…`}</Waiting>
          ) : (
            <RadioGroup
              value={choice}
              disabled={busy}
              aria-label={gt`Connect your cloud`}
              onValueChange={(value) => choose(String(value))}
              className="gap-0"
              render={<SettingsGroup />}
            >
              {found.map(({ name: cloudName, folder }) => (
                <Choice
                  key={folder}
                  value={`${FOUND}${folder}`}
                  icon={CloudIcon}
                  title={cloudName}
                  description={folder}
                />
              ))}
              <Choice
                value={PICKED}
                icon={picked ? FolderOpenIcon : FolderIcon}
                title={found.length > 0 ? gt`Another folder` : gt`A folder`}
                description={
                  picked ??
                  gt`One that a program keeps in sync with your cloud, or a drive in your network`
                }
                action={
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void chooseFolder()}
                  >
                    {gt`Choose…`}
                  </Button>
                }
              />
              <Choice
                value={NEXTCLOUD}
                icon={CloudIcon}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- the name of the program
                title="Nextcloud"
                description={gt`You sign in with the browser, without a program on this PC`}
              >
                {choice === NEXTCLOUD ? (
                  <Field
                    label={gt`Address of your Nextcloud`}
                    value={address}
                    placeholder="cloud.example.com"
                    disabled={busy}
                    onChange={setAddress}
                  />
                ) : null}
              </Choice>
              <Choice
                value={SERVER}
                icon={ServerIcon}
                title={gt`Another server`}
                description={gt`Many clouds and network drives can do it. They call it a WebDAV address.`}
              >
                {choice === SERVER ? (
                  <>
                    <Field
                      label={gt`Address`}
                      value={address}
                      placeholder="https://dav.example.com/"
                      disabled={busy}
                      onChange={setAddress}
                    />
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Field
                        label={gt`User name`}
                        value={name}
                        disabled={busy}
                        onChange={setName}
                      />
                      <Field
                        label={gt`Password of the server`}
                        type="password"
                        value={password}
                        disabled={busy}
                        onChange={setPassword}
                      />
                    </div>
                  </>
                ) : null}
              </Choice>
            </RadioGroup>
          )}
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button variant="ghost" onClick={onLater}>{gt`Later`}</Button>
        <Button type="submit" variant="void-gold" disabled={!possible || busy}>
          {busy ? <Spinner size="xs" /> : null}
          {choice === NEXTCLOUD ? gt`Sign in with the browser` : gt`Next`}
        </Button>
      </WizardFooter>
    </form>
  );
}

function Choice({
  value,
  icon: Icon,
  title,
  description,
  action,
  children,
}: {
  readonly value: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="px-3 py-2.5 sm:px-4">
      <div className="flex items-center gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
          <Radio value={value} aria-label={title} aria-describedby={id} />
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-sm">{title}</span>
            <span id={id} className="block text-muted-foreground text-xs [overflow-wrap:anywhere]">
              {description}
            </span>
          </span>
        </label>
        {action}
      </div>
      {children ? <div className="space-y-2 pt-3 pb-1 sm:ps-14">{children}</div> : null}
    </div>
  );
}

function PasswordStep({
  cloud,
  way,
  onBack,
  onStep,
  onConnected,
}: {
  readonly cloud: CloudSyncHandle;
  readonly way: Way;
  readonly onBack: () => void;
  readonly onStep: (step: WayStep, broken?: CloudError) => void;
  readonly onConnected: (created: boolean) => void;
}) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [deviceName, setDeviceName] = useState(cloud.state?.device.name ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CloudError | null>(null);
  const isNew = way.step !== "enter";
  const possible =
    deviceName.trim() !== "" && (isNew ? isNewPassword(password, repeated) : password !== "");

  const connect = async () => {
    if (!possible || busy) return;
    setBusy(true);
    setProblem(null);
    const answer = await cloud.post<{ readonly created: boolean }>("connect", {
      access: way.access,
      password,
      deviceName: deviceName.trim(),
      ...(way.step === "reset" ? { reset: true } : {}),
      ...(way.step === "anew" ? { replaceVault: true, unseen: way.unseen } : {}),
    });
    setBusy(false);
    if (answer.ok) onConnected(answer.body.created);
    else if (answer.error.code !== "cancelled") setProblem(answer.error);
  };

  const inField = problem !== null && isPasswordError(problem.code);
  const form = useRef<HTMLFormElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the keyboard's place: the button just pressed was out of use meanwhile, and the next thing is to type the password again
  useEffect(() => {
    if (inField) form.current?.querySelector<HTMLInputElement>('input[type="password"]')?.focus();
  }, [inField]);
  const type = (value: string) => {
    setPassword(value);
    setProblem(null);
  };
  const forgotten = way.step === "enter" && inField && problem.code === "wrong_password";
  return (
    <form
      ref={form}
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <WizardPanel>
        <div className="space-y-4">
          {problem && !inField ? (
            <ErrorLine
              action={
                problem.code === "more_came" ? (
                  <Button size="xs" variant="outline" onClick={() => onStep("ask")}>
                    {gt`Look again`}
                  </Button>
                ) : mayStartAnew(problem.code) ? (
                  <Button size="xs" variant="outline" onClick={() => onStep("ask", problem)}>
                    {gt`Start anew…`}
                  </Button>
                ) : null
              }
            >
              {cloudErrorText(problem, gt)}
            </ErrorLine>
          ) : null}
          {way.step === "anew" ? null : <CloudTwins twins={way.twins} />}
          {isNew ? (
            <NewPasswordFields
              password={password}
              repeated={repeated}
              problem={inField ? cloudErrorText(problem, gt) : null}
              readOnly={busy}
              onPassword={type}
              onRepeated={setRepeated}
            />
          ) : (
            <Field
              label={gt`Your Cloud Sync password`}
              type="password"
              value={password}
              readOnly={busy}
              autoFocus
              invalid={inField}
              hint={inField ? cloudErrorText(problem, gt) : undefined}
              onChange={type}
            />
          )}
          {forgotten && way.changed ? (
            <p className="text-pretty text-muted-foreground text-xs">
              {gt`The password of this cloud was changed before, the latest one counts. If you changed it only now, wait until your cloud is up to date on this PC.`}
            </p>
          ) : null}
          {forgotten || (way.step === "enter" && way.known) ? (
            <div className="space-y-2 text-muted-foreground text-xs">
              <p className="text-pretty">
                {way.known
                  ? gt`Forgotten? This PC still has the key, so you can set a new password here. Nothing gets lost.`
                  : gt`Forgotten? A PC that is still connected can set a new password, on its page under “Your cloud”. Only when there is none any more, start anew.`}
              </p>
              <div className="flex flex-wrap gap-2">
                {way.known ? (
                  <Button size="xs" variant="outline" onClick={() => onStep("reset")}>
                    {gt`Set a new password…`}
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant={way.known ? "ghost-muted" : "outline"}
                  onClick={() => onStep("ask")}
                >
                  {gt`Start anew…`}
                </Button>
              </div>
            </div>
          ) : null}
          <Field
            label={gt`Name of this PC`}
            value={deviceName}
            readOnly={busy}
            maxLength={60}
            hint={gt`Your other PCs show it, so that you know where a thread comes from.`}
            onChange={setDeviceName}
          />
          {way.step === "create" ? (
            <p className="text-pretty text-muted-foreground text-xs">
              {gt`Do you use Cloud Sync on another PC already? Then go back and choose the same cloud as there. If it is the same one, wait until everything has arrived here.`}
            </p>
          ) : null}
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          {gt`Back`}
        </Button>
        <Button type="submit" variant="void-gold" disabled={!possible || busy}>
          {busy ? <Spinner size="xs" /> : null}
          {gt`Connect`}
        </Button>
      </WizardFooter>
    </form>
  );
}

function SaveStep({
  cloud,
  onClose,
}: {
  readonly cloud: CloudSyncHandle;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { preview, error, again } = useCloudPreview<CloudSaveThread>("save", cloud);
  const [problem, setProblem] = useState<CloudError | null>(null);
  const [busy, setBusy] = useState(false);
  const run = cloud.state?.running;
  const summary = preview ? saveSummary(preview.threads) : null;
  const save = async () => {
    setBusy(true);
    const answer = await cloud.post("run", { kind: "save" });
    setBusy(false);
    if (answer.ok) onClose();
    else setProblem(answer.error);
  };
  return (
    <>
      <WizardPanel>
        <div className="space-y-4 text-sm">
          <p className="flex items-center gap-2">
            <CheckIcon aria-hidden className="size-4 shrink-0 text-void-gold-foreground" />
            {gt`This PC is connected with your cloud.`}
          </p>
          {problem ? <ErrorLine>{cloudErrorText(problem, gt)}</ErrorLine> : null}
          {error ? (
            <Problem error={error} onAgain={again} />
          ) : summary === null ? (
            <Waiting>
              {run && run.total > 0
                ? gt`Looking through your threads: ${{ done: run.done }} of ${{ total: run.total }}`
                : run
                  ? runningText(run, gt)
                  : gt`Looking through your threads…`}
            </Waiting>
          ) : summary.count === 0 && summary.waiting > 0 ? (
            <p>{gt`No thread can go along right now, for example because an agent is still working. Press “Sync now” on the page later.`}</p>
          ) : summary.count === 0 ? (
            <p>{gt`There is nothing to save yet. As soon as you have threads, “Sync now” on the page takes them along.`}</p>
          ) : (
            <>
              <p>
                {summary.count === 1
                  ? gt`1 thread goes to the cloud now, at most ${{ size: bytesText(summary.bytes, locale) }}.`
                  : gt`${{ count: summary.count }} threads go to the cloud now, at most ${{ size: bytesText(summary.bytes, locale) }}.`}{" "}
                {gt`The first time takes longest, you can go on working meanwhile.`}
              </p>
              {summary.waiting > 0 ? (
                <p>
                  {summary.waiting === 1
                    ? gt`1 more has to wait, for example because an agent is still working.`
                    : gt`${{ count: summary.waiting }} more have to wait, for example because an agent is still working.`}
                </p>
              ) : null}
              <p className="text-muted-foreground text-xs">
                {gt`Only the threads go along, not your project folders. If some projects are to stay out, choose “Later” and turn them off on the page.`}
              </p>
            </>
          )}
        </div>
      </WizardPanel>
      <WizardFooter>
        {summary?.count === 0 ? (
          <Button variant="void-gold" onClick={onClose}>{gt`Done`}</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>{gt`Later`}</Button>
            <Button
              variant="void-gold"
              disabled={summary === null || busy}
              onClick={() => void save()}
            >
              {busy ? <Spinner size="xs" /> : null}
              {gt`Save threads`}
            </Button>
          </>
        )}
      </WizardFooter>
    </>
  );
}
