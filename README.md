<p align="center">
  <img src="assets/banner.webp" alt="Void Code by vpex@void, based on T3 Code 0.1.16, status unofficial" width="100%" />
</p>

<h1 align="center">You have the idea.<br />Your agents write the code.</h1>

<p align="center">
  Void Code is the desktop app for Claude Code, Codex, Antigravity, Cursor and all the others.<br />
  Put them to work side by side, review what they build, and stay in charge. Even from your phone.
</p>

<p align="center">
  <a href="../../releases/latest"><img src="assets/badges/download.svg" alt="Download for Windows" height="52" /></a><br />
  <sub>Free, for Windows. Also for <a href="#linux-beta">Linux (beta)</a></sub>
</p>

<p align="center">
  <a href="https://vipex9999.github.io/void-code/">Web page</a> ·
  <a href="#from-a-thought-to-a-merged-pull-request">What it is like</a> ·
  <a href="#features">What Void Code adds</a> ·
  <a href="#everything-it-can-do">Everything it can do</a> ·
  <a href="#install">Install</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="../../releases">What's new</a> ·
  <a href="../../issues/new/choose">Report a problem</a>
</p>

<p align="center">
  <a href="../../releases/latest"><img src="assets/badges/release.svg" alt="Latest release" /></a>
  <a href="https://github.com/pingdotgg/t3code/releases"><img src="assets/badges/t3-code.svg" alt="Based on T3 Code" /></a>
  <a href="../../actions/workflows/release.yml"><img src="assets/badges/build.svg" alt="Built in public" /></a>
  <a href="#install"><img src="assets/badges/windows.svg" alt="Windows x64" /></a>
  <a href="#linux-beta"><img src="assets/badges/linux.svg" alt="Linux beta" /></a>
  <a href="#license"><img src="assets/badges/license.svg" alt="Free to use, all rights reserved" /></a>
</p>

<!-- tiles:start · made by tools/readme-tiles.mjs, do not edit by hand -->
<p align="center">
  <a href="#computer-use"><picture><source media="(max-width: 600px)" srcset="assets/readme/row-computer-use.svg" /><img src="assets/readme/tile-computer-use.svg" width="270" alt="Computer Use: Agents work in your desktop apps" /></picture></a>
  <a href="#telegram-remote"><picture><source media="(max-width: 600px)" srcset="assets/readme/row-telegram.svg" /><img src="assets/readme/tile-telegram.svg" width="270" alt="Telegram Remote: Answer from your phone" /></picture></a>
  <a href="#cloud-sync"><picture><source media="(max-width: 600px)" srcset="assets/readme/row-cloud-sync.svg" /><img src="assets/readme/tile-cloud-sync.svg" width="270" alt="Cloud Sync: Your threads on every PC" /></picture></a>
  <a href="#token-optimizer"><picture><source media="(max-width: 600px)" srcset="assets/readme/row-token-optimizer.svg" /><img src="assets/readme/tile-token-optimizer.svg" width="270" alt="Token Optimizer: See limits before you hit them" /></picture></a>
  <a href="#skills--plugins"><picture><source media="(max-width: 600px)" srcset="assets/readme/row-skills.svg" /><img src="assets/readme/tile-skills.svg" width="270" alt="Skills &amp; plugins: All of them on one page" /></picture></a>
  <a href="#small-things-that-add-up"><picture><source media="(max-width: 600px)" srcset="assets/readme/row-keeps-working.svg" /><img src="assets/readme/tile-keeps-working.svg" width="270" alt="Keeps working: Even with the window closed" /></picture></a>
</p>
<!-- tiles:end -->

