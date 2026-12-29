import { describe, expect, it } from "vite-plus/test";

import {
  ago,
  asciiSlug,
  BOT_USERNAME_RE,
  botChatUrl,
  cleanFilePath,
  displayCode,
  extractToken,
  initialWizardStep,
  isNewWizardRequest,
  maskToken,
  minutesLeft,
  nearestVoiceSpeed,
  pairingPhase,
  parseVoiceStatus,
  setupChecklist,
  strangerSummary,
  suggestBotNames,
  telegramNeedsFastPoll,
  telegramStatus,
  tokenProblem,
  validTime,
  voiceOptions,
  voiceOptionValue,
  wizardKind,
  type TelegramState,
} from "./telegram.logic";

// Made-up tokens, joined at run time so no token-shaped string sits in the source (secret scanners flag those).
const TOKEN = ["123456789", "AAH4kQ2x9_rT7mZpLw3vN8bC1dE5fG6hJ0k"].join(":");
const OTHER = ["987654321", "BBH4kQ2x9_rT7mZpLw3vN8bC1dE5fG6hJ0k"].join(":");

const state = (over: Partial<TelegramState> = {}): TelegramState => ({
  ok: true,
  platform: "win32",
  role: "active",
  polling: true,
  enabled: true,
  configured: true,
  token: "123456789:••••",
  secretsError: null,
  bot: { id: 123456789, username: "home_voidcode_k7_bot", name: "Void Code · HOME" },
  connection: { state: "connected", lastContactAt: 1_000 },
  owner: { name: "Ada", username: "ada", pairedAt: 500, via: "link" },
  pairing: { session: null, foreign: [], pausedUntil: null },
  t3: { state: "ready" },
  openRequests: 0,
  locked: false,
  settings: {
    mode: "away",
    detail: "summary",
    doneMode: "involved",
    quiet: { enabled: true, from: "22:00", to: "07:00", approvalsLoud: false },
    lang: null,
    view: "flat",
    mutedUntil: null,
    keepAwake: true,
    alwaysAsk: false,
  },
  pcName: "HOME",
  botName: "Void Code · HOME",
  botSetup: { at: 1, steps: { commands: "ok", name: "ok" }, ok: true },
  wizard: null,
  strangers: [],
  ...over,
});

describe("telegramStatus", () => {
  const on = { switchOn: true, unreachable: false };

  it("says connected with the green dot and offers the test only when the switch is on and paired", () => {
    expect(telegramStatus(state(), on)).toEqual({
      kind: "connected",
      shape: "dot",
      action: "test",
      since: null,
    });
    expect(telegramStatus(state(), { switchOn: false, unreachable: false }).kind).toBe("off");
  });

  it("walks the setup in order: token first, then pairing", () => {
    expect(
      telegramStatus(state({ configured: false, connection: { state: "not_set_up" } }), on),
    ).toMatchObject({ kind: "not_set_up", shape: "ring", action: "setup" });
    expect(
      telegramStatus(state({ owner: null, connection: { state: "pairing" } }), on),
    ).toMatchObject({ kind: "not_paired", action: "pair" });
    // Not set up wins over the switch: an "off" ring would hide that something is missing.
    expect(
      telegramStatus(state({ configured: false, connection: { state: "not_set_up" } }), {
        switchOn: false,
        unreachable: false,
      }).kind,
    ).toBe("not_set_up");
  });

  it("gives every trouble its own shape, never colour alone, and keeps when it began", () => {
    expect(telegramStatus(state({ connection: { state: "offline", since: 42 } }), on)).toEqual({
      kind: "offline",
      shape: "triangle",
      action: "retry",
      since: 42,
    });
    expect(
      telegramStatus(state({ connection: { state: "conflict", since: 7, reason: "webhook" } }), on),
    ).toEqual({ kind: "conflict", shape: "cross", action: "checklist", since: 7 });
    expect(telegramStatus(state({ connection: { state: "unauthorized" } }), on)).toMatchObject({
      shape: "cross",
      action: "replace_token",
    });
    expect(telegramStatus(state({ connection: { state: "blocked" } }), on)).toMatchObject({
      shape: "cross",
      action: "blocked_help",
    });
    expect(telegramStatus(state({ connection: { state: "bot_mismatch" } }), on).action).toBe(
      "replace_token",
    );
  });

  it("says before anything else that a Linux computer has no keyring, or a locked one", () => {
    for (const kind of ["no_keyring", "keyring_locked"] as const) {
      const waits = state({ configured: false, owner: null, connection: { state: kind } });
      for (const switchOn of [true, false])
        expect(telegramStatus(waits, { switchOn, unreachable: false })).toEqual({
          kind,
          shape: "triangle",
          action: "retry",
          since: null,
        });
      expect(tokenProblem(kind)).toBe(kind);
    }
  });

  it("names this PC's situations before anything else: standby, test copy, unreadable token", () => {
    expect(telegramStatus(state({ connection: { state: "standby" } }), on).kind).toBe("standby");
    expect(telegramStatus(state({ connection: { state: "test_copy" } }), on).kind).toBe(
      "test_copy",
    );
    expect(
      telegramStatus(
        state({ secretsError: "decrypt_failed", connection: { state: "secret_error" } }),
        on,
      ),
    ).toMatchObject({ kind: "secret_error", action: "replace_token" });
  });

  it("shows a spinner while the service starts and a cross when it does not answer", () => {
    expect(telegramStatus(null, on).shape).toBe("spinner");
    expect(telegramStatus(null, { switchOn: true, unreachable: true })).toMatchObject({
      kind: "unreachable",
      shape: "cross",
    });
    expect(telegramStatus(state({ connection: { state: "off" } }), on).kind).toBe("connecting");
  });
});

