// Void Code: what the Telegram settings panel and its setup wizard show, from what the Telegram service reports
// (void/features/telegram/service.mjs, GET /v1/telegram/state). Pure functions; the components only render them.
// The service is the source of truth: nothing here decides about the bot, it only reads the answer.

/** A state in the service's answer (stateView in service.mjs). */
export type TelegramConnectionState =
  | "unsupported"
  | "standby"
  | "off"
  | "test_copy"
  | "secret_error"
  /** Linux: nothing there to keep the token in, or it is closed. */
  | "no_keyring"
  | "keyring_locked"
  | "not_set_up"
  | "pairing"
  | "not_paired"
  | "blocked"
  | "connected"
  | "offline"
  | "conflict"
  | "unauthorized"
  | "bot_mismatch"
  | "connecting";

export interface TelegramConnection {
  readonly state: TelegramConnectionState;
  readonly lastContactAt?: number | null;
  readonly since?: number | null;
  /** For a conflict: "webhook" when a webhook blocks polling, else why the poller stopped. */
  readonly reason?: string | null;
}

export type TelegramMode = "away" | "always" | "followed";
export type TelegramDetail = "full" | "summary" | "hint";
export type TelegramDoneMode = "involved" | "all" | "none";
/** Spoken answers: never, when the user's last message was a voice note, or to everything. */
export type TelegramVoiceReplies = "off" | "voice" | "always";
/** Who speaks: a Windows voice, or a voice model Void Code installed (Settings → General → Voice → Read aloud). */
export type TelegramVoiceEngine = "system" | "t3";

export interface TelegramQuiet {
  readonly enabled: boolean;
  /** "HH:MM", local time of the PC (or the chosen time zone). */
  readonly from: string;
  readonly to: string;
  readonly approvalsLoud: boolean;
}

export interface TelegramSettings {
  readonly mode: TelegramMode;
  readonly detail: TelegramDetail;
  readonly doneMode: TelegramDoneMode;
  readonly quiet: TelegramQuiet;
  /** The bot's language as chosen in the panel; null follows Void Code's window. */
  readonly lang: "de" | "en" | null;
  /** The window's language as the panel last reported it (null: not reported yet; the bot then speaks German). */
  readonly uiLang?: "de" | "en" | null;
  readonly timeZone?: string;
  /** "flat": one chat for everything (the default); "topic": one Telegram tab (forum topic) per thread. */
  readonly view: "flat" | "topic";
  /** Finished runs, /threads and /status as small pictures (default on). */
  readonly imageCards?: boolean;
  /** While away, a running thread shows one silent card that updates itself (default on). */
  readonly liveCards?: boolean;
  /** Voice notes from the phone become text with Void Code's speech recognition (default on). */
  readonly voiceIn?: boolean;
  /** What was understood comes back as a quiet reply to the voice message (default off). */
  readonly voiceEcho?: boolean;
  readonly voiceReplies?: TelegramVoiceReplies;
  readonly voiceEngine?: TelegramVoiceEngine;
  /** A Windows voice, or the voice of the T3 model; "" picks the first one for the bot's language. */
  readonly voiceName?: string;
  /** The T3 voice model; "" picks the first installed one for the bot's language. */
  readonly voiceModel?: string;
  /** 0.75 … 1.5 */
  readonly voiceSpeed?: number;
  readonly mutedUntil: number | null;
  readonly keepAwake: boolean;
  readonly alwaysAsk: boolean;
}

export interface TelegramCandidate {
  readonly fromId: number;
  readonly name: string | null;
  readonly username: string | null;
  readonly via: string | null;
}

export interface TelegramPairingSession {
  readonly kind: "link" | "import";
  readonly state: "waiting" | "confirming" | "expired";
  readonly expiresAt: number;
  readonly candidate: TelegramCandidate | null;
  /** Only while this start of Void Code still knows the plain link (it keeps only a hash on disk). */
  readonly deepLink?: string;
  readonly code?: string;
  readonly botUsername?: string;
}

