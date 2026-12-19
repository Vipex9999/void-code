// Void Code's shared building blocks (Z4, the guide is Void_Code_Design_Grundlagen in the vault): the rules as data,
// so every Void part draws a symbol, a state or a notice the same way.

/** A Lucide symbol without a box: grey while something is off, gold once it is on (I3). */
export function voidIconClass(on: boolean): string {
  return on ? "text-void-gold-foreground" : "text-muted-foreground";
}

/** A state is quiet text with a dot; colour only when the user has to do something. */
export type VoidTone = "quiet" | "needs-you";

export function voidStatusDotClass(tone: VoidTone): string {
  return tone === "needs-you" ? "bg-warning" : "bg-muted-foreground/50";
}

export function voidStatusTextClass(tone: VoidTone): string {
  return tone === "needs-you" ? "text-foreground" : "text-muted-foreground";
}

/** A notice above the composer or in settings: only one that needs the user takes T3 Code's warning look. */
export function voidNoticeVariant(tone: VoidTone): "warning" | "default" {
  return tone === "needs-you" ? "warning" : "default";
}

/** Short, quiet motion; none at all when Windows says "animations off". */
export const VOID_MOTION = "transition-opacity duration-150 ease-out motion-reduce:transition-none";
