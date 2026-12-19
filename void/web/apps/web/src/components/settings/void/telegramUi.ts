// Void Code: small helpers the Telegram panel and its setup wizard share (wording of the service's error codes,
// opening links, dates). Kept out of the component files so those export components only.
import type { useGT } from "gt-react";

import { ensureLocalApi } from "../../../localApi";
import { toastManager } from "../../ui/toast";
import type { ago } from "./telegram.logic";

type GT = ReturnType<typeof useGT>;

/** The service's error codes, in words. Unknown codes stay generic; they are for the diagnostics. */
export function serviceError(error: string | null | undefined, gt: GT): string {
  switch (error) {
    case "unreachable":
      return gt`Telegram Remote doesn't answer. Restart Void Code, then try again.`;
    case "standby":
      return gt`Another Void Code on this PC handles Telegram Remote.`;
    case "not_ready":
      return gt`Telegram Remote is still starting. Try again in a moment.`;
    case "not_paired":
      return gt`Not paired with your Telegram yet.`;
    case "not_polling":
      return gt`Telegram Remote isn't connected right now.`;
    case "no_token":
      return gt`No bot is set up yet.`;
    case "test_copy":
      return gt`A test copy of Void Code never uses your bot.`;
    default:
      return gt`Something went wrong. Try again; if it keeps failing, copy the diagnostics under Advanced.`;
  }
}

/** https links only: the desktop app refuses to open tg:// links. */
export function openLink(url: string, gt: GT) {
  void ensureLocalApi()
    .shell.openExternal(url)
    .catch(() =>
      toastManager.add({
        type: "error",
        title: gt`Couldn't open the link`,
        description: url,
      }),
    );
}

/** "vor 3 Sek." / "3 sec. ago", in the window's language. */
export function relative(value: NonNullable<ReturnType<typeof ago>>, locale: string): string {
  const unit = { s: "second", min: "minute", h: "hour", d: "day" } as const;
  try {
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" }).format(
      -value.value,
      unit[value.unit],
    );
  } catch {
    return `${value.value} ${value.unit}`;
  }
}

export function formatTime(at: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(at);
  } catch {
    return new Date(at).toLocaleTimeString();
  }
}

export function formatDate(at: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(at);
  } catch {
    return new Date(at).toLocaleDateString();
  }
}
