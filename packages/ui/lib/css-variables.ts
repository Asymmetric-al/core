import type { CSSProperties } from "react";

export type CssVariableStyle = CSSProperties &
  Partial<Record<`--${string}`, string | number>>;