describe("extractToken", () => {
  it("takes a bare token and the token inside BotFather's whole message", () => {
    expect(extractToken(`  ${TOKEN}\n`)).toEqual({
      kind: "token",
      token: TOKEN,
      botId: "123456789",
    });
    const message = `Done! Congratulations on your new bot. You will find it at t.me/home_voidcode_k7_bot.\n\nUse this token to access the HTTP API:\n${TOKEN}\nKeep your token secure and store it safely.`;
    expect(extractToken(message)).toMatchObject({ kind: "token", token: TOKEN });
  });

  it("refuses to guess between two tokens but accepts the same one twice", () => {
    expect(extractToken(`${TOKEN} and ${OTHER}`).kind).toBe("several");
    expect(extractToken(`${TOKEN}\n${TOKEN}`)).toMatchObject({ kind: "token", token: TOKEN });
  });

  it("ignores token look-alikes glued to other text, short secrets and empty input", () => {
    expect(extractToken("").kind).toBe("empty");
    expect(extractToken("   ").kind).toBe("empty");
    expect(extractToken("123:short").kind).toBe("none");
    expect(extractToken(`x${TOKEN}`).kind).toBe("none");
    expect(extractToken(`${TOKEN}=`).kind).toBe("token"); // "=" ends a token in .env-style text
    expect(extractToken(`https://api.telegram.org/bot${TOKEN}/getMe`).kind).toBe("none");
    expect(extractToken("a".repeat(70_000)).kind).toBe("too_long");
  });

  it('finds a token glued to BotFather\'s "API:" and calls a cut-off token partial', () => {
    expect(
      extractToken(`Use this token to access the HTTP API:${TOKEN} Keep your token secure`),
    ).toMatchObject({
      kind: "token",
      token: TOKEN,
    });
    expect(extractToken(TOKEN.slice(0, 25)).kind).toBe("partial");
    expect(extractToken(TOKEN.slice(TOKEN.indexOf(":") + 1)).kind).toBe("partial");
    expect(extractToken("hello world").kind).toBe("none");
  });

  it("masks a token down to the bot's number", () => {
    expect(maskToken(TOKEN)).toBe("123456789:••••");
    expect(maskToken("nonsense")).toBe("••••");
  });
});

