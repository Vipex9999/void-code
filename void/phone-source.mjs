// Void Code's phone app: every anchor in T3 Code's apps/mobile, called once by apply-source.mjs. The phone app is built
// from the same patched checkout as the PC app, so a fix reaches both.
//
// The app never passes itself off as T3 Code's: own name, own package, own links, own pictures, nothing loaded from T3's
// update server, no crash reports to T3. tools/check-phone-apk.mjs proves that on the finished file.
//
// Our own phone files lie under void/phone with the path they get in the checkout (not under void/web: its texts belong to
// the PC app's catalogs). Texts are renamed by rename-phone-texts.mjs, with German for ours from void/i18n/de-phone.json.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const M = 'apps/mobile'

/** The two apps this source builds. VOID_PHONE_BUILD picks one; whoever forgets it gets the test app, never the real one. */
export const PHONE_APPS = {
  test: { name: 'Void Code Test', id: 'dev.vpex.voidcode.mobile.test' },
  // Fixed for good: Android ties updates to it.
  release: { name: 'Void Code', id: 'dev.vpex.voidcode.mobile' },
}

/** Android's version number, which must grow with every release: 0.1.16-void.10 is 1161000. */
export function versionCode(version) {
  const parts = /^(\d+)\.(\d+)\.(\d+)-void\.(\d+)$/.exec(version)?.slice(1).map(Number)
  if (!parts) throw new Error(`Not a Void Code version: ${version}`)
  const [major, minor, patch, build] = parts
  if (major > 20 || minor > 99 || patch > 99 || build > 99) throw new Error(`${version} no longer fits Android's version number`)
  return major * 100_000_000 + minor * 1_000_000 + patch * 10_000 + build * 100
}

/** T3 Code's pictures and what stands there instead (void/assets/phone, drawn by tools/make-phone-icons.py). */
const PICTURES = {
  'android-icon-foreground.png': 'assets/android-icon-foreground.png',
  'android-icon-mark.png': 'assets/android-icon-mark.png',
  'android-notification-icon.png': 'assets/android-notification-icon.png',
  'welcome-mark.png': 'assets/welcome-motion/mark.png',
  'welcome-horizon.jpg': 'assets/welcome-motion/horizon.jpg',
  'welcome-orbits.png': 'assets/welcome-motion/orbits.png',
  'welcome-light.png': 'assets/welcome-motion/light.png',
  'welcome-trail.png': 'assets/welcome-motion/trail.png',
  'welcome-spark.png': 'assets/welcome-motion/spark.png',
}

/** Files of T3 Code that ours replace as a whole; every other file under void/phone must be new. */
export const REPLACED = [
  `${M}/src/components/T3Wordmark.tsx`,
  `${M}/src/features/settings/SettingsLegalRouteScreen.tsx`,
  `${M}/app.config.test.ts`,
]

export function applyPhone({ edit, editAll, edits, missing, touched, root, probe }) {
  identity(edit, editAll)
  links(edit, editAll)
  names(edit, editAll)
  privacy(edit)
  pairing(edit)
  updates(edit)
  files({ edits, missing, touched, root, probe })
}

