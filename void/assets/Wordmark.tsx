import type { SVGProps } from "react";

// Void Code: "VOID" where the mark may be wide, a prompt sign where it sits in a square icon slot.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  const wide = props.className?.includes("w-auto") ?? false;
  return wide ? (
    <svg {...props} viewBox="0 0 196 57" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M6 0 27 51 48 0M67 6H105V51H67ZM126 0V57M147 6H172L188 21V36L172 51H147Z"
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