export interface TelegramForeignAttempt {
  readonly fromId: number;
  readonly failures: number;
  readonly lastAt: number;
  readonly lockedUntil: number | null;
}

export interface TelegramPairingView {
  readonly session: TelegramPairingSession | null;
  readonly foreign: readonly TelegramForeignAttempt[];
  readonly pausedUntil: number | null;
}

export interface TelegramOwner {
  readonly name: string | null;
  readonly username: string | null;
  readonly pairedAt: number | null;
  readonly via: string | null;
}

export interface TelegramStranger {
  readonly from_id: number;
  readonly username: string | null;
  readonly count: number;
  readonly last_at: number;
}

export interface TelegramBotSetup {
  readonly at: number;
  /** step -> "ok" | "failed" | "failed:<kind>" */
  readonly steps: Readonly<Record<string, string>>;
  readonly ok: boolean;
}

export interface TelegramState {
  readonly ok: boolean;
  readonly platform: string;
  readonly role: "starting" | "active" | "standby" | "off";
  readonly polling: boolean;
  readonly enabled: boolean;
  readonly configured: boolean;
  /** "123456:••••" at most; the token itself never reaches the window. */
  readonly token: string | null;
  readonly secretsError: string | null;
  readonly bot: {
    readonly id: number;
    readonly username: string | null;
    readonly name: string | null;
  } | null;
  readonly connection: TelegramConnection;
  readonly owner: TelegramOwner | null;
  readonly pairing: TelegramPairingView | null;
  readonly t3: { readonly state: string };
  readonly openRequests: number;
  readonly locked: boolean;
  /** Linux: the desktop gives no idle time, so the window in front counts instead. */
  readonly presenceByWindow?: boolean;
  readonly settings: TelegramSettings;
  /** The tab view: whether Telegram has tabs on for the bot (null: not known yet) and whether they work now. */
  readonly topics?: { readonly enabled: boolean | null; readonly active: boolean };
  readonly pcName: string;
  readonly botName: string;
  readonly botSetup: TelegramBotSetup | null;
  readonly wizard: { readonly kind: string; readonly at: number } | null;
  readonly strangers: readonly TelegramStranger[];
}

/** Each status shows a dot, a text and a shape, never colour alone. */
export type TelegramStatusKind =
  | "unreachable"
  | "unsupported"
  | "off"
  | "not_set_up"
  | "not_paired"
  | "connecting"
  | "connected"
  | "offline"
  | "conflict"
  | "unauthorized"
  | "bot_mismatch"
  | "blocked"
  | "standby"
  | "test_copy"
  | "secret_error"
  | "no_keyring"
  | "keyring_locked";

/** ring: grey circle · spinner: turning (an hourglass with reduced motion) · dot: green · triangle · cross */
export type TelegramStatusShape = "ring" | "spinner" | "dot" | "triangle" | "cross";

export type TelegramStatusAction =
  | "setup"
  | "pair"
  | "test"
  | "checklist"
  | "replace_token"
  | "blocked_help"
  | "retry"
  | null;

export interface TelegramStatus {
  readonly kind: TelegramStatusKind;
  readonly shape: TelegramStatusShape;
  readonly action: TelegramStatusAction;
  /** When the trouble began (offline, conflict), for "since 14:02". */
  readonly since: number | null;
}

const status = (
  kind: TelegramStatusKind,
  shape: TelegramStatusShape,
  action: TelegramStatusAction = null,
  since: number | null = null,
): TelegramStatus => ({ kind, shape, action, since });

/**
 * One status for the panel. `switchOn` is the extension's switch as the host reports it: the service may keep
 * polling with the switch off while the setup runs, but for the user the switch decides whether Telegram is "on".
 */
