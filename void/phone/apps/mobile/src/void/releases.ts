import { VOID_REPOSITORY } from "./repository";

const RELEASES = `https://github.com/${VOID_REPOSITORY}/releases`;
const WHATS_NEW = `https://raw.githubusercontent.com/${VOID_REPOSITORY}/void/void/whats-new.json`;
const TITLES = 4;

/** "0.1.16-void.10" as numbers, or null for anything else: no preview, nothing of T3 Code's. */
function parse(version: string): ReadonlyArray<number> | null {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)-void\.(\d+)$/.exec(version);
  return parts ? parts.slice(1).map(Number) : null;
}

/** Above 0 when `a` is newer. As text void.9 would come after void.10. */
export function compareVoidVersions(a: string, b: string): number {
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return 0;
  for (const [index, part] of left.entries()) {
    const difference = part - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The file of a release. phone.yml names it, and only a release that has it is offered. */
export const phoneFileUrl = (version: string) =>
  `${RELEASES}/download/v${version}/Void-Code-${version}.apk`;

/** The newest finished release's version. GitHub's page answers here, whose quota no other device uses up. */
export async function latestVoidRelease(signal: AbortSignal): Promise<string> {
  const response = await fetch(`${RELEASES}/latest`, {
    signal,
    headers: { Accept: "application/json" },
  });
  const body: unknown = response.ok ? await response.json() : null;
  const tag =
    typeof body === "object" && body !== null && "tag_name" in body ? body.tag_name : undefined;
  if (typeof tag !== "string" || parse(tag) === null) {
    throw new Error(`No Void Code release found (${response.status}).`);
  }
  return tag.replace(/^v/, "");
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What the releases after `current` bring, newest first: the titles of "New in Void Code". */
export function titlesSince(whatsNew: unknown, current: string, locale: string): string[] {
  const released = isRecord(whatsNew) && Array.isArray(whatsNew.released) ? whatsNew.released : [];
  const newer = released
    .filter(isRecord)
    .filter(
      ({ version }) => typeof version === "string" && compareVoidVersions(version, current) > 0,
    );
  return [...newer]
    .sort((a, b) => compareVoidVersions(String(b.version), String(a.version)))
    .flatMap(({ items }) => (Array.isArray(items) ? items.filter(isRecord) : []))
    .flatMap(({ title }) => {
      const text = isRecord(title) ? (locale.startsWith("de") ? title.de : title.en) : undefined;
      return typeof text === "string" ? [text] : [];
    })
    .slice(0, TITLES);
}

export interface PhoneUpdate {
  readonly version: string;
  readonly url: string;
  readonly titles: ReadonlyArray<string>;
}

/**
 * The app to offer, or null. The test app has another package, so nothing updates it: it is told once the finished app
 * is there, whatever its number.
 */
export async function findPhoneUpdate(input: {
  readonly current: string;
  readonly testBuild: boolean;
  readonly locale: string;
  readonly signal: AbortSignal;
}): Promise<PhoneUpdate | null> {
  const version = await latestVoidRelease(input.signal);
  const newer = compareVoidVersions(version, input.current);
  if (input.testBuild ? newer < 0 : newer <= 0) return null;
  const url = phoneFileUrl(version);
  const file = await fetch(url, { method: "HEAD", signal: input.signal });
  // A release without a phone app is no update, and a file still being uploaded is none yet.
  if (file.status === 404) return null;
  if (!file.ok) throw new Error(`GitHub answered ${file.status}.`);
  const titles = await fetch(WHATS_NEW, { signal: input.signal })
    .then(async (response) =>
      response.ok ? titlesSince(await response.json(), input.current, input.locale) : [],
    )
    // Only decoration: the update is offered without it.
    .catch(() => []);
  return { version, url, titles };
}

/**
 * Which T3 Code version a computer running `current` could go to: the one our newest release is built on. Asking T3 Code
 * instead would offer updates that Void Code does not have.
 */
export async function findComputerUpdate(
  current: string,
  signal: AbortSignal,
  compare: (a: string, b: string) => number,
): Promise<string | null> {
  const release = await latestVoidRelease(signal);
  if (parse(current)) return compareVoidVersions(release, current) > 0 ? release : null;
  const base = release.replace(/-void\.\d+$/, "");
  return compare(base, current) > 0 ? base : null;
}
