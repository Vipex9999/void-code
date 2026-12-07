import { type SVGProps, useId } from "react";

// Void Code: "VOID" where the mark may be wide, a prompt sign where it sits in a square icon slot.
// In the default design the V is gold with a faint metal sheen (void-theme.css); every other design sets
// the --void-wordmark-* colours to currentColor, so there the whole word keeps the text colour.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  const wide = props.className?.includes("w-auto") ?? false;
  const sheen = `void-v-${useId().replace(/[^\w-]/g, "")}`;
  return wide ? (
    <svg {...props} viewBox="0 0 196 57" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id={sheen} x1="0" y1="0" x2="0" y2="57" gradientUnits="userSpaceOnUse">
          <stop offset="0" style={{ stopColor: "var(--void-wordmark-light, currentColor)" }} />
          <stop offset="0.55" style={{ stopColor: "var(--void-wordmark-accent, currentColor)" }} />
          <stop offset="1" style={{ stopColor: "var(--void-wordmark-deep, currentColor)" }} />
        </linearGradient>
      </defs>
      <path d="M6 0 27 51 48 0" stroke={`url(#${sheen})`} strokeWidth={12} strokeLinejoin="bevel" />
      <path
        d="M67 6H105V51H67ZM126 0V57M147 6H172L188 21V36L172 51H147Z"
        stroke="currentColor"
        strokeWidth={12}
        strokeLinejoin="bevel"
      />
    </svg>
  ) : (
    <svg {...props} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M10 14 32 32 10 50M38 50H56" stroke="currentColor" strokeWidth={8} />
    </svg>
  );
}
