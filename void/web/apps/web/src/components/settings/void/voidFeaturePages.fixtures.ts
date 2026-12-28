// Invented answers of the extension host and the Telegram service for voidFeaturePages.browser.test.tsx: what the two
// report on a computer where everything is set up. A test changes the part it is about.
import { stubGlobal } from "../../../../test/render";
import type { ExtensionPageId, ExtensionView } from "./extensions.logic";
import type { TelegramState } from "./telegram.logic";

const ME = { name: "VpexZ" };
const nothingRuns = { loadError: null, checkedAt: 1, checking: false, operation: null } as const;

export const FEATURES: Readonly<Record<ExtensionPageId, ExtensionView>> = {
  "computer-use": {
    ...nothingRuns,
    id: "computer-use",
    builtIn: true,
    icon: "mouse-pointer",
    name: "Computer Use",
    summary: {
      en: "Agents see your screen and use the apps you approve. A gold frame shows that they are in control, and Esc stops them at once.",
      de: "Agenten sehen deinen Bildschirm und bedienen Apps, die du freigibst. Ein goldener Rahmen zeigt, dass gesteuert wird, und Esc stoppt sofort.",
    },
    description: {
      en: "Lets threads see your screen and use apps with the real mouse and keyboard.",
      de: "Lässt Threads deinen Bildschirm sehen und Apps mit echter Maus und Tastatur bedienen.",
    },
    author: ME,
    license: { name: "Void Code License" },
    homepage: "https://example.com/void-code",
    version: "1.0.0",
    enabled: true,
    ready: true,
    checks: [
      {
        id: "engine",
        title: { en: "Helper program", de: "Hilfsprogramm" },
        required: true,
        state: "ok",
      },
      { id: "claude", title: { en: "Claude", de: "Claude" }, required: true, state: "ok" },
    ],
    options: [
      {
        id: "compactWindow",
        label: { en: "Keep the chat in view", de: "Chat im Blick behalten" },
        description: {
          en: "While a thread controls the computer, Void Code shrinks to a small window at the edge of the screen instead of hiding, so you can follow along. It is left out of the screenshots.",
          de: "Während ein Thread den Computer steuert, wird Void Code zu einem kleinen Fenster am Bildschirmrand, statt ausgeblendet zu werden, damit du mitlesen kannst. In den Screenshots ist es nicht zu sehen.",
        },
        value: true,
      },
      {
        id: "showWhenSharing",
        label: { en: "Show when sharing the screen", de: "Beim Bildschirm teilen sichtbar" },
        description: {
          en: "The gold frame and the small chat window show up when you share or record the screen (Discord, Teams, OBS). The agent then sees them in its screenshots too and is told to leave them alone.",
          de: "Der goldene Rahmen und das kleine Chatfenster sind zu sehen, wenn du den Bildschirm teilst oder aufnimmst (Discord, Teams, OBS). Der Agent sieht sie dann auch in seinen Screenshots und weiß, dass er sie ignorieren soll.",
        },
        value: false,
      },
    ],
    actions: [
      {
        id: "remove",
        label: { en: "Remove", de: "Entfernen" },
        title: { en: "Remove from all agents", de: "Aus allen Agenten entfernen" },
        description: {
          en: "You can set it up again at any time.",
          de: "Du kannst es jederzeit neu einrichten.",
        },
        kind: "danger",
        confirm: null,
        placement: "row",
      },
    ],
  },
  telegram: {
    ...nothingRuns,
    id: "telegram",
    builtIn: true,
    icon: "send",
    panel: "telegram",
    name: "Telegram Remote",
    summary: {
      en: "Follow and answer your threads from the phone.",
      de: "Threads vom Handy verfolgen und beantworten.",
    },
    description: {
      en: "Your threads reach you on Telegram when you are away from the PC. Everything runs on this PC with your own bot.",
      de: "Deine Threads erreichen dich auf Telegram, wenn du nicht am PC bist. Alles läuft auf diesem PC mit deinem eigenen Bot.",
    },
    author: ME,
    license: { name: "Void Code License" },
    homepage: "https://example.com/void-code",
    version: "1.0.0",
    enabled: true,
    ready: true,
    checks: [
      { id: "token", title: { en: "Your bot", de: "Dein Bot" }, required: true, state: "ok" },
      {
        id: "paired",
        title: { en: "Paired with your Telegram", de: "Mit deinem Telegram gekoppelt" },
        required: true,
        state: "ok",
      },
    ],
    // The panel shows both of these itself.
    options: [
      { id: "keepAwake", label: { en: "Keep awake" }, description: null, value: true },
      { id: "quietHours", label: { en: "Quiet hours" }, description: null, value: true },
    ],
    actions: [
      {
        id: "setup-bot",
        label: { en: "Set up the bot again" },
        kind: "secondary",
        confirm: null,
        placement: "row",
      },
    ],
  },
  "cloud-sync": {
    ...nothingRuns,
    id: "cloud-sync",
    builtIn: true,
    icon: "cloud",
    panel: "cloud-sync",
    name: "Cloud Sync",
    summary: {
      en: "Your threads on several PCs. They lie encrypted in your own cloud, and you go on where you left off.",
      de: "Deine Threads auf mehreren PCs. Sie liegen verschlüsselt in deiner eigenen Cloud, und du machst dort weiter, wo du aufgehört hast.",
    },
    description: {
      en: "Takes your threads from one PC to the other, through a cloud of your own: a folder of OneDrive, Google Drive or Dropbox, a Nextcloud or another server. Everything is encrypted on this PC before it leaves, with a password only you know. Nothing goes through a server of Void Code.",
      de: "Bringt deine Threads von einem PC auf den anderen, über deine eigene Cloud: einen Ordner von OneDrive, Google Drive oder Dropbox, eine Nextcloud oder einen anderen Server. Alles wird schon auf diesem PC verschlüsselt, mit einem Passwort, das nur du kennst. Nichts geht über einen Server von Void Code.",
    },
    author: ME,
    license: { name: "Void Code License" },
    homepage: "https://example.com/void-code",
    version: "1.0.0",
    enabled: true,
    ready: true,
    checks: [
      { id: "cloud", title: { en: "Your cloud", de: "Deine Cloud" }, required: false, state: "ok" },
    ],
    options: [],
    actions: [],
  },
  "token-optimizer": {
    ...nothingRuns,
    id: "token-optimizer",
    icon: "gauge",
    name: "Token Optimizer",
    summary: {
      en: "A figure per model with context, cache and limits; saves tokens in Claude.",
      de: "Figur je Modell mit Kontext, Cache und Limits, spart Tokens in Claude.",
    },
    description: {
      en: "A bar on the edge of the prompt with a figure for the model.",
      de: "Eine Leiste auf der Kante des Eingabefelds mit einer Figur für das Modell.",
    },
    author: { name: "Alex Greenshpun" },
    license: { name: "PolyForm Noncommercial 1.0.0" },
    homepage: "https://example.com/token-optimizer",
    version: "5.11.71",
    enabled: true,
    ready: true,
    checks: [
      { id: "plugin", title: { en: "In Claude", de: "In Claude" }, required: true, state: "ok" },
    ],
    options: [
      {
        id: "limitsSource",
        label: { en: "Limits in the usage views", de: "Limits in den Nutzungsansichten" },
        description: {
          en: "Adds Void Code as a usage source.",
          de: "Trägt Void Code als Nutzungsquelle ein.",
        },
        value: true,
      },
    ],
    actions: [
      {
        id: "remove-plugin",
        label: { en: "Remove", de: "Entfernen" },
        title: { en: "Remove from Claude", de: "Aus Claude entfernen" },
        description: {
          en: "Its history stays on this computer, and the bar keeps working.",
          de: "Sein Verlauf bleibt auf diesem Computer, und die Leiste läuft weiter.",
        },
        kind: "danger",
        confirm: null,
        placement: "row",
      },
    ],
  },
};