describe("tokenProblem and cleanFilePath", () => {
  it("maps the service's errors to what the user can do", () => {
    expect(tokenProblem("invalid")).toBe("invalid");
    expect(tokenProblem("ambiguous_token")).toBe("several");
    expect(tokenProblem("too_large")).toBe("file_too_large");
    expect(tokenProblem("standby")).toBe("busy");
    expect(tokenProblem("unreachable")).toBe("unreachable");
    expect(tokenProblem("something new")).toBe("service");
    expect(tokenProblem(undefined)).toBe("service");
  });

  it("accepts Windows' quoted 'Copy as path' and refuses relative paths", () => {
    expect(cleanFilePath('"C:\\Users\\Ada\\bot\\telegram.local.json"')).toBe(
      "C:\\Users\\Ada\\bot\\telegram.local.json",
    );
    expect(cleanFilePath("  D:/bots/.env  ")).toBe("D:/bots/.env");
    expect(cleanFilePath("\\\\server\\share\\bot.json")).toBe("\\\\server\\share\\bot.json");
    expect(cleanFilePath("telegram.local.json")).toBeNull();
    expect(cleanFilePath('""')).toBeNull();
    expect(cleanFilePath("C:\\a\nb")).toBeNull();
  });
});

describe("suggestBotNames", () => {
  it("builds a valid Telegram username from the PC name with a 2-character suffix", () => {
    const values = [0, 0.5];
    let i = 0;
    const s = suggestBotNames("DESKTOP-Kühl 7", () => values[i++ % values.length] ?? 0);
    expect(s.name).toBe("Void Code · DESKTOP-Kühl 7");
    // "Kühl" is spelled "kuehl"; the base is cut to 10 characters; 0 → "a", 0.5 → "s" (half the alphabet).
    expect(s.username).toBe("desktop_ku_voidcode_as_bot");
    expect(BOT_USERNAME_RE.test(s.username)).toBe(true);
    expect(s.username.length).toBeLessThanOrEqual(32);
  });

  it("gives another suffix for another random value and copes with names without Latin letters", () => {
    const a = suggestBotNames("PC", () => 0).username;
    const b = suggestBotNames("PC", () => 0.99).username;
    expect(a).not.toBe(b);
    const odd = suggestBotNames("パソコン", () => 0.3);
    expect(odd.username.startsWith("my_voidcode_")).toBe(true);
    expect(BOT_USERNAME_RE.test(odd.username)).toBe(true);
    expect(suggestBotNames("", () => 0).name).toBe("Void Code · PC");
    expect(BOT_USERNAME_RE.test(suggestBotNames("123-Server", () => 0).username)).toBe(true);
  });

  it("prefers the Windows user name when one is known", () => {
    expect(suggestBotNames("PC", () => 0, "Jörg").username).toBe("joerg_voidcode_aa_bot");
    expect(asciiSlug("__Ünïcödé  Name__", 20)).toBe("uenicoede_name");
  });
});

describe("pairingPhase", () => {
  const now = 10_000;
  const pairing = (session: NonNullable<TelegramState["pairing"]>["session"]) =>
    state({ owner: null, pairing: { session, foreign: [], pausedUntil: null } });

  it("waits, then asks 'is that you?' with the candidate", () => {
    expect(
      pairingPhase(
        pairing({ kind: "link", state: "waiting", expiresAt: now + 60_000, candidate: null }),
        null,
        now,
      ),
    ).toEqual({ kind: "waiting", expiresAt: now + 60_000 });
    const candidate = { fromId: 7, name: "Ada", username: "ada", via: "link" };
    expect(
      pairingPhase(
        pairing({ kind: "link", state: "confirming", expiresAt: now + 5, candidate }),
        null,
        now,
      ),
    ).toEqual({ kind: "confirming", candidate, expiresAt: now + 5 });
  });

  it("treats a window past its time as expired even before the service says so", () => {
    expect(
      pairingPhase(
        pairing({ kind: "link", state: "waiting", expiresAt: now, candidate: null }),
        null,
        now,
      ).kind,
    ).toBe("expired");
    expect(pairingPhase(pairing(null), null, now).kind).toBe("idle");
  });

  it("re-pairing is done only when the owner's pairedAt changed, not because an old owner exists", () => {
    const old = state({ owner: { name: "Ada", username: "ada", pairedAt: 500, via: "link" } });
    expect(pairingPhase(old, 500, now).kind).toBe("idle");
    const renewed = state({ owner: { name: "Ada", username: "ada", pairedAt: 900, via: "link" } });
    expect(pairingPhase(renewed, 500, now).kind).toBe("paired");
    expect(pairingPhase(old, null, now).kind).toBe("paired");
  });

  it("an import waits for the tap in the existing chat", () => {
    expect(
      pairingPhase(
        pairing({ kind: "import", state: "waiting", expiresAt: now + 1000, candidate: null }),
        null,
        now,
      ),
    ).toEqual({ kind: "import_waiting", expiresAt: now + 1000 });
  });
});