/** app.config.ts: what the finished app is called and what it may load. */
function identity(edit, editAll) {
  const config = `${M}/app.config.ts`
  const own = (suffix, name, scheme, id) => [
    `    appName: "T3 Code${name}",\n    scheme: "t3code${suffix}",\n    iosBundleIdentifier: "com.t3tools.t3code${id}",\n    androidPackage: "com.t3tools.t3code${id}",\n`,
    suffix
      ? `    appName: "Void Code${name}",\n    scheme: "voidcode${suffix}",\n    iosBundleIdentifier: "${PHONE_APPS.release.id}${id}",\n    androidPackage: "${PHONE_APPS.release.id}${id}",\n`
      : '    appName: VOID_APP.name,\n    scheme: "voidcode",\n    iosBundleIdentifier: VOID_APP.id,\n    androidPackage: VOID_APP.id,\n',
  ]
  edit(config,
    ['type AppVariant = "development" | "preview" | "production";\n',
      `type AppVariant = "development" | "preview" | "production";\n
// Void Code: one source, two apps. The test app has its own name and package, so it lies beside the real one.
const VOID_APPS = ${JSON.stringify(PHONE_APPS, null, 2).replace(/"(\w+)":/g, '$1:').replace(/"\n/g, '",\n').replace(/\}\n/g, '},\n')} as const;
const VOID_BUILD: string = process.env.VOID_PHONE_BUILD ?? "test";
if (VOID_BUILD !== "test" && VOID_BUILD !== "release") {
  throw new Error("VOID_PHONE_BUILD must be test or release.");
}
const VOID_APP = VOID_BUILD === "release" ? VOID_APPS.release : VOID_APPS.test;
`],
    // Only the update server's rule used it, and nothing is loaded after the installation.
    ['const runtimeVersionPolicy =\n  process.env.MOBILE_VERSION_POLICY ??\n  (APP_VARIANT === "development" ? "appVersion" : "fingerprint");\n\n', '\n'],
    // T3 Code sends crash reports through its relay. Ours stay on the phone (Settings → Diagnostics).
    ['const observeEndpointUrl = repoEnv.T3CODE_RELAY_URL?.trim()\n  ? new URL("/v1/mobile/observe", repoEnv.T3CODE_RELAY_URL.trim()).toString()\n  : "https://observe.invalid";',
      'const observeEndpointUrl = "https://observe.invalid";'],
    own('-dev', ' Dev', 'voidcode-dev', '.dev'),
    own('-preview', ' Preview', 'voidcode-preview', '.preview'),
    own('', '', 'voidcode', ''),
    // The tile is black, so the ground behind it is light.
    ['  androidAdaptiveBackgroundColor: "#000000",', '  androidAdaptiveBackgroundColor: "#F4F4F5",'],
    // A second link for the developer's build of the app, which this never is.
    ['  plugins: [\n    "expo-asset",\n', '  plugins: [\n    ["expo-dev-client", { addGeneratedScheme: false }],\n    "expo-asset",\n'],
    // T3's web links belong to T3's app.
    ['// Copied thread links open the app. app.t3.codes/.well-known lists every variant\'s identifiers.\nconst HOSTED_APP_HOST = "app.t3.codes";\n', ''],
    ['    intentFilters: [\n      {\n        action: "VIEW",\n        autoVerify: true,\n        data: [{ scheme: "https", host: HOSTED_APP_HOST, pathPrefix: "/threads/" }],\n        category: ["BROWSABLE", "DEFAULT"],\n      },\n    ],\n', ''],
    ['    // Avoid Personal Team fallback: it cannot sign App Groups, Apple sign-in or push entitlements.\n    appleTeamId: "ARK85ZXQ4Z",\n    associatedDomains: [\n      `applinks:${variant.relyingParty}`,\n      `webcredentials:${variant.relyingParty}`,\n      `applinks:${HOSTED_APP_HOST}`,\n    ],\n', ''],
    ['  slug: "t3-code",', '  slug: "void-code",'],
    ['  version: repoEnv.T3CODE_MOBILE_VERSION ?? "2.5.0",\n  runtimeVersion: {\n    // Skip costly fingerprinting on dev launches; preview and production OTAs require matching native projects.\n    policy: runtimeVersionPolicy,\n  },\n',
      '  // The PC app\'s version, so both of a release carry one number.\n  version: repoEnv.T3CODE_MOBILE_VERSION ?? "0.0.0",\n'],
    ['    enabled: repoEnv.T3CODE_MOBILE_UPDATES_ENABLED !== "0",\n    url: "https://u.expo.dev/d763fcb8-d37c-41ea-a773-b54a0ab4a454",\n    checkAutomatically: "ON_LOAD",\n    fallbackToCacheTimeout: 0,\n',
      '    // An app that loads code later would no longer be the one that was checked and signed.\n    enabled: false,\n    checkAutomatically: "NEVER",\n'],
    ['    package: variant.androidPackage,\n', '    package: variant.androidPackage,\n    versionCode: Number(process.env.VOID_PHONE_VERSION_CODE ?? 1),\n'],
    ['    appVariant: APP_VARIANT,\n', '    appVariant: APP_VARIANT,\n    voidBuild: VOID_BUILD,\n    // T3\'s relay can only wake T3\'s own app (src/void/phoneBuild.ts).\n    pushRelay: false,\n'],
    // Expo's module for reports does not let the app start without a name here. It is no number of a project at Expo.
    ['      projectId: "d763fcb8-d37c-41ea-a773-b54a0ab4a454",\n', '      projectId: "void-code",\n'],
    ['  owner: "pingdotgg",\n', ''])
  editAll(config, [/^ {4}relyingParty: "clerk\.t3\.codes",\n/gm, ''], ['T3 Code', 'Void Code'])
}

