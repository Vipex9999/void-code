// The tabs of the area one is in, above the page. When they do not fit, the strip scrolls: by hand, or with the small
// arrows, which are only there while something lies beyond their end.
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { type FocusEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { useSettingsSectionPrefetch } from "../useSettingsSectionPrefetch";
import { useVoidAreas } from "./useVoidSettingsMenu";
import { VOID_AREA_LABELS, VOID_TAB_LABELS } from "./voidSettingsLabels";
import { voidPlaceOf, type VoidArea, type VoidTabPath } from "./voidSettingsPlaces";
import { VoidOnMark, VoidWarningMark } from "./VoidSwitchMark";
import { useVoidSwitchSentence, useVoidSwitchStates } from "./voidSwitchStates";

const TAB = "[data-settings-tab]";
/** Scroll positions are fractions on scaled displays. */
const EDGE = 1;

const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/** Arrow keys move the focus between the tabs without opening them, as they do in the menu on the left. */
function handleTabKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(TAB));
  const index = tabs.indexOf(event.target as HTMLElement);
  if (index < 0) return;
  const forward = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
  const next = {
    ArrowRight: index + forward,
    ArrowLeft: index - forward,
    Home: 0,
    End: tabs.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  tabs[Math.min(Math.max(next, 0), tabs.length - 1)]!.focus();
}

/**
 * A tab that takes the focus from the keyboard comes into view, clear of the arrows (the strip's scroll padding). A
 * browser's own scrolling stops at the edge, below them. A click must not move the tab away from under the pointer.
 */
function showFocusedTab({ target }: FocusEvent<HTMLElement>) {
  if (target.matches(`${TAB}:focus-visible`)) {
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

export function VoidSettingsTabs({ pathname }: { readonly pathname: string }) {
  const areas = useVoidAreas();
  const place = voidPlaceOf(pathname);
  const area = place && areas.find(({ id }) => id === place.area.id);
  if (!area) return null;
  // Its own strip for each area: another one starts at its own place.
  return <TabStrip key={area.id} area={area} active={place.tab.path} />;
}

function TabStrip({ area, active }: { readonly area: VoidArea; readonly active: VoidTabPath }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const preload = useSettingsSectionPrefetch();
  const states = useVoidSwitchStates();
  const sentence = useVoidSwitchSentence();
  const stripRef = useRef<HTMLDivElement>(null);
  const centeredRef = useRef(false);
  const [more, setMore] = useState({ before: false, after: false });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the strip in the DOM and keeps the active tab in view
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => {
      // Counts from the start of the line, which is on the right in a right-to-left language.
      const at = Math.abs(strip.scrollLeft);
      const before = at > EDGE;
      const after = at + strip.clientWidth < strip.scrollWidth - EDGE;
      setMore((current) =>
        current.before === before && current.after === after ? current : { before, after },
      );
    };
    const center = (behavior: ScrollBehavior) => {
      const tab = strip.querySelector(`[data-settings-tab="${active}"]`)?.getBoundingClientRect();
      if (!tab) return;
      const view = strip.getBoundingClientRect();
      const left = tab.left + tab.width / 2 - (view.left + view.width / 2);
      strip.scrollBy({ left, behavior });
    };
    center(centeredRef.current ? scrollBehavior() : "auto");
    centeredRef.current = true;
    // Another window size, language or font moves the tabs.
    let size = `${strip.clientWidth} ${strip.scrollWidth}`;
    const stop = observeResize([strip, ...strip.children], () => {
      const next = `${strip.clientWidth} ${strip.scrollWidth}`;
      if (next !== size) center("auto");
      size = next;
      measure();
    });
    strip.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      stop();
      strip.removeEventListener("scroll", measure);
    };
  }, [active]);

  const scrollOn = (direction: 1 | -1) => {
    const strip = stripRef.current;
    if (!strip) return;
    const rtl = getComputedStyle(strip).direction === "rtl" ? -1 : 1;
    strip.scrollBy({
      left: direction * rtl * Math.max(120, strip.clientWidth * 0.6),
      behavior: scrollBehavior(),
    });
  };

  return (
    <div className="relative h-11 shrink-0 border-b">
      <nav
        ref={stripRef}
        aria-label={gt`Pages in ${{ area: m(VOID_AREA_LABELS[area.id]) }}`}
        data-settings-tabs={area.id}
        onKeyDown={handleTabKeyDown}
        onFocus={showFocusedTab}
        // As high as its frame with the line below, so the golden line lies on that one. The padding for scrolling is the
        // width of an arrow.
        className="flex h-11 scroll-px-10 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* As large as the path above and the menu beside it, also below sm, where Void Code's buttons grow. No gap: the
            eight tabs of the agents just fit a window of 1280 points in English. */}
        <div className="flex w-max items-stretch px-3 max-sm:**:data-settings-tab:text-sm">
          {area.tabs.map(({ path, switch: id }) => {
            const isActive = path === active;
            const label = sentence(id, states);
            const state = id && states[id];
            return (
              <div key={path} className="relative flex items-center">
                <SharedTooltipTrigger
                  side="bottom"
                  label={label}
                  disabled={label === null}
                  render={
                    <Button
                      type="button"
                      variant={isActive ? "ghost" : "ghost-muted"}
                      size="sm"
                      data-settings-tab={path}
                      data-void-switch={label === null ? undefined : state}
                      data-workspace-focus-default={isActive ? "" : undefined}
                      aria-current={isActive ? "page" : undefined}
                      onPointerEnter={() => preload(path)}
                      onFocus={() => preload(path)}
                      onClick={() =>
                        void navigate({
                          to: path,
                          hash: "",
                          replace: true,
                          hashScrollIntoView: false,
                        })
                      }
                    />
                  }
                >
                  {m(VOID_TAB_LABELS[path])}
                  {label === null ? null : state === "on" ? (
                    <VoidOnMark label={label} />
                  ) : (
                    <VoidWarningMark label={label} />
                  )}
                </SharedTooltipTrigger>
                {isActive ? (
                  <span
                    aria-hidden
                    className="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-void-gold-foreground"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </nav>
      {more.before ? <ScrollArrow end="before" onClick={() => scrollOn(-1)} /> : null}
      {more.after ? <ScrollArrow end="after" onClick={() => scrollOn(1)} /> : null}
    </div>
  );
}

/** For the mouse only: the keyboard and screen readers reach every tab without it. */
function ScrollArrow({
  end,
  onClick,
}: {
  readonly end: "before" | "after";
  readonly onClick: () => void;
}) {
  const Icon = end === "before" ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <div
      aria-hidden
      data-settings-tabs-more={end}
      className={cn(
        "absolute inset-y-0 flex w-12 items-center from-60% from-background to-transparent",
        end === "before"
          ? "start-0 justify-start bg-linear-to-r ps-1 rtl:bg-linear-to-l"
          : "end-0 justify-end bg-linear-to-l pe-1 rtl:bg-linear-to-r",
      )}
    >
      <Button type="button" variant="ghost-muted" size="icon-sm" tabIndex={-1} onClick={onClick}>
        <Icon className="rtl:-scale-x-100" />
      </Button>
    </div>
  );
}
