"use client";

import { Text } from "recharts";
import type { BaseTickContentProps } from "recharts";

export function GroupAxisLabel({ payload, ...props }: BaseTickContentProps) {
  const label = String(payload.value);

  return (
    <g role="img">
      <title>{label}</title>
      <Text {...props} maxLines={2}>
        {label}
      </Text>
    </g>
  );
}
