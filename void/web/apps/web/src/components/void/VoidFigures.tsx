// Void Code: the figures that stand on the token bar for models other than Claude (Clawd comes as a picture from the
// Token Optimizer extension). Prompti for OpenAI and Codex, Funkel for Gemini, the Void figure for every other model.
// Void Code's own drawings in Clawd's grid (viewBox 0 -1.6 18 14.2) with the same eight poses; the motion is CSS in
// voidTokenBar.css and stops when Windows says "animations off".
import { useId, type ReactNode } from "react";

import type { FigurePose, Mood } from "./voidTokenBar";

// The drawings' own colours, the same in every design (like a brand mark); the values are in void-theme.css.
const INK = "var(--void-figure-ink)";
const MINT = "var(--void-figure-mint)";
const GRAY = "var(--void-figure-gray)";
const GOLD = "var(--void-figure-gold)";
const COLD = "var(--void-figure-cold)";
const WHITE = "var(--void-figure-white)";
const BLACK = "var(--void-figure-black)";
const SHELL = "var(--void-figure-shell)";
const SCREEN = "var(--void-figure-screen)";
const BLUSH = "var(--void-figure-blush)";
const STAR_BLUE = "var(--void-figure-star-blue)";
const STAR_VIOLET = "var(--void-figure-star-violet)";
const FUNKEL_EYES = "var(--void-figure-funkel-eyes)";
const VOID_GOLD = "var(--void-figure-void-gold)";
const VOID_NOTCH = "var(--void-figure-void-notch)";
const VOID_LEGS = "var(--void-figure-void-legs)";
const VOID_CHEEKS = "var(--void-figure-void-cheeks)";
const VOID_EYES = "var(--void-figure-void-eyes)";
const DESK = "var(--void-figure-desk)";
const DESK_DOT = "var(--void-figure-desk-dot)";
const SWEAT = "var(--void-figure-sweat)";
const GROUND = "var(--void-figure-ground)";
const GROUND_FLOAT = "var(--void-figure-ground-float)";
const GRADIENT = [
  "var(--void-figure-gradient-1)",
  "var(--void-figure-gradient-2)",
  "var(--void-figure-gradient-3)",
] as const;

