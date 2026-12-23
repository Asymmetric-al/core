"use client";

import { Text } from "recharts";
import type { BaseTickContentProps } from "recharts";

export function GroupAxisLabel({ payload, ...props }: BaseTickContentProps) {
  return (
    <Text {...props} maxLines={2}>
      {String(payload.value)}
    </Text>
  );
}
