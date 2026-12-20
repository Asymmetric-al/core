"use client";

import { DropdownMenu } from "@asym/ui/components/shadcn/dropdown-menu";
import { createContext, use } from "react";

import { usePausedOpen } from "../hooks/use-paused-open";

import type { ComponentProps } from "react";

const OverlaysPaused = createContext(false);

export const PausedOverlays = OverlaysPaused.Provider;

export function PausableDropdownMenu(
  props: Omit<ComponentProps<typeof DropdownMenu>, "open" | "onOpenChange">,
) {
  const [open, setOpen] = usePausedOpen(use(OverlaysPaused));

  return <DropdownMenu {...props} open={open} onOpenChange={setOpen} />;
}