export function telegramStatus(
  state: TelegramState | null,
  { switchOn, unreachable }: { readonly switchOn: boolean; readonly unreachable: boolean },
): TelegramStatus {
  if (unreachable || !state)
    return status(unreachable ? "unreachable" : "connecting", unreachable ? "cross" : "spinner");
  const c = state.connection?.state ?? "connecting";
  // States that say something about this PC come first: they hold whatever the switch says.
  if (c === "unsupported") return status("unsupported", "ring");
  if (c === "standby") return status("standby", "ring");
  if (c === "test_copy") return status("test_copy", "ring");
  // Nothing is known about the bot then, not even whether there is one.
  if (c === "no_keyring" || c === "keyring_locked") return status(c, "triangle", "retry");
  if (c === "secret_error" || state.secretsError)
    return status("secret_error", "cross", "replace_token");
  if (!state.configured || c === "not_set_up") return status("not_set_up", "ring", "setup");
  if (!state.owner) return status("not_paired", "ring", "pair");
  if (!switchOn) return status("off", "ring");
  switch (c) {
    case "connected":
      return status("connected", "dot", "test");
    case "offline":
      return status("offline", "triangle", "retry", state.connection.since ?? null);
    case "conflict":
      return status("conflict", "cross", "checklist", state.connection.since ?? null);
    case "unauthorized":
      return status("unauthorized", "cross", "replace_token");
    case "bot_mismatch":
      return status("bot_mismatch", "cross", "replace_token");
    case "blocked":
      return status("blocked", "cross", "blocked_help");
    case "off":
      // The switch is on but the service has not started polling yet (it is about to).
      return status("connecting", "spinner");
    default:
      return status("connecting", "spinner");
  }
}

/** While these hold, the panel asks the service more often (something is about to change). */
export function telegramNeedsFastPoll(state: TelegramState | null, wizardOpen: boolean): boolean {
  if (wizardOpen) return true;
  if (!state) return false;
  const c = state.connection?.state;
  return c === "connecting" || c === "pairing" || state.pairing?.session?.state === "waiting";
}

/** Same rules as lib/importfile.mjs: the whole value, or one standalone token inside free text. */
const TOKEN_RE = /^\d{1,20}:[A-Za-z0-9_-]{30,}$/;
// A colon in front is fine: "HTTP API:123…" when a copy lost the line break after BotFather's "API:".
const TOKEN_IN_TEXT_RE = /(?<![A-Za-z0-9_-])(\d{1,20}:[A-Za-z0-9_-]{30,})(?![A-Za-z0-9_-])/g;
// What a token cut short by a selection looks like: the bot's number with too short a secret, or a secret alone.
const PARTIAL_TOKEN_RE =
  /(?<![A-Za-z0-9_:-])(?:\d{5,20}:[A-Za-z0-9_-]{8,29}|AA[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])/;
/** The service refuses bodies above 64 KB; a paste that big is not a BotFather message anyway. */
export const MAX_PASTE_CHARS = 60_000;

export type TokenExtraction =
  | { readonly kind: "empty" }
  | { readonly kind: "none" }
  | { readonly kind: "several" }
  | { readonly kind: "partial" }
  | { readonly kind: "too_long" }
  | { readonly kind: "token"; readonly token: string; readonly botId: string };

/**
 * The token in what the user pasted: a bare token, or BotFather's whole "Done! Congratulations…" message.
 * Two different tokens are refused instead of guessed; the same token twice counts once.
 */
export function extractToken(input: string): TokenExtraction {
  const text = input ?? "";
  if (!text.trim()) return { kind: "empty" };
  if (text.length > MAX_PASTE_CHARS) return { kind: "too_long" };
  const trimmed = text.trim();
  const found = TOKEN_RE.test(trimmed)
    ? [trimmed]
    : [...new Set([...text.matchAll(TOKEN_IN_TEXT_RE)].map((match) => match[1] ?? ""))].filter(
        Boolean,
      );
  if (found.length === 0) return { kind: PARTIAL_TOKEN_RE.test(text) ? "partial" : "none" };
  if (found.length > 1) return { kind: "several" };
  const token = found[0] ?? "";
  return { kind: "token", token, botId: token.slice(0, token.indexOf(":")) };
}