> [!IMPORTANT]
> **Unofficial.** Void Code is built on [T3 Code](https://github.com/pingdotgg/t3code) and is not affiliated with,
> endorsed by, or maintained by T3 Tools, Inc. Please report problems with Void Code [here](../../issues), never to
> the T3 Code team. Want the original? Get it at [t3.codes](https://t3.codes).

## From a thought to a merged pull request

Use the agents you already have, with your own subscription or key. Each task gets a thread of its own, and if you like
a Git worktree of its own, so ten of them can work at once without getting in each other's way. Everything you need to
judge the result is in the same window: the plan, the diff, the running app, the pull request.

<!-- scenes:start · made by tools/readme-scenes.mjs from the web page in site/, do not edit by hand -->
<table>
<tr>
<td width="50%" valign="top">
<img src="assets/readme/scene-start.webp" alt="A new thread in Void Code: one task goes to Opus, GPT and Gemini at once, each with its own worktree" width="100%" />
<h3>Put three agents on it</h3>
<p>Not sure which model is best at this? Pick several and send once. Each gets a thread and a Git worktree of its own, so nobody writes into anybody’s files. You keep the version you like.</p>
</td>
<td width="50%" valign="top">
<img src="assets/readme/scene-plan.webp" alt="An agent proposes a plan in four steps, and the answer changes one of them" width="100%" />
<h3>Agree on the plan</h3>
<p>In plan mode the agent reads first and tells you what it is going to do. Change what you don’t like, then let it build.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="assets/readme/scene-diff.webp" alt="The diff of a turn, with a comment on one of its lines" width="100%" />
<h3>Say it on the line</h3>
<p>Every turn has its own diff. Mark the lines that bother you and write why. Your comments collect in the message box, across as many files as you like, and go off together.</p>
</td>
<td width="50%" valign="top">
<img src="assets/readme/scene-run.webp" alt="The running shop in the browser inside Void Code, one element of it picked, and the tests in the terminal" width="100%" />
<h3>Look at it running</h3>
<p>Browser, terminal and files sit beside the chat. Click the button that looks wrong and it lands in your message, with everything the agent needs to find it.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="assets/readme/scene-ship.webp" alt="A pull request in Void Code: every check is green after the agent fixed one, and it can be merged" width="100%" />
<h3>Let it see the pull request through</h3>
<p>The agent opens the pull request and keeps an eye on it. If a check fails or someone comments, it wakes up and takes care of it. You read, approve and merge without leaving the app.</p>
</td>
<td width="50%" valign="top">
<img src="assets/readme/scene-night.webp" alt="The hours of a night beside a phone: at 22:19 a thread asks on Telegram whether it may run a command" width="100%" />
<h3>Go to bed. It goes on.</h3>
<p>Close the window and your agents keep working. Questions reach your phone on Telegram, tasks start on their own at night, and in the morning one message says what happened.</p>
</td>
</tr>
</table>
<!-- scenes:end -->

<p align="center"><sub>These windows are redrawn after the app, with invented threads. On the <a href="https://vipex9999.github.io/void-code/">web page</a> you can click through them; the real app is right below.</sub></p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/tour-still.webp" />
    <source type="image/avif" srcset="assets/tour.avif" />
    <img src="assets/tour.webp" alt="A short tour of Void Code: a thread with the Token Optimizer bar, the settings with their search, skills and plugins on one page, the guided setup of Computer Use, a finished run on Telegram, and agents that keep working after the window is closed" width="100%" />
  </picture>
</p>

## Features

Threads, reviews, the browser and much more come from T3 Code. This is what Void Code adds to it. What you do not need
stays switched off.

<!-- features:start · made by tools/readme-features.mjs from void/features/*/feature.json, do not edit by hand -->

### <picture><img src="assets/readme/icon-computer-use.svg" width="30" align="center" alt="" /></picture>Computer Use

Claude, Codex, Antigravity and Gemini CLI threads can see your screen and work in desktop apps with the real mouse and keyboard, for the tasks no command line can do.

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="assets/computer-use-still.webp" /><source type="image/avif" srcset="assets/computer-use.avif" /><img src="assets/computer-use.webp" alt="A task is typed into a Claude thread, one approval card names File Explorer and Notepad, a gold frame and a bar show that Void Code is in control while Claude opens a folder and writes a packing list, then the same with the chat kept in view" width="100%" /></picture><br /><sub>A real Claude at work: one approval card, then File Explorer and Notepad. Void Code steps aside, or stays at the edge with <b>Keep the chat in view</b>.</sub></p>

- **You decide, app by app.** One approval card lists every app a request needs. Only what you leave ticked is allowed, and only for that thread.
- **Always in sight.** Apps you did not approve are hidden while it works, a gold frame and cursor show what it does, and **Esc** stops it at once.
- **You can keep working.** It goes on while you move the mouse, and what you click yourself lands where your pointer is.

<details>
<summary><strong>More about Computer Use</strong></summary>

- **Knows buttons by name.** It finds buttons and fields by their name and works through menus, dialogs and several apps in one step. If a button is covered, disabled or not unique, it does not click and says why.
- **Limits that fit the app.** Terminals, code editors and Explorer are click-only, remote desktops and trading apps view-only. In grouped steps it stops before buttons that delete, send or pay.
- **Built on your PC.** Its small Windows engine is compiled from the source in this repository. Nothing extra is downloaded.

</details>

### <picture><img src="assets/readme/icon-telegram.svg" width="30" align="center" alt="" /></picture>Telegram Remote

Questions, approvals, plans and finished runs of every thread reach you on Telegram while you are away from the PC, and your answers go straight back into the thread, whatever the provider.

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="assets/telegram-still.webp" /><source type="image/avif" srcset="assets/telegram.avif" /><img src="assets/telegram.webp" alt="A phone with the bot's chat: an approval is allowed with one tap, a finished run arrives as a picture with its duration, changed files and limits, and /threads shows who is waiting" width="100%" /></picture><br /><sub>A staged chat with the bot's real cards: Void Code made the texts, buttons and pictures, only the threads are invented.</sub></p>

- **Only when you are away.** By default nothing reaches the phone while you work at the PC. Lock the screen or step away and the open cards follow you, with quiet hours at night and one summary in the morning. Write to a thread from the phone and it answers there.
- **Answer with a tap.** Questions keep their options as buttons, approvals offer *Allow once* and *Deny*, plans can be accepted. A text reply to a card goes to its thread, a plain message to the thread you were just talking to.
- **Your bot, your PC.** You create the bot with BotFather, pair it with a QR code in three steps, and the token is kept encrypted by your system. Only your Telegram account gets answers; strangers are ignored.

<details>
<summary><strong>More about Telegram Remote</strong></summary>

- **Short and to the point.** A finished run comes as a small picture with its duration, changed files and limits, or with the table of its answer. `/threads` shows who waits for you and how far the others are, `/status` how much of your limits is used. If you like, every thread gets its own tab in the bot chat.
- **Speak instead of typing.** A voice message becomes text on your PC, and when you spoke, the answer comes back as a voice message too.
- **Never a wrong yes.** A yes counts only for what the card showed; if the request has changed, you get the new card. Passwords and PINs it recognises are blacked out.
- **Says when it is gone.** When the PC sleeps or Void Code closes, the chat gets a quiet line and the bot's profile says so, so a silent phone never leaves you guessing.

</details>

### <picture><img src="assets/readme/icon-cloud-sync.svg" width="30" align="center" alt="" /></picture>Cloud Sync

Start a thread on one PC and go on with it on the other. Your threads travel encrypted through a cloud that is already yours. This is the first version: it runs when you press **Sync now**, not by itself yet.

- **Your cloud, not ours.** A folder of OneDrive, Google Drive, Dropbox or any other program that keeps a folder in sync, your Nextcloud with a sign-in in the browser, or another server that speaks WebDAV. There is no account and no server of Void Code in between.
- **Readable only for you.** Everything is encrypted on your PC before it leaves, with a password only you know. The cloud sees neither titles nor messages. Without the password nobody gets in again, we included. You can set another one on any PC that is connected, and the others go on without entering it.
- **The whole thread.** Messages, pictures, attachments and side chats come along. Claude goes on with its whole memory, the other agents catch up on the latest part of the conversation. A thread without a project brings the files of its own folder too, except keys, Git data and finished builds. Project folders and folders you chose yourself do not come along: they stay on each PC and come from Git as usual.

<details>
<summary><strong>More about Cloud Sync</strong></summary>

- **Nothing gets lost.** Did you go on with the same thread on both PCs? Then both versions stay, the other one as a thread of its own with the name of the PC and the time. Before the first fetch Void Code makes a safety copy, and before a new start in the cloud it shows what only lies there and fetches it if you like.
- **You decide what comes.** Save everything or only some projects, see beforehand how much it is, tick the threads to fetch, and say which folder a project has on this PC. You can pause a run, and one that was cut off goes on where it stopped.

</details>

### <picture><img src="assets/readme/icon-token-optimizer.svg" width="30" align="center" alt="" /></picture>Token Optimizer

A small bar on the edge of the prompt shows a figure for the model of the open thread and its context, prompt cache and usage limits, whatever the provider, plus Token Optimizer's quality score in Claude threads. A tap on the figure opens the details.

<p align="center"><img src="assets/token-optimizer.webp" alt="A Claude thread in Void Code. On the edge of the prompt stand Clawd and the values quality 91, context 41%, cache 48 min, 5 hours 38% and week 22%" width="100%" /><br /><sub>Quality, context, cache and limits of the open thread, right where you type.</sub></p>

- **Know before it hurts.** Context filling up, a cold cache or a limit coming close show up in a bubble above the figure while you work. A tap puts it away until something new comes up.
- **A figure per model.** Clawd for Claude, Prompti for GPT and Codex, Funkel for Gemini and the Void figure for every other model act out what the thread does.
- **Every provider.** Context and cache wherever the app reports them, limits for Claude, Codex, Antigravity and Cursor, and the Venice balance in OpenCode. Gemini CLI's own quota is not shown.
- **Fewer tokens in Claude threads.** [Token Optimizer](https://github.com/alexgreensh/token-optimizer) saves tokens and keeps your work across compactions. Void Code ships its own tested copy and sets it up for you, without a service in the background.

<!-- features:end -->

### <picture><img src="assets/readme/icon-skills.svg" width="30" align="center" alt="" /></picture>Skills & plugins

Skills are instructions your agents look up when they need them. **Settings → Agents → Skills & plugins** shows all of
them, with your Claude plugins, on one page.

<p align="center"><img src="assets/skills.webp" alt="Settings, Agents, Skills & plugins: a list of skills with how often and when each was last used, a switch for each, a search and the button Turn off unused" width="100%" /></p>

- **Discover new ones.** Search over 600 skills from well-known makers, or paste a link from GitHub. Before you install
  one, you see where it comes from, what is inside and what the check noticed.
- **See what is worth its place.** How often Claude used each one, and how much room it takes in every new thread.
- **On or off with a click.** Turn off what you never use, one by one or all at once.
- **One set for all.** If you like, Claude, Codex and Antigravity use the same skills.
- **Nothing gets lost.** Everything is backed up first, and you can undo it.

### <picture><img src="assets/readme/icon-keeps-working.svg" width="30" align="center" alt="" /></picture>Small things that add up

- **Close the window, agents keep working.** With *Keep running in tray*, Void Code stays next to the clock.
- **Quiet notifications.** *Only when a thread needs you* reports questions, approvals and failures; finished answers
  stay silent.
- **Find it again.** The archive has a search, and you can set keys to jump between your own messages.
- **Copy file.** Right-click a file to put it on the clipboard, then paste it in Explorer or into an email.
- **Your folders.** Choose where new projects and threads without a project are kept.
- **Over 200 fixes from newer T3 Code versions.** Claude, for example, reads a message you send even while a long
  command runs, and Windows file paths in answers can be clicked.

### <picture><img src="assets/readme/icon-settings.svg" width="30" align="center" alt="" /></picture>Everything where you look for it

The settings have seven areas instead of a long list, and a search that knows everyday words. Computer Use is under
*Agents*, Telegram Remote and Cloud Sync under *Connections*, Token Optimizer under *Chat → Usage display*. Turning one
on walks you through what it needs. A golden dot at a tab says that it is on.

<p align="center"><img src="assets/settings.webp" alt="The settings of Void Code with the areas General, Appearance, Chat, Agents, Projects & Git, Connections and System. Agents is open at Computer Use, which is switched on" width="100%" /></p>

## Everything it can do

<!-- everything:start · made by tools/readme-scenes.mjs from site/features.mjs, do not edit by hand -->

<details>
<summary><strong>Working with agents</strong>: all your agents in one app, one thread per task, change the agent mid-thread, subagents and 7 more</summary>

- **All your agents in one app.** Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Kiro, Pi, Muse Code, and any agent that speaks ACP.
- **One thread per task.** Each can get its own Git worktree, so agents never write into each other’s files.
- **One prompt, several models.** Send the same task to several models at once and keep the best result.
- **Change the agent mid-thread.** Start with Claude, go on with Codex. The conversation comes along.
- **Subagents.** An agent hands parts of its work to others, even of another maker, and you can look over their shoulder.
- **Plans and questions.** Agents propose a plan or ask with options to click before they build.
- **Step in while it works.** Queue the next message or steer the run that is going on.
- **Go back.** Rewind a thread to an earlier message, with or without the files.
- **Side chats.** Ask something in between without disturbing the thread.
- **Threads without a project.** For a question, a script or an idea. It can become a project later.
- **Take your conversations along.** Finds projects and conversations of Claude Code and other agents on your PC and imports them.

</details>
<details>
<summary><strong>Code and review</strong>: diffs with comments, files, terminal, pull requests and 4 more</summary>

- **Diffs with comments.** See what each turn changed, mark lines and send all comments in one message.
- **Files.** Read and edit project files beside the chat, with previews for Markdown, tables and PDF.
- **Terminal.** Several per thread, with the shell you like.
- **Pull requests.** Open, review, comment on and merge them without leaving the app.
- **An eye on the checks.** A thread can watch its pull request and wakes the agent when a check fails or someone comments.
- **Issues.** Read issues and start a thread from one. Linear and Jira work too.
- **Your Git host.** GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo and Gitea.
- **Several repositories at once.** Treat a folder full of repositories as one project.

</details>
<details>
<summary><strong>Seeing and doing</strong>: Computer Use, built-in browser, point at what you mean, Android and iPhone and 3 more</summary>

- **Computer Use.** Agents work in the desktop apps you allow, with a real mouse and keyboard. Windows only for now.
- **Built-in browser.** Your running site beside the chat. Agents open, click and check it themselves.
- **Point at what you mean.** Click an element on the page or draw on it, and it lands in your message.
- **Android and iPhone.** Emulators and real Android devices live in the app, iPhone simulators through a Mac.
- **Show it any window.** Both Shift keys together attach the window in front to your message.
- **Answers you can look at.** Agents answer with charts, diagrams and small interactive pages.
- **Tools over MCP.** Connect MCP servers once and use them in your threads.

</details>
<details>
<summary><strong>While you are away</strong>: Telegram Remote, voice messages, keeps running in the tray, scheduled tasks and 4 more</summary>

- **Telegram Remote.** Questions, approvals and results reach your phone, and your answers go back into the thread.
- **Voice messages.** Talk to your agent in the chat on Telegram; it can answer with its voice too.
- **Keeps running in the tray.** Close the window and your agents go on working.
- **Scheduled tasks.** Every morning, every Monday or once at three. The agent starts on its own.
- **Webhooks.** A failed build or a new issue wakes an agent. Needs T3 Connect.
- **Workflows (beta).** Chain agents, scripts and approvals into one process that survives a restart.
- **Phone and browser.** Open your threads in a browser or in T3 Code’s phone app, at home or over T3 Connect or Tailscale.
- **Guest links (beta).** Show someone a thread live. What they write waits for your OK.

</details>
<details>
<summary><strong>Under control</strong>: four levels of trust, token bar, Token Optimizer, usage and costs and 3 more</summary>

- **Four levels of trust.** From asking before every command to full access, set for each thread.
- **Token bar.** Context, cache and usage limits on the edge of the message box, with a warning in time.
- **Token Optimizer.** Saves tokens in Claude threads and keeps your work when a long thread is summarized. A bundled, adapted copy of Alex Greenshpun’s tool.
- **Usage and costs.** What each agent used over days and weeks, and what it would have cost through the API.
- **Quiet notifications.** If you like, only when a thread needs you.
- **Passwords stay out of the chat.** When an agent needs a key, it asks on a private card.
- **Tidy threads.** Pin, snooze, settle and archive threads, and search the archive.

</details>
<details>
<summary><strong>Yours</strong>: Cloud Sync, skills & plugins on one page, discover over 600 skills, speak instead of typing and 5 more</summary>

- **Cloud Sync.** Go on with your threads on another PC, encrypted through your own cloud. First version: it runs at the press of a button.
- **Skills & plugins on one page.** See what your agents know, how often they use it, and switch off the rest.
- **Discover over 600 skills.** Search in your own words, see what is inside, install in two clicks.
- **Speak instead of typing.** Dictate into the message box; the speech model runs on your PC.
- **Themes.** Light or dark, ready-made palettes, your own colours, fonts and a background picture.
- **Your keys.** Change every shortcut.
- **Settings you can search.** Seven areas and a search that knows everyday words.
- **A start that takes you along.** Installs your first agent with you, then a tour and tasks to try.
- **English and German.** Both looked after with the same care, every text of ours included.

</details>

<!-- everything:end -->

## Install

### Windows

Windows 10 or 11, x64.

1. Download `Void-Code-<version>-x64.exe` from the [latest release](../../releases/latest).
2. Run it. The installer is not signed yet, so Windows shows *Windows protected your PC* once. Click
   *More info → Run anyway* (on German Windows: *Weitere Informationen → Trotzdem ausführen*). The checksums are in
   `SHA256SUMS` next to it.
3. That's it. Void Code is an app of its own: it runs next to T3 Code, keeps its data in its own folder (`~/.void`,
   that is `C:\Users\<you>\.void`) and brings the command `void` for the terminal. If you have T3 Code, it stays as it
   is, with its data, and Void Code starts empty.

You need at least one coding agent that is installed and signed in, for example
[Claude Code](https://claude.com/product/claude-code) or [Codex](https://developers.openai.com/codex/), as with
T3 Code. The first time you use it, Windows may ask once whether Void Code may use the network.

### Linux (beta)

x64, tested on Ubuntu 22.04 and 24.04 and on Debian 12. Take one of the two from the
[latest release](../../releases/latest):

- **Ubuntu, Debian and their relatives:** `Void-Code-<version>-amd64.deb`, the better choice there. It adds Void Code to
  your apps. Double-click it, or run `sudo apt install ./Void-Code-<version>-amd64.deb`.
- **Any other distribution:** `Void-Code-x86_64.AppImage`. Keep it in a folder of yours, make it executable
  (`chmod +x Void-Code-x86_64.AppImage`) and start it from there. It adds nothing to your apps.

Both update from inside the app; for the `.deb`, Linux asks for your password. Your data is in `~/.void`, next to T3
Code's. The packages are not signed, their checksums are in `SHA256SUMS`.

**Not on Linux yet:** Computer Use, whose engine is made for Windows. Its page in the settings says so. Threads, agents,
Telegram Remote, Cloud Sync, Token Optimizer and Skills & plugins work as on Windows. Telegram Remote and Cloud Sync
need a keyring (GNOME Keyring or KWallet, which most desktops have), since they store nothing secret without one. If
something does not work, please [tell us](../../issues/new/choose).

<details>
<summary><strong>You already use Void Code 0.1.16-void.8 or older?</strong></summary>

Up to 0.1.16-void.8, Void Code took the place of T3 Code and shared its folder `~/.t3`. Newer versions move out by
themselves: update as always, and at the first start your projects, threads, settings, sign-ins and phone links move to
`~/.void`. That can take a few minutes if you have many threads. Before it changes anything, Void Code saves a copy of
your database and settings in `%LOCALAPPDATA%\void-code-backup`; if something goes wrong, it puts everything back and
tells you. The backup holds sign-ins and keys, so treat it like your data folder.

Your thread list stays where it was, and nothing has to be signed in or paired again. In the terminal, `void` takes the
place of `t3`.
</details>

## Updates

Updates arrive inside the app, and after each one Void Code shows what is new. The
[release notes](../../releases) say the same.

Void Code stays on T3 Code v0.1.16 and is developed as its own version. Fixes from newer T3 Code versions that help here
too are taken over one by one.

<details>
<summary><strong>What a release has to pass first</strong></summary>

Every Void Code release is built in public: it runs T3 Code's own tests for the parts Void Code touches, starts the app
in English and German, updates the previous Void Code to the new build on a clean Windows, data included, and installs
it next to the official T3 Code. The Linux packages are installed, started in both languages and updated as well. Only
when all of that is green is the release published; otherwise you simply stay on the version you have.
</details>

## FAQ

<details>
<summary><strong>Is it safe to run an installer that is not signed?</strong></summary>

Void Code is not signed yet. Every installer is built in public by the
[release workflow](.github/workflows/release.yml) from T3 Code's source and this repository, and each release lists
the SHA-256 checksums of its files. The workflow signs the installer as soon as Void Code has a certificate, under
its [code signing policy](docs/CODE_SIGNING.md). Security problems are reported privately, see
[SECURITY.md](SECURITY.md).

If Windows blocks the installer and offers no *Run anyway*, Smart App Control is switched on. It stops unsigned
programs that Microsoft does not know yet, so Void Code cannot be installed on that PC until it is signed.
</details>

<details>
<summary><strong>Which agents can use Computer Use?</strong></summary>

Claude, Codex, Antigravity and the Gemini CLI. Computer Use asks for each app with an approval card in the chat. T3 Code
shows those cards for Claude and Codex; Antigravity and the Gemini CLI do not pass them on, so Void Code shows the same
card in their threads itself. The other agents cannot use it yet.
</details>

<details>
<summary><strong>Does it run on macOS or Linux?</strong></summary>

On Linux there is a [beta](#linux-beta), still without Computer Use, whose engine is made for Windows. macOS: not
yet.
</details>

<details>
<summary><strong>Does the T3 Code phone app still work?</strong></summary>

Yes, today. The phone app and Void Code speak the same protocol version. If T3 Code ever changes it, Void Code needs an
update first; the web page of your PC keeps working.
</details>

<details>
<summary><strong>Can I use T3 Code and Void Code side by side?</strong></summary>

Yes. Each has its own program folder, data folder, command and links, and both can run at the same time. They do not
share threads: what you start in one app does not show up in the other. Both use the same coding agents, so you stay
signed in to Claude Code or Codex in both.

One exception: if Void Code up to 0.1.16-void.8 already ran inside a WSL distro, its threads there stay in that distro's
`~/.t3`, and a T3 Code that uses the same distro shares them.
</details>

<details>
<summary><strong>I use T3 Code. Can I take my threads along?</strong></summary>

Void Code leaves T3 Code's data alone and starts empty. Your projects are ordinary folders, so you can open them in both
apps; the threads stay in T3 Code.
</details>

<details>
<summary><strong>How do I go back to T3 Code?</strong></summary>

Install [T3 Code](https://t3.codes); it runs next to Void Code or instead of it. It starts with its own data in
`~/.t3`. Your Void Code threads stay in `~/.void` and are not moved back. Uninstalling Void Code does not delete that
folder.
</details>

## Development

Apart from single fixes taken over as patches ([`void/backports/`](void/backports)), nothing from T3 Code is copied into
this repository. Each build checks out T3 Code v0.1.16, applies those patches and then [`void/`](void) on top; every edit
names the exact place it changes, and a place that moved stops the build instead of shipping something half-done.

<details>
<summary><strong>What is where in this repository</strong></summary>

| Path | Purpose |
|---|---|
| `void/brand.json`, `void/apply-source.mjs`, `void/rename-texts.mjs` | name, update source and branding, every translation kept |
| `void/backports/`, `void/apply-backports.mjs`, `tools/t3-backport.mjs` | single fixes and features from newer T3 Code versions, as patches, and the tool that takes one over |
| `void/web/`, `void/add-texts.mjs`, `void/i18n/` | Void Code's own screens, built from T3 Code's UI parts, with their German |
| `void/apply-dist.mjs`, `void/host.mjs`, `void/extensions/` | the extension host, added after the build |
| `void/identity-source.mjs`, `void/names-source.mjs`, `void/desktop/`, `void/assets/installer/` | Void Code's own data folder, app identity, links and command, and the one-time move from `~/.t3` |
| `void/linux-source.mjs` | what is different on Linux: names, packages, links, helpers |
| `void/features/` | the extensions, one folder each; their `feature.json` also feeds the README's feature list |
| `void/whats-new.json`, `tools/whats-new.mjs` | what each version brings, for the app and the release notes |
| `void/tests/`, `tools/` | tests, local builds, icons, the README tour, the preview picture and the checks of the release workflow |
</details>

<details>
<summary><strong>Writing an extension</strong></summary>

An extension is a folder under `void/features/` with a `feature.json` and an `extension.mjs`. In the window it is a
normal part of the settings, with its switch and its guided setup on a page of its own, in the area where one looks for
it: used by an agent, it belongs to *Agents*; connecting the PC to something outside, to *Connections*; seen in the
conversation, to *Chat*. For the page:

- a line in [`void/settings-pages.mjs`](void/settings-pages.mjs) with its name, its symbol and the folder as `feature`,
  and one for the search;
- its tab in `VOID_AREAS` (`voidSettingsPlaces.ts`), the tab's name (`voidSettingsLabels.ts`) and its path
  (`EXTENSION_PAGES` in `extensions.logic.ts`), all in `void/web/apps/web/src/components/settings/void/`;
- a route next to the others, `void/web/apps/web/src/routes/_chat.settings.<page>.tsx`;
- the German of new texts in `void/i18n/de.json`.

A test stops the build while an extension has no page.

```json
{
  "extension": "extension.mjs",
  "port": 24861,
  "name": "…",
  "description": { "en": "…", "de": "…" },
  "license": { "name": "Void Code License", "url": "https://github.com/Vipex9999/void-code/blob/void/LICENSE" }
}
```

`extension.mjs` runs inside the app's own server and reports its checks and setup steps; the contract is at the top of
[`void/extensions/host.mjs`](void/extensions/host.mjs); `build` runs once on the copy that goes into the app. What an
extension shows in the window is part of Void Code's own screens (`void/web/`). An extension by someone else keeps its
own licence file in its folder, names that licence in `feature.json` and gets a line in [`NOTICE`](NOTICE); a test
stops the build if one of these is missing.

A `readme` block in `feature.json` puts the extension into this README:

```json
"readme": { "order": 30, "text": "What it does.", "points": ["**Lead.** Detail."],
            "media": [{ "src": "assets/it.webp", "alt": "What it shows.", "caption": "One line under it." }] }
```

Give it a tile and a symbol in [`tools/readme-tiles.mjs`](tools/readme-tiles.mjs), then run that and
`node tools/readme-features.mjs`; the build checks that both are up to date. The first three points stand open, the
rest unfolds. The tour at the top of
Features is recorded from the real app: the workflow **README tour** plays it on a clean Windows with invented
projects ([`tour-demo.mjs`](tools/lib/tour-demo.mjs)) and the real Claude Code, whose words come from a script; what it
shows is written down in [`tools/record-tour.mjs`](tools/record-tour.mjs). `media` (optional) shows a picture, a GIF or an
animated WebP of the extension under its points; Computer Use's is filmed by the workflow **Computer Use demo** with a
real Claude.

The films are cut in [`tools/video`](tools/video) (Remotion): a list of scenes with times, camera moves, highlights and
captions, see the top of [`Reel.jsx`](tools/video/src/Reel.jsx).
`node render.mjs Tour <artifact> ../../assets/tour.webp 1120 72` renders one and makes a small WebP of it
and an AVIF a quarter as big, which most browsers take. The
Telegram film needs no recording: `telegram-cards.mjs` lets Telegram Remote's own code write the cards for made-up
threads; the tour shows one of them too.
</details>

## License

Void Code © 2026 VpexZ. All rights reserved. Under the [Void Code License](LICENSE):

- **Use the app for free**, on as many devices as you like, privately and at work, from the
  [official releases](../../releases). One part has narrower terms: Token Optimizer is for noncommercial use, see below.
- **Read the code**, but do not copy it, change it, publish it, pass it on or build another product on it.
- **Suggest changes** as issues and pull requests. A fork on GitHub for a pull request is fine; what you submit may
  become part of Void Code.

<details>
<summary><strong>What is under which licence</strong></summary>

[`NOTICE`](NOTICE) has the rules in full:

- **Everything here** is Void Code's own work under the Void Code License, also in folders added later, except:
- **Parts by others**, which keep their own licence file in their folder. Today that is
  `void/features/token-optimizer` (with its copy of the plugin in `plugin/`), a modified work based on Token Optimizer
  by Alex Greenshpun under the [PolyForm Noncommercial License 1.0.0](void/features/token-optimizer/LICENSE), two
  unmodified libraries in `void/features/telegram/vendor` under their own licences, and `void/backports`, single fixes
  from newer versions of T3 Code as patches, by T3 Tools Inc. and contributors under the
  [MIT License](void/backports/LICENSE). The few patches there named `*-own` are Void Code's own work.
- **T3 Code** itself is not part of this repository. The app built from it contains T3 Code © 2026 T3 Tools Inc. under
  the [MIT License](LICENSE-T3-CODE).
</details>

No licence here covers names or logos. "Void Code" and its logo are VpexZ's. "T3 Code" and "T3 Connect" are marks of
T3 Tools, Inc. and are used here only to say what this project is based on.

## Credits

- [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. is the app Void Code is built on.
- [Token Optimizer](https://github.com/alexgreensh/token-optimizer) by Alex Greenshpun: Void Code ships its own frozen,
  modified copy of this Claude Code plugin. It saves the tokens in Claude threads and gives the bar its
  quality score and Clawd's pictures; the bar itself and its figures for the other models are Void Code's.
