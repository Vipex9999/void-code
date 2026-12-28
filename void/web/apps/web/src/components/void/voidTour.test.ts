import { describe, expect, it } from "vite-plus/test";

import { placeTourCard, TOUR_STATIONS, type TourBox, tourStations, visibleBox } from "./voidTour";

const WINDOW = { width: 1280, height: 800 };
const CARD = { width: 320, height: 180 };
const box = (left: number, top: number, width: number, height: number): TourBox => ({
  left,
  top,
  width,
  height,
});

/** The card lies inside the window and does not cover the target. */
function expectClear(target: TourBox, window = WINDOW) {
  const { left, top } = placeTourCard(target, CARD, window);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(left + CARD.width).toBeLessThanOrEqual(window.width);
  expect(top + CARD.height).toBeLessThanOrEqual(window.height);
  const apart =
    left >= target.left + target.width ||
    left + CARD.width <= target.left ||
    top >= target.top + target.height ||
    top + CARD.height <= target.top;
  expect(apart).toBe(true);
  return { left, top };
}

describe("placeTourCard", () => {
  it("stays off its target in the places the tour points at", () => {
    // The thread list: beside it, not over its lower half.
    expect(expectClear(box(0, 90, 260, 420)).left).toBeGreaterThan(260);
    // The field at the bottom, the buttons at the top right, the settings at the bottom left.
    expect(expectClear(box(400, 640, 700, 130)).top).toBeLessThan(640);
    expect(expectClear(box(1180, 10, 90, 28)).top).toBeGreaterThan(38);
    expect(expectClear(box(8, 760, 30, 30)).top).toBeLessThan(760);
  });

  it("goes to the middle without a target, and when there is no room beside it", () => {
    const middle = { left: 480, top: 310 };
    expect(placeTourCard(null, CARD, WINDOW)).toEqual(middle);
    expect(placeTourCard(box(0, 0, 1280, 800), CARD, WINDOW)).toEqual(middle);
  });

  it("keeps the start of the card in a window smaller than the card", () => {
    expect(placeTourCard(null, CARD, { width: 300, height: 150 })).toEqual({ left: 12, top: 12 });
  });
});

describe("visibleBox", () => {
  it("cuts a target at the window and drops one that is outside or empty", () => {
    expect(visibleBox(box(-20, 700, 100, 300), WINDOW)).toEqual(box(0, 700, 80, 100));
    expect(visibleBox(box(-260, 0, 260, 800), WINDOW)).toBeNull();
    expect(visibleBox(box(10, 10, 0, 0), WINDOW)).toBeNull();
  });
});

describe("tourStations", () => {
  it("leaves out what cannot be seen", () => {
    const shown = box(0, 0, 50, 50);
    expect(tourStations((station) => (station === "threads" ? null : shown))).toEqual([
      "tasks",
      "panels",
      "settings",
    ]);
  });

  it("still tells everything when nothing can be seen", () => {
    expect(tourStations(() => null)).toEqual(TOUR_STATIONS);
  });
});
