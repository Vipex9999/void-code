import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

/** Void Code's brand gold, the one accent the mark has in every theme. */
const GOLD = "#E0A74E";

/** Void Code: "VOID" in a title, a prompt sign where the mark is an icon among others (`compact`). */
export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
  readonly compact?: boolean;
}) {
  const ink = {
    color: props.color,
    colorClassName: props.colorClassName,
    stroke: "currentColor",
    fill: "none",
  } as const;
  if (props.compact) {
    return (
      <Svg height={props.height} width={props.height} viewBox="6 8 54 48">
        <ThemedPath {...ink} d="M10 14 32 32 10 50M38 50H56" strokeWidth={8} />
      </Svg>
    );
  }
  return (
    <Svg
      accessibilityLabel="VOID"
      height={props.height}
      width={(props.height * 196) / 57}
      viewBox="0 0 196 57"
    >
      <Path d="M6 0 27 51 48 0" stroke={GOLD} fill="none" strokeWidth={12} strokeLinejoin="bevel" />
      <ThemedPath
        {...ink}
        d="M67 6H105V51H67ZM126 0V57M147 6H172L188 21V36L172 51H147Z"
        strokeWidth={12}
        strokeLinejoin="bevel"
      />
    </Svg>
  );
}
