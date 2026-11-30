<p align="center">
  <img src="assets/banner.gif" alt="Void Code – vpex@void, upstream synced daily, status unofficial" width="100%" />
</p>

```text
┌──(vpex@void)-[~/code]
└─$ cat about.txt
```

**Void Code** is an unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code:
the same app, plus my own features, rebuilt automatically on every stable T3 Code release.

> [!IMPORTANT]
> **Unofficial.** Void Code is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.
> Please report problems with Void Code [here](../../issues), never to the T3 Code team.
> Want the original? Get it at [t3.codes](https://t3.codes).

## `$ ls features/`

| | Feature | What it does |
|---|---|---|
| `[*]` | **Token Optimizer bar** | Quality, context, cache and limits of the open thread, right above the prompt. Works for every provider; the quality score needs the [Token Optimizer](https://github.com/alexgreensh/token-optimizer) plugin. |
| `[ ]` | ████████ | classified |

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

A feature is a folder with a `feature.json`; nothing else has to change.

```json
{ "server": "bridge.mjs", "client": "/bar.js", "port": 24861 }
```

`server` runs inside the app's own server, `client` is loaded into the window from `127.0.0.1:<port>`.

| Path | Purpose |
|---|---|
| `void/brand.json` | name and update source |
| `void/apply-source.mjs`, `void/rename-texts.mjs` | branding before the build, every translation kept |
| `void/apply-dist.mjs`, `void/host.mjs` | feature host after the build |
| `tools/` | local builds, icons, banner and the checks above |

## `$ cat LICENSE`

Void Code's own code and T3 Code's source are [MIT](LICENSE). `void/features/token-optimizer` is a modified work based on
Token Optimizer by Alex Greenshpun under the [PolyForm Noncommercial License 1.0.0](void/features/token-optimizer/LICENSE).
"T3 Code" and "T3 Connect" are marks of T3 Tools, Inc. and are used here only to say what this project is based on.
