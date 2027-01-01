"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export function StageHeading({
  arrives,
  children,
}: {
  arrives: boolean;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (arrives) {
      heading.current?.focus();
    }
  }, [arrives]);

  return (
    <h2
      ref={heading}
      tabIndex={-1}
      className="w-fit rounded-sm text-lg font-semibold wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
    </h2>
  );
}
