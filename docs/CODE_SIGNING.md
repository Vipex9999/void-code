# Code signing policy

> **Status:** Void Code is applying for free code signing for open source projects. Until a certificate is granted,
> the installers are not signed; the [release workflow](../.github/workflows/release.yml) signs them as soon as it is
> set up, with no other change to how they are built.

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

## What is signed

Only the Windows installer `Void-Code-<version>-x64.exe` of a [release](https://github.com/Vipex9999/void-code/releases)
of this repository is signed. Each one is built by the public
[release workflow](../.github/workflows/release.yml) on GitHub-hosted runners, from the `void` branch of this
repository and the [T3 Code](https://github.com/pingdotgg/t3code) release it names. The run is linked from the
release, and the release lists the SHA-256 checksums of its files in `SHA256SUMS`.

Nothing else is signed with this certificate: no builds from forks, pull requests or local machines, and no
software by others.

## Team

Void Code is maintained by one person, so every role is held by the maintainer:

| Role      | Who                                         | Responsibility                                                                 |
| --------- | ------------------------------------------- | ------------------------------------------------------------------------------ |
| Author    | [VpexZ](https://github.com/Vipex9999)       | Changes the source in this repository.                                         |
| Reviewer  | [VpexZ](https://github.com/Vipex9999)       | Reviews every pull request by anyone else before it is merged.                 |
| Approver  | [VpexZ](https://github.com/Vipex9999)       | Approves every signing request by hand, once the build and its tests passed.   |

All of them use multi-factor authentication for GitHub and SignPath.

## Privacy policy

Void Code adds no analytics or telemetry of its own. It connects to other systems for these reasons:

- **Product usage data (on by default, inherited from T3 Code):** T3 Code's server sends lightweight usage events
  to T3 Code's ingest service (`ingest.t3.codes`) under a hashed random install ID: for example the provider and
  model used, reasoning effort, turn outcome, duration and token counts. Prompts, responses, file contents and
  credentials are never included. Switch it off by setting the user environment variable
  `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` and restarting Void Code; details are in
  [T3 Code's documentation](https://github.com/pingdotgg/t3code/blob/main/docs/user/telemetry.md).
- **Updates:** it checks the [releases](https://github.com/Vipex9999/void-code/releases) of this repository on GitHub
  and downloads a new version from there.
- **Coding agents:** the agents you installed and signed in to (for example Claude Code or Codex) talk to their
  providers when you send them a prompt, under those providers' own terms.
- **Optional services:** T3 Connect (which also sends connection diagnostics while you use it), the phone link,
  extensions you turn on and diagnostics export to an OpenTelemetry endpoint are used only when you sign in to them
  or set them up.

Apart from that, this program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

## Uninstalling

Open **Settings → Apps → Installed apps** in Windows, choose **Void Code** and **Uninstall**. Your projects and
threads stay in `~/.t3` until you delete that folder.

## Reporting misuse

If you think something signed with this certificate is not what this page describes, please report it privately:
[Security → Report a vulnerability](https://github.com/Vipex9999/void-code/security/advisories/new).