export const TELEGRAM: TelegramState = {
  ok: true,
  platform: "win32",
  role: "active",
  polling: true,
  enabled: true,
  configured: true,
  token: "123456:••••",
  secretsError: null,
  bot: { id: 123456, username: "my_void_bot", name: "Void Code" },
  connection: { state: "connected", lastContactAt: Date.now() - 5_000 },
  owner: { name: null, username: "sam", pairedAt: Date.UTC(2026, 11, 1, 12), via: null },
  pairing: null,
  t3: { state: "ready" },
  openRequests: 0,
  locked: false,
  settings: {
    mode: "away",
    detail: "summary",
    doneMode: "involved",
    quiet: { enabled: true, from: "22:00", to: "07:00", approvalsLoud: true },
    lang: null,
    uiLang: "en",
    view: "flat",
    imageCards: true,
    liveCards: true,
    voiceIn: true,
    voiceEcho: false,
    voiceReplies: "voice",
    voiceEngine: "system",
    voiceName: "",
    voiceModel: "",
    voiceSpeed: 1.1,
    mutedUntil: null,
    keepAwake: true,
    alwaysAsk: false,
  },
  topics: { enabled: true, active: true },
  pcName: "PC",
  botName: "Void Code · PC",
  botSetup: null,
  wizard: null,
  strangers: [],
};

/** Both services as a test has set them up, and what the page sent to them. */
export function fakeServices(
  features: Readonly<Record<string, ExtensionView>> = FEATURES,
  telegram: TelegramState = TELEGRAM,
) {
  const now = { features: { ...features }, telegram };
  const sent: { readonly path: string; readonly body: unknown }[] = [];
  const before = globalThis.fetch;
  const network = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin === location.origin) return before(input, init);
    const path = url.pathname.replace(/^\/v1\//, "");
    if (init?.method === "POST") {
      sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
      return Response.json(
        path === "telegram/voice/status" ? { ok: true, listen: { state: "ready" } } : { ok: true },
      );
    }
    if (path === "extensions")
      return Response.json({ ok: true, extensions: Object.values(now.features) });
    if (path === "telegram/state") return Response.json(now.telegram);
    throw new TypeError("Failed to fetch");
  });
  return { now, sent, [Symbol.dispose]: () => network[Symbol.dispose]() };
}