const line = (color: string, width: number) => ({
  fill: "none",
  stroke: color,
  strokeWidth: width,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

function Star({
  cx,
  cy,
  s,
  fill,
  motion,
  delay = 0,
}: {
  cx: number;
  cy: number;
  s: number;
  fill: string;
  motion?: string;
  delay?: number;
}) {
  const k = s * 0.28;
  return (
    <path
      data-vf={motion}
      style={delay ? { animationDelay: `${delay}s` } : undefined}
      d={`M${cx} ${cy - s}L${cx + k} ${cy - k}L${cx + s} ${cy}L${cx + k} ${cy + k}L${cx} ${cy + s}L${cx - k} ${cy + k}L${cx - s} ${cy}L${cx - k} ${cy - k}Z`}
      fill={fill}
    />
  );
}

interface EyeSpec {
  readonly lx: number;
  readonly rx: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly c: string;
  readonly shine?: boolean;
}

function Eyes({ e, pose }: { e: EyeSpec; pose: FigurePose }) {
  const { lx, rx, y, w, h, c, shine = true } = e;
  const mid = y + h * 0.55;
  if (pose === "done") {
    return (
      <path
        d={`M${lx - 0.1} ${y + 1.2}L${lx + w / 2} ${y + 0.35}L${lx + w + 0.1} ${y + 1.2}M${rx - 0.1} ${y + 1.2}L${rx + w / 2} ${y + 0.35}L${rx + w + 0.1} ${y + 1.2}`}
        {...line(c, 0.5)}
      />
    );
  }
  if (pose === "sleep") {
    return (
      <path
        d={`M${lx - 0.15} ${mid}h${w + 0.3}M${rx - 0.15} ${mid}h${w + 0.3}`}
        {...line(c, 0.45)}
      />
    );
  }
  if (pose === "error") {
    return (
      <path
        d={`M${lx} ${y + 0.2}l${w} ${h - 0.3}M${lx + w} ${y + 0.2}l${-w} ${h - 0.3}M${rx} ${y + 0.2}l${w} ${h - 0.3}M${rx + w} ${y + 0.2}l${-w} ${h - 0.3}`}
        {...line(c, 0.38)}
      />
    );
  }
  const shift =
    pose === "think" ? "translate(.45 -.4)" : pose === "type" ? "translate(.15 .45)" : undefined;
  return (
    <g transform={shift}>
      <g data-vf={pose === "idle" ? "scan" : undefined}>
        <g data-vf="blink">
          <rect x={lx} y={y} width={w} height={h} fill={c} />
          <rect x={rx} y={y} width={w} height={h} fill={c} />
          {shine ? (
            <>
              <rect x={lx} y={y} width={w * 0.4} height={w * 0.4} fill={WHITE} opacity={0.9} />
              <rect x={rx} y={y} width={w * 0.4} height={w * 0.4} fill={WHITE} opacity={0.9} />
            </>
          ) : null}
        </g>
      </g>
    </g>
  );
}

interface FigureSpec {
  readonly bodyPath: string;
  readonly eyes: EyeSpec;
  readonly floating?: boolean;
  readonly noLaptop?: boolean;
  readonly body: (pose: FigurePose, ids: { gradient: string; clip: string }) => ReactNode;
}

const PROMPTI: FigureSpec = {
  bodyPath:
    "M4.8 2.3H12.2Q13.4 2.3 13.4 3.5V8.6Q13.4 9.8 12.2 9.8H4.8Q3.6 9.8 3.6 8.6V3.5Q3.6 2.3 4.8 2.3Z",
  eyes: { lx: 6.3, rx: 9.7, y: 4.5, w: 1, h: 1.5, c: MINT, shine: false },
  noLaptop: true,
  body: (pose, ids) => (
    <>
      <path d={PROMPTI.bodyPath} fill={SHELL} stroke={INK} strokeWidth={0.35} />
      <rect x={4.45} y={3.15} width={8.1} height={5.8} rx={0.6} fill={SCREEN} />
      <rect x={4.9} y={3.5} width={2.2} height={0.35} fill={WHITE} opacity={0.12} />
      <circle cx={12.75} cy={9.35} r={0.2} fill={MINT} />
      <rect x={7.5} y={9.8} width={2} height={0.6} fill={INK} />
      <rect x={5.7} y={10.35} width={5.6} height={0.85} rx={0.35} fill={INK} />
      {pose === "type" ? (
        <g clipPath={`url(#${ids.clip})`}>
          {[0, 0.5, 1].map((delay, i) => (
            <rect
              key={delay}
              data-vf="rise"
              style={{ animationDelay: `${delay}s` }}
              x={5.2 + i * 0.3}
              y={8.4}
              width={[3.2, 2.1, 2.7][i]}
              height={0.32}
              rx={0.16}
              fill={MINT}
            />
          ))}
        </g>
      ) : pose === "done" || pose === "sleep" || pose === "error" ? null : (
        <rect data-vf="cursor" x={7.95} y={7.2} width={1.1} height={0.38} fill={MINT} />
      )}
    </>
  ),
};

const FUNKEL: FigureSpec = {
  bodyPath: "M8.5 0.4Q9.75 4.6 14.2 5.8Q9.75 7.0 8.5 11.2Q7.25 7.0 2.8 5.8Q7.25 4.6 8.5 0.4Z",
  eyes: { lx: 7.1, rx: 9.05, y: 4.75, w: 0.85, h: 1.5, c: FUNKEL_EYES },
  floating: true,
  body: (_pose, ids) => (
    <>
      <path d={FUNKEL.bodyPath} fill={`url(#${ids.gradient})`} />
      <path d="M8.6 2.0Q9.0 4.1 10.6 4.9" {...line(WHITE, 0.32)} opacity={0.5} />
      <rect x={6.55} y={6.55} width={0.75} height={0.32} fill={BLUSH} opacity={0.9} />
      <rect x={9.75} y={6.55} width={0.75} height={0.32} fill={BLUSH} opacity={0.9} />
      <Star cx={14.3} cy={1.9} s={0.7} fill={STAR_BLUE} motion="twinkle" />
      <Star cx={2.6} cy={8.8} s={0.5} fill={STAR_VIOLET} motion="twinkle" delay={0.5} />
    </>
  ),
};

const VOID_FIGURE: FigureSpec = {
  bodyPath:
    "M5.2 3.6H11.8Q13.4 3.6 13.4 5.2V8.6Q13.4 10.2 11.8 10.2H5.2Q3.6 10.2 3.6 8.6V5.2Q3.6 3.6 5.2 3.6Z",
  eyes: { lx: 6.5, rx: 9.5, y: 5.5, w: 1, h: 1.6, c: VOID_EYES },
  body: () => (
    <>
      <path d={VOID_FIGURE.bodyPath} fill={VOID_GOLD} />
      <path d="M7.2 3.6L8.5 5.1L9.8 3.6Z" fill={VOID_NOTCH} />
      <path
        d="M3.6 8.9H13.4V8.6Q13.4 10.2 11.8 10.2H5.2Q3.6 10.2 3.6 8.6Z"
        fill={BLACK}
        opacity={0.12}
      />
      <rect x={6.0} y={10.2} width={1.1} height={1.0} fill={VOID_LEGS} />
      <rect x={9.9} y={10.2} width={1.1} height={1.0} fill={VOID_LEGS} />
      <rect x={5.0} y={7.6} width={1.1} height={0.5} fill={VOID_CHEEKS} />
      <rect x={10.9} y={7.6} width={1.1} height={0.5} fill={VOID_CHEEKS} />
    </>
  ),
};

export const OWN_FIGURES = { prompti: PROMPTI, funkel: FUNKEL, voidf: VOID_FIGURE } as const;
export type OwnFigure = keyof typeof OWN_FIGURES;

function Overlays({ pose, spec }: { pose: FigurePose; spec: FigureSpec }) {
  const dot = (cx: number, cy: number, r: number, delay: number) => (
    <circle
      key={cx}
      data-vf="pulse"
      style={{ animationDelay: `${delay}s` }}
      cx={cx}
      cy={cy}
      r={r}
      fill={GRAY}
    />
  );
  switch (pose) {
    case "think":
      return (
        <>
          {dot(14.4, 3.4, 0.38, 0)}
          {dot(15.5, 2.2, 0.55, 0.2)}
          {dot(16.9, 0.7, 0.8, 0.4)}
        </>
      );
    case "type":
      if (spec.noLaptop) return null;
      return (
        <>
          <rect x={5.1} y={7.7} width={6.8} height={3.3} rx={0.5} fill={DESK} />
          <circle cx={8.5} cy={9.3} r={0.45} fill={DESK_DOT} />
          <rect x={4.2} y={10.75} width={8.6} height={0.6} rx={0.3} fill={DESK} />
          {[0, 0.5, 1].map((delay, i) => (
            <rect
              key={delay}
              data-vf="rise"
              style={{ animationDelay: `${delay}s` }}
              x={14.4 + i * 0.2}
              y={6 + i}
              width={[1.7, 1.1, 1.4][i]}
              height={0.36}
              rx={0.18}
              fill={GRAY}
            />
          ))}
        </>
      );
    case "ask":
      return (
        <g data-vf="wave">
          <rect
            x={12.6}
            y={-1.5}
            width={3.9}
            height={2.9}
            rx={0.35}
            fill={WHITE}
            stroke={INK}
            strokeWidth={0.25}
          />
          <path d="M13.95 -0.6q.6-.75 1.25 0q0 .55-.62.8v.35" {...line(INK, 0.4)} />
          <circle cx={14.58} cy={1.05} r={0.17} fill={INK} />
        </g>
      );
    case "done":
      return (
        <>
          <Star cx={1.6} cy={2.9} s={1.5} fill={GOLD} motion="twinkle" />
          <Star cx={15.6} cy={1.2} s={1.2} fill={GOLD} motion="twinkle" delay={0.35} />
        </>
      );
    case "cold":
      return (
        <>
          {(
            [
              [2, 1, 0],
              [15.4, 0, 0.7],
              [12, -1, 1.3],
            ] as const
          ).map(([x, y, delay]) => (
            <path
              key={x}
              data-vf="fall"
              style={{ animationDelay: `${delay}s` }}
              d={`M${x} ${y}v1.4M${x - 0.7} ${y + 0.7}h1.4`}
              {...line(COLD, 0.3)}
            />
          ))}
        </>
      );
    case "sleep":
      return (
        <>
          {(
            [
              ["M13.6 2.6h1.1l-1.1 1.1h1.1", 0],
              ["M14.9 0.9h1.4l-1.4 1.4h1.4", 0.9],
              ["M16.4 -1h1.6l-1.6 1.6h1.6", 1.8],
            ] as const
          ).map(([d, delay]) => (
            <path
              key={d}
              data-vf="zz"
              style={{ animationDelay: `${delay}s` }}
              d={d}
              {...line(GRAY, 0.3)}
            />
          ))}
        </>
      );
    case "error":
      return (
        <g data-vf="orbit">
          <Star cx={5.4} cy={1.2} s={0.55} fill={GOLD} />
          <Star cx={11.6} cy={1.2} s={0.55} fill={GOLD} />
          <Star cx={8.5} cy={-0.6} s={0.55} fill={GOLD} />
        </g>
      );
    default:
      return null;
  }
}

/** One of Void Code's own figures in a pose; a drop of sweat when the session worries. */
export function VoidFigure({
  kind,
  pose,
  mood,
  label,
}: {
  kind: OwnFigure;
  pose: FigurePose;
  mood: Mood;
  label: string;
}) {
  const id = useId().replace(/:/g, "");
  const ids = { gradient: `vf-g-${id}`, clip: `vf-c-${id}` };
  const spec = OWN_FIGURES[kind];
  const rig = (
    <g data-vf="rig" data-vf-pose={pose}>
      {spec.body(pose, ids)}
      {pose === "cold" ? <path d={spec.bodyPath} fill={COLD} opacity={0.28} /> : null}
      <Eyes e={spec.eyes} pose={pose} />
    </g>
  );
  return (
    <svg
      data-vf="svg"
      viewBox="0 -1.6 18 14.2"
      role="img"
      aria-label={label}
      data-void-figure={kind}
    >
      <defs>
        <linearGradient id={ids.gradient} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={GRADIENT[0]} />
          <stop offset=".55" stopColor={GRADIENT[1]} />
          <stop offset="1" stopColor={GRADIENT[2]} />
        </linearGradient>
        <clipPath id={ids.clip}>
          <rect x={4.45} y={3.15} width={8.1} height={5.8} rx={0.6} />
        </clipPath>
      </defs>
      {spec.floating ? (
        <ellipse data-vf="shadow" cx={8.5} cy={11.35} rx={2.6} ry={0.42} fill={GROUND_FLOAT} />
      ) : (
        <ellipse cx={8.5} cy={11.2} rx={5.2} ry={0.5} fill={GROUND} />
      )}
      {spec.floating ? (
        <g transform="translate(0 -1)">
          <g data-vf="float">{rig}</g>
        </g>
      ) : (
        rig
      )}
      <Overlays pose={pose} spec={spec} />
      {mood !== "calm" ? (
        <path
          data-vf="drop"
          d="M13.9 2.9c.5.7.7 1 .7 1.3a.7.7 0 0 1-1.4 0c0-.3.2-.6.7-1.3z"
          fill={SWEAT}
        />
      ) : null}
    </svg>
  );
}
