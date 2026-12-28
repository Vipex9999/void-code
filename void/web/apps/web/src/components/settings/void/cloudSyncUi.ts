// Void Code: wording and small steps the page of Cloud Sync, its setup and its choice of threads share. Kept out of the
// component files, so those export components only.
import type { useGT } from "gt-react";

import { ensureLocalApi } from "../../../localApi";
import { toastManager } from "../../ui/toast";
import type { CloudError, CloudRunning } from "./cloudSync.logic";

type GT = ReturnType<typeof useGT>;

/** The sentence for an error. The service words its own; here are the ones where it did not answer. */
export const cloudErrorText = (error: CloudError, gt: GT) =>
  error.text ||
  (error.code === "unreachable"
    ? gt`Cloud Sync doesn't answer. Restart Void Code, then try again.`
    : error.code === "cancelled"
      ? gt`Cancelled.`
      : gt`Something went wrong. Nothing is lost here, try again later.`);

export function showCloudError(error: CloudError, title: string, gt: GT) {
  toastManager.add({ type: "error", title, description: cloudErrorText(error, gt) });
}

/** What a run is doing, in a few words. */
export function runningText({ kind, paused, phase }: CloudRunning, gt: GT): string {
  if (paused) return gt`Paused. “Continue” goes on where it stopped.`;
  if (kind === "connect" || kind === "look") return gt`Connecting to your cloud…`;
  if (kind === "disconnect") return gt`Disconnecting…`;
  if (kind === "password") return gt`Changing the password…`;
  switch (phase) {
    case "backup":
      return gt`Making a safety copy on this PC first…`;
    case "read":
      return gt`Looking at what is in the cloud…`;
    case "fetch":
      return gt`Fetching threads…`;
    case "save":
      return gt`Saving threads…`;
    default:
      return gt`Looking through your threads…`;
  }
}

/** The system's window for choosing a folder; null when nothing was chosen. */
export async function pickFolder(gt: GT, initialPath?: string): Promise<string | null> {
  try {
    return await ensureLocalApi().dialogs.pickFolder(initialPath ? { initialPath } : {});
  } catch {
    toastManager.add({ type: "error", title: gt`Couldn't open the folder choice` });
    return null;
  }
}
