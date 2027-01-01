"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export function Landing({
  id,
  arrival = true,
  children,
}: {
  id?: string;
  arrival?: object | boolean;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (arrival !== false) {
      heading.current?.focus();
    }
  }, [arrival]);

  return (
    <h2
      ref={heading}
      id={id}
      tabIndex={-1}
      className="text-lg font-semibold outline-none"
    >
      {children}
    </h2>
  );
}
