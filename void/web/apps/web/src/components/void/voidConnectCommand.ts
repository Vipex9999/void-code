/**
 * Void Code: the command that links the computer a server runs on, which may have either app.
 *
 * Its version says nothing about that: a Void Code server reports the T3 Code release it is built on, because phones
 * compare it. But only Void Code answers `triage: false`; T3 Code sends `true`, or nothing in older versions. A Void
 * Code from before it had its own command sends `true` as well, and there `t3 connect link` is the right one.
 */
export const voidConnectCommand = (
  capabilities: { readonly triage?: boolean | undefined } | undefined,
): string => (capabilities?.triage === false ? "void connect link" : "t3 connect link");