/** voidcode:// instead of t3code://, and no claim on T3's web address. */
function links(edit, editAll) {
  edit(`${M}/src/App.tsx`,
    ['import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";\n', ''],
    ['    "t3code://",\n    "t3code-dev://",\n    "t3code-preview://",\n    DEFAULT_HOSTED_APP_URL,\n', '    "voidcode://",\n    "voidcode-dev://",\n    "voidcode-preview://",\n'])
  edit(`${M}/src/lib/appLinking.ts`, ['!/^t3code(-dev|-preview)?:\\/*$/.test(url)', '!/^voidcode(-dev|-preview)?:\\/*$/.test(url)'])
  // A code from the PC is one of three: the plain address, voidcode://pair, or T3 Code's t3code://pair from a computer
  // that runs the original. Reading it is all the app does with T3's word; its own links are voidcode://.
  edit(`${M}/src/features/connection/pairing.ts`, ['if (url.protocol === "t3code:") {', 'if (/^(?:voidcode|t3code):$/.test(url.protocol)) {'])
  edit(`${M}/src/features/connection/pairing.test.ts`,
    ['        "t3code://pair?pairingUrl=https%3A%2F%2Fremote.example.com%2Fpair%23token%3Dpairing-token",',
      '        "voidcode://pair?pairingUrl=https%3A%2F%2Fremote.example.com%2Fpair%23token%3Dpairing-token",'])
  edit(`${M}/src/features/agent-awareness/androidNotifications.ts`, ['?? "t3code";', '?? "voidcode";'])
  edit(`${M}/src/widgets/AgentActivity.tsx`, ['`t3code://${deepLinkRow', '`voidcode://${deepLinkRow'])
  edit(`${M}/src/widgets/AgentActivityWidget.tsx`, ['`t3code://${linkRow', '`voidcode://${linkRow'])
  editAll(`${M}/modules/t3-agent-notifications/android/src/main/java/expo/modules/t3agentnotifications/AgentNotifications.kt`,
    ['prefs.getString("scheme", "t3code") ?: "t3code"', 'prefs.getString("scheme", "voidcode") ?: "voidcode"'])
  editAll([
    `${M}/src/lib/appLinking.test.ts`,
    `${M}/src/features/layout/workspace/workspace-selection-store.test.ts`,
    `${M}/src/widgets/subscriptionUsageSnapshot.test.ts`,
  ], [/\bt3code(?=(?:-dev)?(?::|"))/g, 'voidcode'])
  // The mark a launch intent leaves behind: written by the plugin, read by the module.
  editAll([
    `${M}/plugins/withAndroidFreshLaunchIntent.cjs`,
    `${M}/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3NativeControlsModule.kt`,
  ], [/com\.t3tools\.t3code\.(?=(?:STATE_)?LAUNCH_INTENT_CONSUMED)/g, 'dev.vpex.voidcode.'])
}

/** T3's name where rename-phone-texts.mjs does not reach: Kotlin, values inside a text, samples. */
function names(edit, editAll) {
  editAll(`${M}/modules/t3-composer-editor/android/src/main/java/expo/modules/t3composereditor/T3ComposerEditorModule.kt`, ['"T3 Code"', '"Void Code"'])
  // Saved pictures: src/state/mediaActions.ts and useFileChipShare.ts name the same folder.
  edit(`${M}/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3NativeControlsModule.kt`, ['DIRECTORY_PICTURES}/T3 Code"', 'DIRECTORY_PICTURES}/Void Code"'])
  editAll(`${M}/src/widgets/subscriptionUsageSnapshot.ts`, ['app: "T3"', 'app: "Void Code"'])
  editAll([`${M}/src/widgets/SubscriptionUsage.android.tsx`, `${M}/src/widgets/SubscriptionUsage.tsx`], [/\b(Open|in) T3(?=[" `])/g, '$1 Void Code'])
  edit(`${M}/src/features/settings/SettingsThreadRowsRouteScreen.tsx`,
    ['      title: "t3code",\n      projectIcon: { kind: "monogram", text: "T3", color: "blue" },', '      title: "void-code",\n      projectIcon: { kind: "monogram", text: "VC", color: "blue" },'],
    ['    branch: "t3/mobile-workflows",', '    branch: "void/mobile-workflows",'])
  edit(`${M}/src/features/settings/appearance/components/AppearancePreviews.tsx`, ['>t3code </Text>', '>void-code </Text>'])
  // Beside other icons the mark is a prompt sign; the wide word would push the line apart.
  edit(`${M}/src/features/threads/thread-work-log.tsx`,
    ['      <T3Wordmark height={10} {...(colorClassName ? { colorClassName } : { color: props.color })} />',
      '      <T3Wordmark\n        compact\n        height={13}\n        {...(colorClassName ? { colorClassName } : { color: props.color })}\n      />'])
  // The status bar's mark.
  edit(`${M}/modules/t3-agent-notifications/android/src/main/res/drawable/agent_activity_mark.xml`,
    ['<!-- The T3 mark, full bleed, so it renders as large as other apps\' status bar icons. -->', '<!-- Void Code\'s prompt sign, as large as other apps\' status bar icons. -->'],
    ['    android:viewportWidth="120" android:viewportHeight="120">\n    <group android:translateX="-2.5" android:translateY="-6">\n        <path android:fillColor="#FFFFFFFF"\n            android:pathData="M33.4509,93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253,93.96C82.832,93.96 78.9653,93.4533 75.1253,92.44C71.2853,91.3733 68.032,89.88 65.3653,87.96L70.4053,78.04C72.5386,79.5867 75.0186,80.8133 77.8453,81.72C80.672,82.6267 83.5253,83.08 86.4053,83.08C89.6586,83.08 92.2186,82.44 94.0853,81.16C95.952,79.88 96.8853,78.12 96.8853,75.88C96.8853,73.7467 96.0586,72.0667 94.4053,70.84C92.752,69.6133 90.0853,69 86.4053,69H80.4853V60.44L96.0853,42.76L97.5253,47.4H68.1653V37H107.365V45.4L91.8453,63.08L85.2853,59.32H89.0453C95.9253,59.32 101.125,60.8667 104.645,63.96C108.165,67.0533 109.925,71.0267 109.925,75.88C109.925,79.0267 109.099,81.9867 107.445,84.76C105.792,87.48 103.259,89.6933 99.8453,91.4C96.432,93.1067 92.0586,93.96 86.7253,93.96Z" />\n    </group>\n',
      '    android:viewportWidth="64" android:viewportHeight="64">\n    <path android:strokeColor="#FFFFFFFF" android:strokeWidth="8"\n        android:strokeLineCap="round" android:strokeLineJoin="round"\n        android:pathData="M10,14L32,32L10,50M40,50H56" />\n'])
}

/** What T3 Code's app sends to T3, off; and the language, which followed nobody. */
function privacy(edit) {
  edit(`${M}/src/features/observability/observe.ts`,
    ['// Importing expo-observe installs its global JS error handler; reports leave only through the relay.\nconst relayUrl: unknown = Constants.expoConfig?.extra?.relay?.url;\n',
      '// Importing expo-observe installs its global JS error handler. Void Code sends no reports, whatever is configured:\n// a crash stays on this phone, under Settings → About → Diagnostics.\n'],
    ['export const crashReportingAvailable = typeof relayUrl === "string" && relayUrl.trim() !== "";', 'export const crashReportingAvailable = false as boolean;'])
  edit(`${M}/src/features/agent-awareness/remoteRegistration.ts`,
    ['import Constants from "expo-constants";\n', 'import Constants from "expo-constants";\nimport { usesPushRelay } from "../../void/phoneBuild";\n'],
    ['  return Platform.OS === "ios" || Platform.OS === "android";\n', '  return usesPushRelay && (Platform.OS === "ios" || Platform.OS === "android");\n'])
  edit(`${M}/src/features/observability/tracing.ts`, ['serviceName: "t3code-mobile"', 'serviceName: "void-code-mobile"'])
  // No switch for messages that cannot come. Telegram Remote says when a thread is done.
  edit(`${M}/src/features/settings/SettingsRouteScreen.tsx`,
    ['import { useGT, useMessages } from "gt-react-native";\n', 'import { useGT, useMessages } from "gt-react-native";\nimport { usesPushRelay } from "../../void/phoneBuild";\n'],
    ['        {\n          id: "SettingsNotifications",\n          icon: "bell.badge",\n          label: gt`Notifications`,\n          target: "SettingsNotifications",\n        },\n',
      '        ...(usesPushRelay\n          ? [\n              {\n                id: "SettingsNotifications",\n                icon: "bell.badge",\n                label: gt`Notifications`,\n                target: "SettingsNotifications",\n              } as const,\n            ]\n          : []),\n'])
  // Without a choice T3 Code shows English; ours speaks the phone's language.
  edit(`${M}/src/i18n/I18nProvider.tsx`,
    ['import { resolveLocaleSelection } from "@t3tools/client-runtime/locales";', 'import { resolveLocaleSelection, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";'],
    ['    ? (preferences.value.language ?? DEFAULT_LOCALE)\n    : DEFAULT_LOCALE;', '    ? (preferences.value.language ?? SYSTEM_LANGUAGE)\n    : SYSTEM_LANGUAGE;'])
}

/**
 * Pairing: a QR code from the computer comes first, T3 Connect second. The codes stay T3 Code's: used once, gone after
 * five minutes, and a link from elsewhere still cannot fill in the phone's form.
 */
function pairing(edit) {
  const signIn = 'gt`Sign in to ${{ product: "T3 Connect" }}`'
  edit(`${M}/src/features/connection/WelcomeRouteScreen.tsx`,
    [`  const signIn = ${signIn};\n  const pair = gt\`Connect locally instead\`;`,
      '  const signIn = gt`Or sign in to ${{ product: "T3 Connect" }}`;\n  const pair = gt`Connect to your computer`;'],
    // The name stays on one line.
    ['{gt`Welcome to ${{ product: "T3 Code" }}`}', '{gt`Welcome to ${{ product: "Void\\u00a0Code" }}`}'],
    ['{gt`Sign in once to connect to all your computers.`}', '{gt`Show a code on your computer and scan it here.`}'],
    ['            accessibilityLabel={signIn}\n            onPress={() => navigation.navigate("SettingsAuth")}',
      '            accessibilityLabel={pair}\n            accessibilityHint={gt`Pair with a QR code or address`}\n            onPress={() => navigation.navigate("ConnectionsNew", { mode: "direct" })}'],
    ['              {signIn}\n            </Text>\n            <SymbolView name="arrow.right"', '              {pair}\n            </Text>\n            <SymbolView name="arrow.right"'],
    ['            accessibilityLabel={pair}\n            accessibilityHint={gt`Pair with a QR code or address`}\n            onPress={() => navigation.navigate("ConnectionsNew", { mode: "direct" })}\n            className="mt-1.5',
      '            accessibilityLabel={signIn}\n            onPress={() => navigation.navigate("SettingsAuth")}\n            className="mt-1.5'],
    ['              {pair}\n            </Text>\n          </Pressable>\n        </WelcomeIntro>', '              {signIn}\n            </Text>\n          </Pressable>\n        </WelcomeIntro>'])
  // On Android the picture's white status bar stayed for every page after it, unreadable on a light one. The page itself
  // asks for white while it is open.
  edit(`${M}/src/Stack.tsx`,
    ['        animation: "none",\n        statusBarStyle: "light",\n', '        animation: "none",\n        ...(Platform.OS === "ios" ? { statusBarStyle: "light" } : {}),\n'])
  edit(`${M}/src/features/connection/ConnectionsNewRouteScreen.tsx`,
    ['  const signInFirst = showSignIn && !routeFor && !routePairingUrl;\n', '  // Void Code: scanning comes first, whoever is signed in.\n  const signInFirst = false as boolean;\n'],
    ['gt`On desktop, open Sharing & access or run ${{ command: "t3 pair" }}.`', 'gt`On your computer: Settings → Connections → Sharing & access`'])

  // The computer's side: the address on T3 Connect as one more way, and one line on where each of them works.
  const settings = 'apps/web/src/components/settings'
  edit(`${settings}/ConnectionsSettings.tsx`,
    ['import { ITEM_ROW_CLASSNAME } from "./itemRows";\n', 'import { ITEM_ROW_CLASSNAME } from "./itemRows";\nimport { usePhoneEndpoints } from "../void/VoidPhonePairing";\n'],
    ['    : visibleDesktopNetworkAdvertisedEndpoints;\n', '    : visibleDesktopNetworkAdvertisedEndpoints;\n  const phoneEndpoints = usePhoneEndpoints(visibleDesktopAdvertisedEndpoints, isPrimaryAccess);\n'],
    ['      endpoints={visibleDesktopAdvertisedEndpoints}\n', '      endpoints={phoneEndpoints}\n'])
  edit(`${settings}/AuthorizedClientsSettings.tsx`,
    ['import { SharedTooltipTrigger } from "../ui/shared-tooltip";\n', 'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport { VoidPhoneWayHint } from "../void/VoidPhonePairing";\nimport { CONNECT_ID } from "../void/voidPhonePairing";\n'],
    ['        detail: endpointShareHint(endpoint, url, m),\n', '        detail: endpoint.id === CONNECT_ID ? gt`To try out` : endpointShareHint(endpoint, url, m),\n'],
    ['              </div>\n            ) : null}\n            <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">\n',
      '              </div>\n            ) : null}\n            <VoidPhoneWayHint option={selectedQrOption} url={qrPairingUrl} />\n            <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">\n'])
}

/** Newer versions, of this app and of the computers it talks to, come from our releases and never from T3 Code's. */
function updates(edit) {
  edit(`${M}/src/App.tsx`,
    ['      <QuickActionsLanguage />\n', '      <QuickActionsLanguage />\n      <VoidUpdateHint />\n'],
    ['import { useLocale } from "gt-react-native";\n', 'import { useLocale } from "gt-react-native";\nimport { VoidUpdateHint } from "./void/VoidUpdate";\n'])
  edit(`${M}/src/features/settings/SettingsAboutRouteScreen.tsx`,
    ['import { SettingsScreen } from "./components/SettingsScreen";\n', 'import { SettingsScreen } from "./components/SettingsScreen";\nimport { VoidUpdateRow } from "../../void/VoidUpdate";\n'],
    ['      {updateCheckAvailable ? (\n', '      <VoidUpdateRow />\n      {updateCheckAvailable ? (\n'])
  edit(`${M}/src/features/settings/environmentUpdateCheck.ts`,
    ['import { findEnvironmentUpdate } from "./environment-maintenance";\n', 'import { compareSemverVersions } from "@t3tools/shared/semver";\nimport { findComputerUpdate } from "../../void/releases";\n'],
    ['findEnvironmentUpdate(fromVersion, signal)', 'findComputerUpdate(fromVersion, signal, compareSemverVersions)'])
}

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

function files({ edits, missing, touched, root, probe }) {
  const put = (file, content, replaces) => {
    const target = path.join(root, file)
    const exists = fs.existsSync(target)
    if (exists !== replaces) return missing.push({ file, anchor: null, found: exists ? 1 : 0, note: replaces ? 'no longer exists upstream' : 'exists upstream now; ours needs another name' })
    if (replaces) touched.add(file)
    if (!exists && !probe) fs.mkdirSync(path.dirname(target), { recursive: true })
    edits.push([target, content])
  }
  for (const [ours, theirs] of Object.entries(PICTURES)) put(`${M}/${theirs}`, fs.readFileSync(path.join(HERE, 'assets/phone', ours)), true)
  const own = path.join(HERE, 'phone')
  for (const f of walk(own)) {
    const file = path.relative(own, f).split(path.sep).join('/')
    put(file, fs.readFileSync(f, 'utf8'), REPLACED.includes(file))
  }
}
