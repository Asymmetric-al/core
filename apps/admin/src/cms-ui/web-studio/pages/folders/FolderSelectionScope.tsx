"use client";

import { useSelection } from "@payloadcms/ui";
import { useLayoutEffect, useRef } from "react";
import { z } from "zod";

const noSelection = z.literal("none");

export function FolderSelectionScope({ scope }: { scope: string }) {
  const { selectAll, selectedIDs, toggleAll } = useSelection();
  const previous = useRef(scope);

  useLayoutEffect(() => {
    const hasSelection = !noSelection.safeParse(selectAll).success;
    const pendingSelection = !hasSelection && selectedIDs.length > 0;

    if (previous.current === scope || pendingSelection) {
      return;
    }

    previous.current = scope;

    if (hasSelection) {
      toggleAll();
    }
  }, [scope, selectAll, selectedIDs, toggleAll]);

  return null;
}