describe("small helpers", () => {
  it("counts minutes up so the last minute still says 1", () => {
    expect(minutesLeft(60_001, 0)).toBe(2);
    expect(minutesLeft(60_000, 0)).toBe(1);
    expect(minutesLeft(1, 0)).toBe(1);
    expect(minutesLeft(0, 5)).toBe(0);
  });

  it("formats codes, times, ages and bot links", () => {
    expect(displayCode("kq7m4pxh")).toBe("KQ7M-4PXH");
    expect(displayCode("KQ7M-4PXH")).toBe("KQ7M-4PXH");
    expect(validTime("7:05")).toBe("07:05");
    expect(validTime("24:00")).toBeNull();
    expect(validTime("12:60")).toBeNull();
    expect(validTime("")).toBeNull();
    expect(ago(1_000, 4_000)).toEqual({ value: 3, unit: "s" });
    expect(ago(0, 3_600_000)).toEqual({ value: 1, unit: "h" });
    expect(ago(null, 1)).toBeNull();
    expect(botChatUrl("@home_voidcode_k7_bot")).toBe("https://t.me/home_voidcode_k7_bot");
    expect(botChatUrl("javascript:alert(1)")).toBeNull();
    expect(botChatUrl(null)).toBeNull();
  });

  it("sums strangers from both sources without counting one person twice", () => {
    const summary = strangerSummary(
      [
        { from_id: 1, username: "eve", count: 2, last_at: 1 },
        { from_id: 2, username: null, count: 1, last_at: 2 },
      ],
      [
        { fromId: 1, failures: 3, lastAt: 1, lockedUntil: null },
        { fromId: 3, failures: 1, lastAt: 1, lockedUntil: null },
      ],
    );
    expect(summary).toEqual({ attempts: 5, people: 3, names: ["@eve"] });
    expect(strangerSummary(null, undefined)).toEqual({ attempts: 0, people: 0, names: [] });
  });

  it("opens the wizard where something is missing, or where it was asked to", () => {
    expect(initialWizardStep(state({ configured: false }), "setup")).toBe(0);
    expect(initialWizardStep(state({ owner: null }), "setup")).toBe(1);
    expect(initialWizardStep(state(), "setup")).toBe(2);
    expect(initialWizardStep(state(), "token")).toBe(0);
    expect(initialWizardStep(state(), "repair")).toBe(1);
    expect(wizardKind("import")).toBe("import");
    expect(wizardKind("anything")).toBe("setup");
  });

  it("opens only wizard requests made after the page opened and not handled yet", () => {
    expect(isNewWizardRequest(null, 0, 0)).toBe(false);
    expect(isNewWizardRequest({ kind: "import", at: 100 }, 0, 50)).toBe(true);
    expect(isNewWizardRequest({ kind: "import", at: 100 }, 100, 50)).toBe(false);
    expect(isNewWizardRequest({ kind: "import", at: 40 }, 0, 50)).toBe(false);
  });

  it("asks the service often only while something is about to change", () => {
    expect(telegramNeedsFastPoll(state(), false)).toBe(false);
    expect(telegramNeedsFastPoll(state(), true)).toBe(true);
    expect(telegramNeedsFastPoll(state({ connection: { state: "connecting" } }), false)).toBe(true);
    expect(telegramNeedsFastPoll(null, false)).toBe(false);
  });
});

describe("setupChecklist", () => {
  it("reports only what the service reported, with failed bot steps named", () => {
    const list = setupChecklist(
      state({
        botSetup: { at: 1, steps: { commands: "ok", name: "failed:flood" }, ok: false },
        t3: { state: "connecting" },
        connection: { state: "connecting" },
      }),
    );
    expect(list.map((item) => [item.id, item.state])).toEqual([
      ["bot", "failed"],
      ["threads", "working"],
      ["agents", "later"],
      ["welcome", "working"],
    ]);
    expect(list[0]?.failed).toEqual(["name"]);
    expect(setupChecklist(state()).map((item) => item.state)).toEqual(["ok", "ok", "later", "ok"]);
    expect(setupChecklist(state({ botSetup: null, owner: null }))[0]?.state).toBe("working");
    expect(setupChecklist(state({ t3: { state: "no-access" } }))[1]?.state).toBe("failed");
  });
});

