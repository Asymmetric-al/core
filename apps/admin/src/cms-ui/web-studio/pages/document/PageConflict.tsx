"use client";

import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from "@asym/ui/components/shadcn/dialog";
import { useQuery } from "@tanstack/react-query";
import { getDataFromFormState } from "payload/shared";
import { useState } from "react";
import { z } from "zod";

import {
  loadedSaveKey,
  readLoadedSave,
} from "../../shell/web-studio-loaded-save";
import { readForm, readSavedForm } from "../../shell/web-studio-sent-form";
import {
  PageColumn,
  usePageComparison,
  ReferenceGuide,
} from "./page-comparison";

function ConflictColumns({ id }: { id: string }) {
  const [local] = useState(() => {
    const key = loadedSaveKey("pages", id);
    const loaded = readLoadedSave(key);
    const saved = readSavedForm(key, { updatedAt: loaded?.loadedAt });

    const original = Object.keys(saved).length
      ? getDataFromFormState(saved, true)
      : loaded?.original;

    return {
      original,
      unsaved: getDataFromFormState(readForm(key) ?? {}, true),
    };
  });

  const current = useQuery({
    queryKey: ["web-studio", "page-conflict", id],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const response = await fetch(
        `${WEB_STUDIO_API_PATH}/web-studio/page-history?page=${id}`,
        { signal, cache: "no-store" },
      );

      if (!response.ok) {
        return null;
      }

      const { body } = await readJsonBody(response);

      return z
        .object({ current: z.record(z.string(), z.unknown()) })
        .parse(body).current;
    },
  });

  const text = usePageComparison(local.original, current.data, local.unsaved);

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3">
      {text.hasReferences ? <ReferenceGuide /> : null}
      <PageColumn heading="Started from" text={text.original} />
      <PageColumn
        heading="Current draft"
        loading={current.isPending}
        text={text.current}
      />
      <PageColumn heading="Your unsaved work" text={text.local} />
    </div>
  );
}

export function PageConflict({ id }: { id: string }) {
  if (!readForm(loadedSaveKey("pages", id))) {
    return null;
  }

  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline">
            Compare changes
          </Button>
        }
      />
      <DialogContent scrollable className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>Compare changes</DialogTitle>
          <DialogDescription>
            Copy anything you want to keep before you reload. Nothing here will
            be saved automatically.
          </DialogDescription>
        </DialogHeader>
        <ConflictColumns id={id} />
      </DialogContent>
    </Dialog>
  );
}
