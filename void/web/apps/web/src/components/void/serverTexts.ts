import type { ServerProvider } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

/** What the msg tag gives back: the text itself or its message object. */
type ServerTextMsg = string | Msg;

import { m, type MessageResolver } from "../../i18n/messages";

/**
 * V3: texts the server writes in English and the window shows as they are (provider status, thread notices). They are
 * translated here, in the window, because the server's texts also go to logs and other clients. The key is the
 * server's exact English text; English shows the same words (only "T3 Code" becomes "Void Code"). The German smoke test
 * reads these keys and fails when one of them still shows in English (tools/lib/screens.mjs).
 */
const SERVER_TEXTS: Readonly<Record<string, ServerTextMsg>> = {
  // Orchestrator: a thread that goes on by hand after a stop.
  "Resumed thread": msg`Resumed thread`,
  // Claude
  "Claude Agent CLI is installed but failed to run.": msg`Claude Agent CLI is installed but failed to run.`,
  "Claude provider status has not been checked in this session yet.": msg`Claude provider status has not been checked in this session yet.`,
  "Claude Agent CLI (`claude`) was not found on PATH.": msg`Claude Agent CLI (\`claude\`) was not found on PATH.`,
  "Failed to execute Claude Agent CLI health check.": msg`Failed to execute Claude Agent CLI health check.`,
  "Claude Agent CLI failed while checking account status.": msg`Claude Agent CLI failed while checking account status.`,
  "Could not verify Claude authentication status from initialization result.": msg`Could not verify Claude authentication status from initialization result.`,
  "Claude Code is not signed in. Sign in to Claude Code in this provider's settings, or run `claude auth login`, then try again.": msg`Claude Code is not signed in. Sign in to Claude Code in this provider's settings, or run \`claude auth login\`, then try again.`,
  // Codex
  "Codex did not answer the config request.": msg`Codex did not answer the config request.`,
  "Codex did not answer the usage request.": msg`Codex did not answer the usage request.`,
  "Codex provider status has not been checked in this session yet.": msg`Codex provider status has not been checked in this session yet.`,
  "Timed out while checking Codex app-server provider status.": msg`Timed out while checking Codex app-server provider status.`,
  "Codex did not return its model catalog in time.": msg`Codex did not return its model catalog in time.`,
  "Codex CLI is not signed in. Sign in from Codex's provider settings, or run `codex login`.": msg`Codex CLI is not signed in. Sign in from Codex's provider settings, or run \`codex login\`.`,
  "Set up Codex to get started.": msg`Set up Codex to get started.`,
  "Sign in with ChatGPT to use Codex.": msg`Sign in with ChatGPT to use Codex.`,
  "Could not check Codex right now. Retry, or reconnect in provider settings.": msg`Could not check Codex right now. Retry, or reconnect in provider settings.`,
  // Antigravity
  "Checking Antigravity availability.": msg`Checking Antigravity availability.`,
  "Antigravity ACP runtime is not installed or its executable could not be found.": msg`Antigravity ACP runtime is not installed or its executable could not be found.`,
  "Antigravity could not complete its local health check.": msg`Antigravity could not complete its local health check.`,
  "Checking Antigravity access and models.": msg`Checking Antigravity access and models.`,
  "Sign-in is in progress in another client.": msg`Sign-in is in progress in another client.`,
  "Waiting for Google to finish sign-in.": msg`Waiting for Google to finish sign-in.`,
  "Google sign-in was cancelled by sign-out.": msg`Google sign-in was cancelled by sign-out.`,
};

/** Server texts with a value in them: the pattern finds the value, the text puts it back. */
const SERVER_TEXT_PATTERNS: ReadonlyArray<
  readonly [RegExp, (match: RegExpExecArray) => ServerTextMsg]
> = [
  [
    // The space is written as \x20: void/rename-texts.mjs renames every plain "T3 Code" in the window's files. The
    // server says Void Code too since it is renamed as well; a server of T3 Code's own still says T3 Code.
    /^(.+) is disabled in (?:T3|Void)\x20Code settings\.$/,
    (match) => msg`${{ provider: match[1] }} is disabled in Void Code settings.`,
  ],
  [
    /^Codex CLI is not signed in\. Sign in from Codex's provider settings, or run `codex login` with CODEX_HOME set to (.+)\.$/,
    (match) =>
      msg`Codex CLI is not signed in. Sign in from Codex's provider settings, or run \`codex login\` with CODEX_HOME set to ${{ path: match[1] }}.`,
  ],
];

/**
 * Why a run stopped, shown after "Run interrupted". The server says "Run interrupted before provider start", which
 * repeated the label; the row now reads "Run interrupted before it started".
 */
const STOP_REASONS: Readonly<Record<string, ServerTextMsg>> = {
  "Run interrupted before provider start": msg`before it started`,
};

/** The window's words for a server text; any other text comes back as it is. */
export function voidServerText(text: string, resolve: MessageResolver = m): string {
  const known = SERVER_TEXTS[text];
  if (known !== undefined) return resolve(known);
  for (const [pattern, build] of SERVER_TEXT_PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) return resolve(build(match));
  }
  return text;
}

/** The same for an optional text (a provider without a message keeps none). */
export function voidOptionalServerText(
  text: string | null | undefined,
  resolve: MessageResolver = m,
): string | undefined {
  return text ? voidServerText(text, resolve) : undefined;
}

/** A stop reason in the window's words, or undefined when T3 Code's own labels know it. */
export function voidStopReason(reason: string, resolve: MessageResolver = m): string | undefined {
  const known = STOP_REASONS[reason];
  return known === undefined ? undefined : resolve(known);
}

/** A provider snapshot whose message is in the window's words; the same object when nothing changes. */
export function voidProviderTexts<P extends ServerProvider | undefined>(
  provider: P,
  resolve: MessageResolver = m,
): P {
  if (!provider?.message) return provider;
  const message = voidServerText(provider.message, resolve);
  return message === provider.message ? provider : { ...provider, message };
}
