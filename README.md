<p align="center">
  <img src="assets/banner.gif" alt="Void Code – vpex@void, upstream synced daily, status unofficial" width="100%" />
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/github/v/release/Vipex9999/void-code?style=flat-square&label=release&color=ffc85a&labelColor=111111" alt="Latest release" /></a>
  <a href="https://github.com/pingdotgg/t3code/releases"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FVipex9999%2Fvoid-code%2Fvoid%2Frelease.json&query=%24.upstream&label=based%20on%20T3%20Code&style=flat-square&color=333333&labelColor=111111" alt="Based on T3 Code" /></a>
  <a href="../../actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/Vipex9999/void-code/release.yml?branch=void&style=flat-square&label=daily%20sync&labelColor=111111" alt="Daily sync" /></a>
  <img src="https://img.shields.io/badge/Windows-x64-333333?style=flat-square&labelColor=111111" alt="Windows x64" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-333333?style=flat-square&labelColor=111111" alt="MIT license" /></a>
</p>

```text
┌──(vpex@void)-[~/code]
└─$ cat about.txt
```

**Void Code** is [T3 Code](https://github.com/pingdotgg/t3code) with extras, built from its source code:
the same app, plus my own features, rebuilt automatically on every stable T3 Code release.

> [!IMPORTANT]
> **Unofficial.** Void Code is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.
> Please report problems with Void Code [here](../../issues), never to the T3 Code team.
> Want the original? Get it at [t3.codes](https://t3.codes).

## `$ ls features/`

| | Feature | What it does |
|---|---|---|
| `[*]` | **Settings → Extensions** | Every feature below has a switch there. Turning one on sets up what it needs, step by step, with a check you can rerun. |
| `[*]` | **Token Optimizer** | Quality, context, cache and limits of the open thread, right above the prompt, for every provider. In Claude threads [Token Optimizer](https://github.com/alexgreensh/token-optimizer) itself saves tokens and keeps work across compactions; Void Code ships its own frozen copy and installs it into Claude Code (Python is installed for you if it is missing). |
| `[*]` | **Computer Use** | Claude and Codex threads can see your screen and use desktop apps with the real mouse and keyboard. You approve each app per thread in the chat; browsers are view-only, terminals and editors click-only. Apps you did not approve are hidden while it works, a gold frame and cursor show what it does, and **Esc** stops it at once. Its small Windows engine is built on your PC from source in this repo; nothing is downloaded. |
| `[ ]` | ████████ | classified |

<p align="center">
  <img src="assets/screenshots/extensions.png" alt="Settings → Extensions with the Token Optimizer switch" width="49%" />
  <img src="assets/screenshots/setup.png" alt="Guided setup of Token Optimizer, every step ready" width="49%" />
</p>

## `$ ./install`

Windows 10/11, x64: take the `.exe` from the [latest release](../../releases/latest).

- The installer is **not signed**. SmartScreen asks once: *More info → Run anyway*. Checksums are in `SHA256SUMS`.
- It **replaces an installed T3 Code** and keeps using its data (`~/.t3`): projects, threads, settings and phone links stay.
- Updates arrive inside the app. The T3 Code phone app keeps working, because the protocol is the same.
- Back to the original: install T3 Code over it.

## `$ git log --upstream`

Nothing from T3 Code is copied into this branch. A workflow checks once a day for a new stable release and then

1. checks out that exact T3 Code release,
2. applies [`void/`](void) on top (every edit is anchored; a missing anchor stops the build),
3. builds it, runs T3 Code's tests for the touched parts and starts the app in two languages,
4. installs the previous official T3 Code on a clean Windows, updates it to the new build and checks the data,
5. publishes only if all of that is green. Otherwise you simply stay on the version you have.

## `$ mkdir void/features/<yours>`

An extension is a folder with a `feature.json` and an `extension.mjs`; nothing else has to change. It shows up in
Settings → Extensions with its own switch and setup.

```json
{ "extension": "extension.mjs", "client": "/bar.js", "port": 24861, "name": "…", "description": { "en": "…", "de": "…" } }
```

`extension.mjs` runs inside the app's own server and reports its checks and setup steps
(contract at the top of [`void/extensions/host.mjs`](void/extensions/host.mjs)); `client` is loaded into the window
from `127.0.0.1:<port>`, `build` runs once on the copy that goes into the app.

| Path | Purpose |
|---|---|
| `void/brand.json` | name and update source |
| `void/apply-source.mjs`, `void/rename-texts.mjs` | branding before the build, every translation kept |
| `void/web/`, `void/add-texts.mjs`, `void/i18n/` | Settings → Extensions, built from T3 Code's own settings parts, with its German |
| `void/apply-dist.mjs`, `void/host.mjs`, `void/extensions/` | extension host after the build |
| `tools/` | local builds, icons, banner and the checks above |

## `$ cat LICENSE`

Void Code's own code (© 2026 VpexZ) and T3 Code's source (© 2026 T3 Tools Inc.) are [MIT](LICENSE). `void/features/token-optimizer` (including its copy of the
plugin in `plugin/`) is a modified work based on Token Optimizer by Alex Greenshpun under the
[PolyForm Noncommercial License 1.0.0](void/features/token-optimizer/LICENSE).
"T3 Code" and "T3 Connect" are marks of T3 Tools, Inc. and are used here only to say what this project is based on.