/** What the window may show of a token: the bot's number, never the secret part. */
export const maskToken = (token: string): string => {
  const colon = token.indexOf(":");
  return colon > 0 ? `${token.slice(0, colon)}:••••` : "••••";
};

/** Errors of POST /token and /import-file, grouped by what the user can do about them. */
export type TokenProblem =
  | "invalid"
  | "unreachable"
  | "no_token"
  | "several"
  | "file_unreadable"
  | "file_too_large"
  | "file_binary"
  | "file_empty"
  | "path"
  | "secret_store"
  | "no_keyring"
  | "keyring_locked"
  | "unsupported"
  | "busy"
  | "service";

export function tokenProblem(error: string | undefined | null): TokenProblem {
  switch (error) {
    case "invalid":
      return "invalid";
    case "unreachable":
      return "unreachable";
    case "no_token":
      return "no_token";
    case "ambiguous_token":
      return "several";
    case "unreadable":
      return "file_unreadable";
    case "too_large":
      return "file_too_large";
    case "binary":
      return "file_binary";
    case "empty":
      return "file_empty";
    case "path":
      return "path";
    case "secret_store":
      return "secret_store";
    case "no_keyring":
      return "no_keyring";
    case "keyring_locked":
      return "keyring_locked";
    case "unsupported_platform":
      return "unsupported";
    case "standby":
    case "not_ready":
      return "busy";
    default:
      return "service";
  }
}

/**
 * A path as Windows' "Copy as path" gives it ("C:\…\file.json" with quotes) or typed by hand. Only absolute
 * paths pass, because the service refuses anything else.
 */
export function cleanFilePath(input: string): string | null {
  let value = (input ?? "").trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
    value = value.slice(1, -1).trim();
  if (!value || value.length > 1024 || /[\u0000-\u001f]/.test(value)) return null;
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value) || value.startsWith("/")
    ? value
    : null;
}

/** Telegram's rule for bot usernames: 5–32 characters, Latin letters, digits and _, ending in "bot". */
export const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{1,28}bot$/i;
const SUFFIX_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** Lowercase ASCII from any name: umlauts spelled out, other letters without accents, everything else dropped. */
export function asciiSlug(value: string, max = 12): string {
  const spelled = (value ?? "")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  const slug = spelled
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "")
    .replace(/_+/g, "_");
  return slug.slice(0, max).replace(/_+$/, "");
}

export interface BotNameSuggestion {
  /** The display name; the service sets the same one later ("Void Code · <PC>"). */
  readonly name: string;
  readonly username: string;
}

/**
 * A display name and a free-looking username for BotFather. `random` returns [0, 1) like Math.random and is
 * injected so tests are stable; each call with a fresh random value gives another suffix.
 */
export function suggestBotNames(
  pcName: string,
  random: () => number = Math.random,
  userName?: string | null,
): BotNameSuggestion {
  const pc =
    (pcName ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 50) || "PC";
  const base = asciiSlug(userName ?? "", 10) || asciiSlug(pc, 10) || "my";
  const pick = () =>
    SUFFIX_ALPHABET[
      Math.floor(Math.min(0.999999, Math.max(0, random())) * SUFFIX_ALPHABET.length)
    ] ?? "x";
  const username = `${base}_voidcode_${pick()}${pick()}_bot`;
  return { name: `Void Code · ${pc}`, username };
}

export type PairingPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "waiting"; readonly expiresAt: number }
  | {
      readonly kind: "confirming";
      readonly candidate: TelegramCandidate;
      readonly expiresAt: number;
    }
  | { readonly kind: "expired" }
  | { readonly kind: "import_waiting"; readonly expiresAt: number }
  | { readonly kind: "paired"; readonly owner: TelegramOwner };

