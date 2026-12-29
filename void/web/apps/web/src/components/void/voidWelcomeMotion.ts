// Void Code: the welcome picture in motion, for the browser. Where every part is at which moment is T3 Code's, and the
// phone app moves by the same numbers (@t3tools/client-runtime/welcome-motion). Here they become keyframes for the
// browser's own animations: those run beside the page, so the start of the app behind them cannot make them stutter.
import { contentOpacity, duration, layers, motion } from "@t3tools/client-runtime/welcome-motion";

export type WelcomeLayer = (typeof layers)[number];

/** The width of the drawing everything is measured in. Its height is 380. */
const STAGE = 640;
/** 60 a second; the browser fills in what a faster screen shows between two. */
const STEPS = Math.ceil((duration / 1000) * 60);

/** A length of the drawing, as a part of however wide it is shown. */
export const stageLength = (units: number) => `${((units / STAGE) * 100).toFixed(4)}cqw`;

const place = ({ x, y, rotation, scaleX, scaleY }: ReturnType<typeof motion>) =>
  `translate(${stageLength(x)}, ${stageLength(y)}) rotate(${rotation.toFixed(4)}rad) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;

/** The same angle, whole turns away, that is closest to the one before: between two keyframes nothing may spin. */
export const nearestTurn = (angle: number, before: number) =>
  angle - Math.round((angle - before) / (2 * Math.PI)) * 2 * Math.PI;

/** How a part stands when all has come to rest. */
export function layerAtRest(layer: WelcomeLayer) {
  const frame = motion(layer, duration);
  return { opacity: frame.opacity, transform: place(frame) };
}

export function layerKeyframes(layer: WelcomeLayer) {
  let rotation = 0;
  return Array.from({ length: STEPS + 1 }, (_, step) => {
    const frame = motion(layer, (step / STEPS) * duration);
    rotation = nearestTurn(frame.rotation, step === 0 ? frame.rotation : rotation);
    return { opacity: frame.opacity, transform: place({ ...frame, rotation }) };
  });
}

export const contentKeyframes = () =>
  Array.from({ length: STEPS + 1 }, (_, step) => ({
    opacity: contentOpacity((step / STEPS) * duration),
  }));
