"use client";

import { useState } from "react";

export function usePausedOpen(paused: boolean) {
  const [open, setOpen] = useState(false);

  if (paused && open) {
    setOpen(false);
  }

  return [open && !paused, setOpen] as const;
}