/**
 * Where step 2 stands. `pairedAtBefore` is the owner's pairedAt when the step began: re-pairing keeps the old
 * owner until the new one is confirmed, so only a newer pairedAt means "done".
 */
export function pairingPhase(
  state: TelegramState | null,
  pairedAtBefore: number | null,
  now: number,
): PairingPhase {
  const owner = state?.owner ?? null;
  if (owner && owner.pairedAt !== null && owner.pairedAt !== pairedAtBefore)
    return { kind: "paired", owner };
  const session = state?.pairing?.session ?? null;
  if (!session) return { kind: "idle" };
  if (session.state === "expired" || session.expiresAt <= now) return { kind: "expired" };
  if (session.state === "confirming" && session.candidate)
    return { kind: "confirming", candidate: session.candidate, expiresAt: session.expiresAt };
  if (session.kind === "import") return { kind: "import_waiting", expiresAt: session.expiresAt };
  return { kind: "waiting", expiresAt: session.expiresAt };
}

/**
 * Whole minutes left, rounded up, so "noch 1 min" lasts until the end. The text changes once a minute, which is
 * also how often a screen reader announces it (plan 4.5: at most once per minute).
 */
export function minutesLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 60_000));
}

/** "KQ7M-4PXH" stays as the service formats it; a bare code gets the dash for reading aloud. */
export function displayCode(code: string | null | undefined): string {
  const value = (code ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4)}` : value;
}

/** Other people who tried to pair or sent codes: total attempts and up to three names for the line. */
export function strangerSummary(
  strangers: readonly TelegramStranger[] | null | undefined,
  foreign: readonly TelegramForeignAttempt[] | null | undefined,
): { readonly attempts: number; readonly people: number; readonly names: readonly string[] } {
  const byId = new Map<number, { count: number; username: string | null }>();
  for (const s of strangers ?? []) byId.set(s.from_id, { count: s.count, username: s.username });
  // The pairing view counts the same failures for the last hours; take the larger count per person.
  for (const f of foreign ?? []) {
    const known = byId.get(f.fromId);
    byId.set(f.fromId, {
      count: Math.max(known?.count ?? 0, f.failures),
      username: known?.username ?? null,
    });
  }
  let attempts = 0;
  const names: string[] = [];
  for (const { count, username } of byId.values()) {
    attempts += count;
    if (username && names.length < 3) names.push(`@${username}`);
  }
  return { attempts, people: byId.size, names };
}

export type ChecklistState = "ok" | "working" | "skipped" | "failed" | "later";

export interface ChecklistItem {
  readonly id: "bot" | "threads" | "agents" | "welcome";
  readonly state: ChecklistState;
  /** Which bot setup steps failed, for "skipped – [Again]". */
  readonly failed?: readonly string[];
}

/** Plan 4.5 step 3, from the service's view. Nothing is claimed that the service did not report. */
export function setupChecklist(state: TelegramState | null): readonly ChecklistItem[] {
  const setup = state?.botSetup ?? null;
  const failed = setup
    ? Object.entries(setup.steps)
        .filter(([, v]) => v !== "ok")
        .map(([k]) => k)
    : [];
  const t3 = state?.t3?.state ?? "off";
  const connection = state?.connection?.state;
  return [
    { id: "bot", state: !setup ? "working" : setup.ok ? "ok" : "failed", failed },
    {
      id: "threads",
      state:
        t3 === "ready"
          ? "ok"
          : t3 === "connecting" || t3 === "offline"
            ? "working"
            : t3 === "no-access"
              ? "failed"
              : "skipped",
    },
    // Agents writing on their own come with the MCP part (a later version).
    { id: "agents", state: "later" },
    // The service sends the welcome right after pairing; once the connection runs, it is out or on its way.
    {
      id: "welcome",
      state: !state?.owner ? "skipped" : connection === "connected" ? "ok" : "working",
    },
  ];
}

/** "22:00"-style value, or null. */
export function validTime(value: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h <= 23 && m <= 59 ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` : null;
}

