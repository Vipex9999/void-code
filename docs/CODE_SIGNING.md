# Code signing policy

> **Status:** The installers are not signed yet. The [release workflow](../.github/workflows/release.yml) signs them
> as soon as a certificate is set up (SignPath or Azure Trusted Signing), with no other change to how they are built.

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

Void Code sends no analytics, telemetry or product usage data. The usage events T3 Code's server can send are
switched off in Void Code's build, and no setting or environment variable turns them on. It connects to other systems
for these reasons:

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
threads stay in `~/.void` (`C:\Users\<you>\.void`) until you delete that folder. If you came from a version before Void
Code had its own folder, a backup from the move may also be left in `%LOCALAPPDATA%\void-code-backup`; you can delete it
as well. T3 Code and its folder `~/.t3` are not touched.

## Reporting misuse

If you think something signed with this certificate is not what this page describes, please report it privately:
[Security → Report a vulnerability](https://github.com/Vipex9999/void-code/security/advisories/new).
