// Void Code: the app says itself when there is a newer one, on opening it and in Settings → About. It downloads nothing on
// its own: the button opens the file in the browser, and Android asks before it installs it.
import * as SecureStore from "expo-secure-store";
import { msg, useGT, useLocale } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import { SettingsRow } from "../features/settings/components/SettingsRow";
import { m } from "../i18n/messages";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";
import { isTestBuild, phoneVersion } from "./phoneBuild";
import { findPhoneUpdate, type PhoneUpdate } from "./releases";

const STORAGE_KEY = "voidcode.update-hint.v1";
const RECHECK_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;

async function look(locale: string): Promise<PhoneUpdate | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await findPhoneUpdate({
      current: phoneVersion,
      testBuild: isTestBuild,
      locale,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function offer(update: PhoneUpdate) {
  const version = update.version;
  const news = update.titles.map((title) => `• ${title}`).join("\n");
  const how = isTestBuild
    ? m(
        msg(
          "The finished app is out. It is installed beside this test app, which you can remove afterwards.",
        ),
      )
    : m(msg("Your browser downloads the file, and Android asks before it installs it."));
  Dialog.alert(
    m(msg`Void Code ${{ version }} is out`),
    news ? `${m(msg("New in Void Code"))}\n${news}\n\n${how}` : how,
    [
      { text: m(msg("Later")), style: "cancel" },
      { text: m(msg("Download")), onPress: () => void tryOpenExternalUrl(update.url) },
    ],
  );
}

/** Offers a version nobody was told about yet; false when GitHub could not be asked. */
async function offerOnce(locale: string): Promise<boolean> {
  try {
    const update = await look(locale);
    if (update && (await SecureStore.getItemAsync(STORAGE_KEY)) !== update.version) {
      await SecureStore.setItemAsync(STORAGE_KEY, update.version);
      offer(update);
    }
    return true;
  } catch {
    return false;
  }
}

type Found = PhoneUpdate | "current" | "failed";

async function lookNow(locale: string): Promise<Found> {
  try {
    const update = await look(locale);
    if (update) offer(update);
    return update ?? "current";
  } catch {
    return "failed";
  }
}

/** Mounted once in App. Offers each version a single time; after that it waits in Settings → About. */
export function VoidUpdateHint() {
  const locale = useLocale();
  const checkedAt = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks GitHub when the app is opened, which is not a render
  useEffect(() => {
    const check = async () => {
      if (Date.now() - checkedAt.current < RECHECK_MS) return;
      checkedAt.current = Date.now();
      // Offline or GitHub is down: asked again the next time the app is opened.
      if (!(await offerOnce(locale))) checkedAt.current = 0;
    };
    void check();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => subscription.remove();
  }, [locale]);
  return null;
}

/** Settings → About: look now. */
export function VoidUpdateRow() {
  const gt = useGT();
  const locale = useLocale();
  const [state, setState] = useState<"idle" | "checking" | Found>("idle");
  const value =
    state === "idle"
      ? undefined
      : state === "checking"
        ? gt`Checking…`
        : state === "current"
          ? gt`Up to date`
          : state === "failed"
            ? gt`GitHub did not answer. Try again later.`
            : gt`Void Code ${{ version: state.version }} is out`;
  const press = async () => {
    setState("checking");
    setState(await lookNow(locale));
  };
  return (
    <SettingsRow
      icon="arrow.down.circle"
      label={gt`Check for updates`}
      disabled={state === "checking"}
      {...(value === undefined ? {} : { value })}
      onPress={() => void press()}
    />
  );
}