describe("voice messages", () => {
  const body = {
    ok: true,
    listen: { state: "ready", model: "handy-computer/parakeet-ultra-gguf" },
    system: {
      supported: true,
      voices: [
        { name: "Microsoft Katja", lang: "de-DE" },
        { name: "Microsoft Stefan", lang: "de-DE" },
        { name: "Microsoft Zira Desktop", lang: "en-US" },
        { lang: "x" },
      ],
    },
    t3: {
      models: [
        {
          id: "kokoro",
          name: "Kokoro",
          voices: ["af_heart"],
          voiceNames: { af_heart: "Heart" },
          languages: ["en"],
          installed: true,
        },
        {
          id: "supertonic-3",
          name: "Supertonic 3",
          voices: ["F1"],
          languages: ["de", "en"],
          installed: false,
        },
        {
          id: "qwen3-tts",
          name: "Qwen3-TTS",
          voices: ["Serena", "Ryan"],
          languages: ["de", "en"],
          installed: true,
        },
      ],
    },
  };
  const none = { voiceName: "", voiceModel: "" };

  it("reads the service's status defensively", () => {
    const status = parseVoiceStatus(body);
    expect(status?.listen).toBe("ready");
    expect(status?.listenModel).toBe("handy-computer/parakeet-ultra-gguf");
    expect(status?.systemVoices.map((voice) => voice.name)).toEqual([
      "Microsoft Katja",
      "Microsoft Stefan",
      "Microsoft Zira Desktop",
    ]);
    expect(status?.models.map((model) => [model.id, model.installed])).toEqual([
      ["kokoro", true],
      ["supertonic-3", false],
      ["qwen3-tts", true],
    ]);
    expect(parseVoiceStatus({ ok: false, error: "not_found" })).toBeNull();
    expect(parseVoiceStatus(null)).toBeNull();
    expect(parseVoiceStatus({ ok: true, listen: { state: "weird" } })?.listen).toBe("failed");
    expect(parseVoiceStatus({ ok: true })?.models).toEqual([]);
  });

  it("offers the voices of the bot's language, the chosen one always", () => {
    const status = parseVoiceStatus(body);
    expect(voiceOptions(status, "system", "de", none).map((option) => option.label)).toEqual([
      "Katja",
      "Stefan",
    ]);
    expect(voiceOptions(status, "system", "en", none).map((option) => option.label)).toEqual([
      "Zira Desktop",
    ]);
    // A voice chosen earlier stays visible, even in the other language.
    expect(
      voiceOptions(status, "system", "en", { voiceName: "Microsoft Katja", voiceModel: "" }).map(
        (option) => option.label,
      ),
    ).toEqual(["Katja", "Zira Desktop"]);
    // T3: installed models that speak the language, one entry per voice; Kokoro has no German.
    expect(voiceOptions(status, "t3", "de", none).map((option) => option.label)).toEqual([
      "Qwen3-TTS · Serena",
      "Qwen3-TTS · Ryan",
    ]);
    expect(voiceOptions(status, "t3", "en", none).map((option) => option.label)).toEqual([
      "Kokoro · Heart",
      "Qwen3-TTS · Serena",
      "Qwen3-TTS · Ryan",
    ]);
    const ryan = voiceOptions(status, "t3", "de", none)[1];
    expect([ryan?.voiceModel, ryan?.voiceName]).toEqual(["qwen3-tts", "Ryan"]);
    expect(voiceOptionValue("t3", "Ryan", "qwen3-tts")).toBe(ryan?.value);
    expect(voiceOptionValue("system", "", "qwen3-tts")).toBe("");
    expect(voiceOptions(null, "t3", "de", none)).toEqual([]);
  });

  it("speeds snap to the offered ones; the default is the middle one", () => {
    expect(nearestVoiceSpeed(undefined)).toBe(1.1);
    expect(nearestVoiceSpeed(0.75)).toBe(0.95);
    expect(nearestVoiceSpeed(1.5)).toBe(1.3);
    expect(nearestVoiceSpeed(1)).toBe(0.95);
    expect(nearestVoiceSpeed(1.2)).toBe(1.1);
  });
});