/** "vor 3 s" / "vor 4 min" / "vor 2 h" as numbers; the component words them. */
export function ago(
  at: number | null | undefined,
  now: number,
): { readonly value: number; readonly unit: "s" | "min" | "h" | "d" } | null {
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return { value: s, unit: "s" };
  if (s < 3600) return { value: Math.floor(s / 60), unit: "min" };
  if (s < 86_400) return { value: Math.floor(s / 3600), unit: "h" };
  return { value: Math.floor(s / 86_400), unit: "d" };
}

/** The Telegram link that opens the bot's chat (https only: the desktop app opens no tg:// links). */
export function botChatUrl(username: string | null | undefined): string | null {
  const bot = (username ?? "").replace(/^@/, "");
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(bot) ? `https://t.me/${bot}` : null;
}

export const BOTFATHER_URL = "https://t.me/BotFather";

/**
 * Whether a wizard request from the service (the settings page's "Set up"/"Import" steps set it) is new for
 * this page: newer than the last one handled and not from before the page opened, so an old one never pops up.
 */
export function isNewWizardRequest(
  wizard: TelegramState["wizard"],
  lastHandledAt: number,
  openedAt: number,
): boolean {
  return !!wizard && wizard.at > lastHandledAt && wizard.at >= openedAt;
}

/** Which step the wizard opens on: what is still missing, or what was asked for. */
export function initialWizardStep(state: TelegramState | null, kind: WizardKind): 0 | 1 | 2 {
  if (kind === "token" || kind === "import") return 0;
  if (kind === "repair") return 1;
  if (!state?.configured) return 0;
  if (!state.owner) return 1;
  return 2;
}

export type WizardKind = "setup" | "import" | "token" | "repair";

export function wizardKind(value: string | null | undefined): WizardKind {
  return value === "import" || value === "token" || value === "repair" ? value : "setup";
}

/** The bot language that matches the window's locale: German for German, English for every other language. */
export function windowBotLang(locale: string | null | undefined): "de" | "en" {
  return typeof locale === "string" && /^de(?:[-_]|$)/i.test(locale) ? "de" : "en";
}

// Voice messages (plan 7.1, 7.2): what the settings page shows about speech recognition and the voices.

export type TelegramListenState =
  | "ready"
  | "no_model"
  | "unsupported"
  | "no_access"
  | "offline"
  | "failed";

export interface TelegramSystemVoice {
  readonly name: string;
  readonly lang: string;
}

export interface TelegramVoiceModel {
  readonly id: string;
  readonly name: string;
  readonly voices: readonly string[];
  readonly voiceNames: Readonly<Record<string, string>>;
  readonly languages: readonly string[];
  readonly installed: boolean;
}

/** What POST voice/status says: speech recognition, the Windows voices, T3's voice models. */
export interface TelegramVoiceStatus {
  readonly listen: TelegramListenState;
  readonly listenModel: string | null;
  readonly systemSupported: boolean;
  readonly systemVoices: readonly TelegramSystemVoice[];
  readonly models: readonly TelegramVoiceModel[];
}

