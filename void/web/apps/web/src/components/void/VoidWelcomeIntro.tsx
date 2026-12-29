// Void Code: the welcome page, the same picture and the same movement as in the phone app: a horizon with a first light,
// three orbits, our mark, then the words. On the very first start it stands before the setup of the agents
// (void/welcome-source.mjs); Settings → System → About Void Code shows it again. The page is black in every theme.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { duration, layers, maxLoadWait } from "@t3tools/client-runtime/welcome-motion";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import horizon from "~/assets/void-welcome-horizon.jpg";
import light from "~/assets/void-welcome-light.png";
import mark from "~/assets/void-welcome-mark.png";
import orbits from "~/assets/void-welcome-orbits.png";
import spark from "~/assets/void-welcome-spark.png";
import trail from "~/assets/void-welcome-trail.png";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useClientSettings, useClientSettingsHydrationStatus } from "~/hooks/useSettings";
import {
  readAppearanceModePreference,
  readThemeHalves,
  readThemePreference,
} from "~/hooks/useTheme";
import { resolveDesktopTheme } from "~/themePalette";
import { Button } from "../ui/button";
import {
  contentKeyframes,
  layerAtRest,
  layerKeyframes,
  stageLength,
  type WelcomeLayer,
} from "./voidWelcomeMotion";
import "./voidWelcomeIntro.css";

/** On this computer only: the page has been left once. */
export const WELCOME_SEEN_KEY = "void:welcome-seen:v1";

const PICTURES = { horizon, orbits, trail, light, mark, spark } satisfies Record<
  WelcomeLayer["name"],
  string
>;

const layerKey = (layer: WelcomeLayer) =>
  "index" in layer ? `${layer.name}-${layer.index}` : layer.name;

/** The page at the first start, once, over the setup that is already getting ready behind it. */
export function VoidWelcomeStart({
  enabled,
}: {
  /** False for ways into one part of the setup, such as an agent's sign-in. */
  readonly enabled: boolean;
}) {
  const settingsReady = useClientSettingsHydrationStatus() === "ready";
  const completed = useClientSettings((settings) => settings.onboardingCompletedAt) !== null;
  const [seen, setSeen] = useLocalStorage(WELCOME_SEEN_KEY, false, Schema.Boolean);
  return (
    <VoidWelcomeIntro
      open={enabled && isElectron && settingsReady && !completed && !seen}
      firstStart
      onClose={() => setSeen(true)}
    />
  );
}

/** Fills the window. The button, Enter and Esc close it at any moment, also while it moves. */
export function VoidWelcomeIntro({
  open,
  firstStart = false,
  onClose,
}: {
  readonly open: boolean;
  /** Whether the button leads on to the setup, or only back. */
  readonly firstStart?: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const popupRef = useRef<HTMLDivElement>(null);

  // The window's own buttons are drawn by the system, dark ones in a light theme. On black they have to be light.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the desktop app outside React, and takes it back
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!open || typeof bridge?.setTheme !== "function") return;
    void bridge.setTheme("dark").catch(() => undefined);
    return () => {
      const theme = readThemePreference();
      const mode = readAppearanceModePreference(theme);
      void bridge
        .setTheme(resolveDesktopTheme(theme, mode === "system", mode, readThemeHalves()))
        .catch(() => undefined);
    };
  }, [open]);

  return (
    <DialogPrimitive.Root
      open={open}
      disablePointerDismissal
      onOpenChange={(next) => !next && onClose()}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Popup
          ref={popupRef}
          // Not the button: it would wear its focus ring from the first moment on. Enter works all the same.
          initialFocus={popupRef}
          data-void-welcome-intro={firstStart ? "start" : "again"}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            // A key still held down from the button that opened the page must not close it.
            if (!event.repeat) onClose();
          }}
        >
          {/* The window still moves by its top edge, as everywhere else. */}
          <div aria-hidden data-vwi="titlebar" />
          <VoidWelcomePicture>
            <DialogPrimitive.Title render={<h1 />}>
              {gt`Welcome to Void Code`}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description>
              {gt`You have the idea, your agents write the code.`}
            </DialogPrimitive.Description>
            <Button data-void-welcome-go onClick={onClose}>
              {firstStart ? gt`Let's go` : gt`Back to the app`}
              {firstStart ? <ArrowRightIcon aria-hidden /> : null}
            </Button>
          </VoidWelcomePicture>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The moving picture and, below it, the words that come up with it. */
function VoidWelcomePicture({ children }: { readonly children: ReactNode }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the movement to the browser before the first paint; without it, or once it is over, the parts stand where their styles put them
  useLayoutEffect(() => {
    if (reduced) return;
    const pictures = [...stageRef.current!.querySelectorAll("img")];
    const timing = { duration, easing: "linear", fill: "backwards" } as const;
    const animations = [
      ...layers.map((layer, index) => pictures[index]!.animate(layerKeyframes(layer), timing)),
      contentRef.current!.animate(contentKeyframes(), timing),
    ];
    for (const animation of animations) animation.pause();
    // All pictures at once, but the words never wait long for them, and not at all for a missing one.
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      for (const animation of animations) animation.play();
    };
    const timeout = window.setTimeout(start, maxLoadWait);
    void Promise.allSettled(pictures.map((picture) => picture.decode())).then(start);
    return () => {
      started = true;
      window.clearTimeout(timeout);
      for (const animation of animations) animation.cancel();
    };
  }, [reduced]);

  return (
    <div data-vwi="page">
      <div ref={stageRef} aria-hidden data-vwi="stage">
        {layers.map((layer) => (
          <img
            key={layerKey(layer)}
            src={PICTURES[layer.name]}
            alt=""
            draggable={false}
            style={{
              width: stageLength(layer.width),
              height: stageLength(layer.height),
              ...layerAtRest(layer),
            }}
          />
        ))}
      </div>
      <div ref={contentRef} data-vwi="words">
        {children}
      </div>
    </div>
  );
}
