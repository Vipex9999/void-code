// Void Code: one name per limit, in the token bar, in the card beside the chat and on the usage page. T3 Code calls the
// 5-hour limit "Session" and the weekly one "Weekly" everywhere, in English only; next to the context window "Session"
// reads as if it were about the open thread.
import type { useGT } from "gt-react";

interface NamedWindow {
  readonly label: string;
  readonly windowDurationMins?: number | undefined;
}

/** "5 h", "Week", "Day", "Month"; a window with a name of its own (a model, a plan) keeps it. */
export function voidLimitName(gt: ReturnType<typeof useGT>, window: NamedWindow): string {
  switch (window.label) {
    case "Session": {
      const minutes = window.windowDurationMins ?? 300;
      return minutes % 60 === 0 ? gt`${{ hours: minutes / 60 }} h` : window.label;
    }
    case "Weekly":
      return gt`Week`;
    case "Daily":
      return gt`Day`;
    case "Monthly":
      return gt`Month`;
    default:
      return window.label;
  }
}