const LISTEN_STATES: readonly TelegramListenState[] = [
  "ready",
  "no_model",
  "unsupported",
  "no_access",
  "offline",
  "failed",
];
const record = (value: unknown): Readonly<Record<string, unknown>> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The service's answer to voice/status, read defensively (an older service answers 404, then this is null). */
export function parseVoiceStatus(body: unknown): TelegramVoiceStatus | null {
  const b = record(body);
  if (b.ok !== true) return null;
  const listen = record(b.listen);
  const state = LISTEN_STATES.find((one) => one === listen.state) ?? "failed";
  const system = record(b.system);
  const t3 = record(b.t3);
  return {
    listen: state,
    listenModel: text(listen.model) || null,
    systemSupported: system.supported === true,
    systemVoices: list(system.voices)
      .map(record)
      .filter((voice) => text(voice.name))
      .map((voice) => ({ name: text(voice.name), lang: text(voice.lang) })),
    models: list(t3.models)
      .map(record)
      .filter((model) => text(model.id))
      .map((model) => {
        const names = record(model.voiceNames);
        return {
          id: text(model.id),
          name: text(model.name) || text(model.id),
          voices: list(model.voices).map(text).filter(Boolean),
          voiceNames: Object.fromEntries(
            Object.entries(names).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          ),
          languages: list(model.languages).map(text).filter(Boolean),
          installed: model.installed !== false,
        };
      }),
  };
}

const speaks = (tag: string, lang: "de" | "en") =>
  tag.toLowerCase() === lang || tag.toLowerCase().startsWith(`${lang}-`);

/** One entry of the voice picker; "" in both fields is "automatic". */
export interface TelegramVoiceOption {
  readonly value: string;
  readonly label: string;
  readonly voiceName: string;
  readonly voiceModel: string;
}

/**
 * The voices the picker offers for an engine: those of the bot's language (a German answer in an English voice
 * sounds wrong), the chosen one always, "automatic" first. The value is unique per model and voice.
 */
export function voiceOptions(
  status: TelegramVoiceStatus | null,
  engine: TelegramVoiceEngine,
  lang: "de" | "en",
  chosen: { readonly voiceName: string; readonly voiceModel: string },
): readonly TelegramVoiceOption[] {
  const options: TelegramVoiceOption[] = [];
  const add = (voiceModel: string, voiceName: string, label: string) => {
    const value = JSON.stringify([voiceModel, voiceName]);
    if (!options.some((option) => option.value === value))
      options.push({ value, label, voiceName, voiceModel });
  };
  if (engine === "system") {
    for (const voice of status?.systemVoices ?? []) {
      if (speaks(voice.lang, lang) || voice.name === chosen.voiceName)
        add("", voice.name, voice.name.replace(/^Microsoft /, ""));
    }
    if (chosen.voiceName) add("", chosen.voiceName, chosen.voiceName.replace(/^Microsoft /, ""));
  } else {
    for (const model of status?.models ?? []) {
      if (!model.installed) continue;
      if (
        model.languages.length > 0 &&
        !model.languages.some((tag) => speaks(tag, lang)) &&
        model.id !== chosen.voiceModel
      )
        continue;
      for (const voice of model.voices)
        add(model.id, voice, `${model.name} · ${model.voiceNames[voice] ?? voice}`);
    }
    if (chosen.voiceModel)
      add(
        chosen.voiceModel,
        chosen.voiceName,
        [chosen.voiceModel, chosen.voiceName].filter(Boolean).join(" · "),
      );
  }
  return options;
}

/** The picker's value for the saved choice ("" for automatic). */
export function voiceOptionValue(
  engine: TelegramVoiceEngine,
  voiceName: string,
  voiceModel: string,
): string {
  if (engine === "system") return voiceName ? JSON.stringify(["", voiceName]) : "";
  return voiceModel ? JSON.stringify([voiceModel, voiceName]) : "";
}

/** The speeds offered (the service takes 0.75 … 1.5); the middle one is the default. */
export const VOICE_SPEEDS = [0.95, 1.1, 1.3] as const;

/** The offered speed closest to a saved one. */
export function nearestVoiceSpeed(speed: number | undefined): (typeof VOICE_SPEEDS)[number] {
  const value = typeof speed === "number" && Number.isFinite(speed) ? speed : VOICE_SPEEDS[1];
  return VOICE_SPEEDS.reduce(
    (best, one) => (Math.abs(one - value) < Math.abs(best - value) ? one : best),
    VOICE_SPEEDS[1] as (typeof VOICE_SPEEDS)[number],
  );
}
