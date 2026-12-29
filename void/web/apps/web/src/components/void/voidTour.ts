// Void Code: the tour "Look around": where its stations point and where the card goes. Without React, for the tests.

export const TOUR_STATIONS = ["threads", "tasks", "panels", "settings"] as const;
export type TourStation = (typeof TOUR_STATIONS)[number];

export interface TourBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const TARGETS: Readonly<Record<TourStation, string>> = {
  threads: '[data-slot="sidebar-content"]',
  // The field with the line below it, which has the choice between full access and asking first.
  tasks: '[data-chat-composer-stack="true"]',
  panels: "[data-panel-layout-controls]",
  settings: 'button:has([data-void-tour="settings"])',
};

export interface TourWindow {
  readonly width: number;
  readonly height: number;
}

/** The part of a box inside the window, or null when it is empty or outside, such as a collapsed sidebar. */
export function visibleBox(box: TourBox, window: TourWindow): TourBox | null {
  const left = Math.max(box.left, 0);
  const top = Math.max(box.top, 0);
  const width = Math.min(box.left + box.width, window.width) - left;
  const height = Math.min(box.top + box.height, window.height) - top;
  return width >= 8 && height >= 8 ? { left, top, width, height } : null;
}

export function findTourTarget(station: TourStation): TourBox | null {
  const size = { width: window.innerWidth, height: window.innerHeight };
  for (const element of document.querySelectorAll(TARGETS[station])) {
    // The thread list is as long as its threads; what shows of it is the part it scrolls in.
    const shown = element.closest('[data-slot="scroll-area-viewport"]') ?? element;
    const box = visibleBox(shown.getBoundingClientRect(), size);
    if (box !== null && getComputedStyle(element).visibility !== "hidden") return box;
  }
  return null;
}

/**
 * The stations to show: those whose target can be seen. In a narrow window without any of them the tour still tells
 * all it has to say, with the card in the middle.
 */
export function tourStations(find: (station: TourStation) => TourBox | null) {
  const seen = TOUR_STATIONS.filter((station) => find(station) !== null);
  return seen.length > 0 ? seen : TOUR_STATIONS;
}

const GAP = 14;
const MARGIN = 12;

/**
 * Where the card goes: below its target, else above, right or left of it, wherever it fits; else in the middle. Beside
 * a target that is taller than half the window, such as the thread list, the card goes to its side first.
 */
export function placeTourCard(
  target: TourBox | null,
  card: { readonly width: number; readonly height: number },
  window: TourWindow,
): { readonly left: number; readonly top: number } {
  const maxLeft = Math.max(MARGIN, window.width - card.width - MARGIN);
  const maxTop = Math.max(MARGIN, window.height - card.height - MARGIN);
  const across = (left: number) => Math.min(Math.max(left, MARGIN), maxLeft);
  const down = (top: number) => Math.min(Math.max(top, MARGIN), maxTop);
  if (target !== null) {
    const below = target.top + target.height + GAP;
    const above = target.top - GAP - card.height;
    const right = target.left + target.width + GAP;
    const left = target.left - GAP - card.width;
    const upright = [
      below <= maxTop ? { left: across(target.left), top: below } : null,
      above >= MARGIN ? { left: across(target.left), top: above } : null,
    ];
    const beside = [
      right <= maxLeft ? { left: right, top: down(target.top + MARGIN) } : null,
      left >= MARGIN ? { left, top: down(target.top + MARGIN) } : null,
    ];
    const tall = target.height > window.height / 2;
    const place = (tall ? [...beside, ...upright] : [...upright, ...beside]).find(Boolean);
    if (place) return place;
  }
  return {
    left: across((window.width - card.width) / 2),
    top: down((window.height - card.height) / 2),
  };
}
