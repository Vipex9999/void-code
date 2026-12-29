import { duration, layers, motion } from "@t3tools/client-runtime/welcome-motion";
import { describe, expect, it } from "vite-plus/test";

import {
  contentKeyframes,
  layerAtRest,
  layerKeyframes,
  nearestTurn,
  stageLength,
} from "./voidWelcomeMotion";

const angle = (transform: string) => Number(/rotate\((-?[\d.]+)rad\)/.exec(transform)![1]);

describe("the welcome picture's keyframes", () => {
  it("measure in parts of the drawing's width", () => {
    expect(stageLength(640)).toBe("100.0000cqw");
    expect(stageLength(-32)).toBe("-5.0000cqw");
  });

  it("start and end where the phone app does", () => {
    for (const layer of layers) {
      const frames = layerKeyframes(layer);
      expect(frames[0]!.opacity).toBe(motion(layer, 0).opacity);
      expect(frames.at(-1)!.opacity).toBe(motion(layer, duration).opacity);
      const places = (transform: string) => transform.replace(/rotate\([^)]*\)/, "");
      expect(places(frames.at(-1)!.transform)).toBe(places(layerAtRest(layer).transform));
    }
    expect(contentKeyframes()[0]).toEqual({ opacity: 0 });
    expect(contentKeyframes().at(-1)).toEqual({ opacity: 1 });
  });

  it("hold nothing the browser cannot read, and never spin a light's trail", () => {
    for (const layer of layers) {
      const frames = layerKeyframes(layer);
      for (const { opacity, transform } of frames) {
        expect(Number.isFinite(opacity)).toBe(true);
        expect(transform).not.toMatch(/NaN|Infinity/);
      }
      for (let i = 1; i < frames.length; i++) {
        const turned = angle(frames[i]!.transform) - angle(frames[i - 1]!.transform);
        expect(Math.abs(turned)).toBeLessThan(1);
      }
    }
  });

  it("take the shorter way round", () => {
    expect(nearestTurn(-3.1, 3.1)).toBeCloseTo(2 * Math.PI - 3.1);
    expect(nearestTurn(0.2, 0.1)).toBeCloseTo(0.2);
  });
});
