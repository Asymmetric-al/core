"use client";

import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { useEffect, useLayoutEffect, useReducer } from "react";

import type { ReactNode } from "react";

function ShownPage({ children }: { children: ReactNode }) {
  const [isShown, tell] = useReducer(
    (_: boolean, event: "shown" | "hidden") => event === "shown",
    true,
  );

  useLayoutEffect(() => tell("shown"), []);
  useEffect(() => () => tell("hidden"), []);

  return isShown ? children : null;
}

export function WebStudioShownPage({ children }: { children: ReactNode }) {
  const { bfcacheId } = useTenantRouter();

  return <ShownPage key={bfcacheId}>{children}</ShownPage>;
}
