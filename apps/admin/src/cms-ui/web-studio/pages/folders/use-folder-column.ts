"use client";

import { usePreferences } from "@payloadcms/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../lib/detached";
import { WEB_STUDIO_PREF_KEYS } from "../../preferences/keys";

const CHOICE_QUERY = ["web-studio", "folder-column"];
const choiceSchema = z.object({ open: z.boolean() });

export function useFolderColumn(usesFolders: boolean | null) {
  const { getPreference, setPreference } = usePreferences();
  const client = useQueryClient();
  const id = useId();
  const [open, setOpen] = useState<boolean | null>(null);

  const { data: chosen } = useQuery({
    queryKey: CHOICE_QUERY,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const saved = await getPreference(WEB_STUDIO_PREF_KEYS.pagesFolderColumn);

      return choiceSchema.safeParse(saved).data?.open ?? null;
    },
  });

  if (open === null && usesFolders !== null && chosen !== undefined) {
    setOpen(usesFolders && chosen !== false);
  }

  function toggle() {
    const next = open !== true;

    setOpen(next);
    client.setQueryData(CHOICE_QUERY, next);
    runDetached(
      setPreference(WEB_STUDIO_PREF_KEYS.pagesFolderColumn, {
        open: next,
      }).catch(() => null),
    );
  }

  return { id, open: open === true, toggle };
}

export type FolderColumnState = ReturnType<typeof useFolderColumn>;
