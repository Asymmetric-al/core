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

import { useTopDrawer } from "../../shell/web-studio-leave-question";
import {
  loadedSaveKey,
  readLoadedSave,
} from "../../shell/web-studio-loaded-save";
import { readForm, readSavedForm } from "../../shell/web-studio-sent-form";
import {
  PageColumn,
  usePageComparison,
  ComparisonGuide,
  writtenText,
} from "./page-comparison";

import type { SaveCheckedCollection } from "../../../../cms/stale-document";

type Draft = { id: string; collection: SaveCheckedCollection };

const unsavedWork = (key: string) =>
  getDataFromFormState(readForm(key) ?? {}, true);

function WrittenText({ id, collection }: Draft) {
  const [text] = useState(() =>
    writtenText(unsavedWork(loadedSaveKey(collection, id))),
  );

  return (
    <PageColumn
      heading="Your unsaved work"
      loading={null}
      text={text}
      copyText={() => text}
    />
  );
}

function ConflictColumns({ id, collection }: Draft) {
  const menu = collection === "navigation";

  const [local] = useState(() => {
    const key = loadedSaveKey(collection, id);
    const loaded = readLoadedSave(key);
    const saved = readSavedForm(key, { updatedAt: loaded?.loadedAt });

    const original = Object.keys(saved).length
      ? getDataFromFormState(saved, true)
      : loaded?.original;

    return {
      original,
      unsaved: unsavedWork(key),
    };
  });

  const current = useQuery({
    queryKey: ["web-studio", "page-conflict", menu, id],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const response = await fetch(
        `${WEB_STUDIO_API_PATH}/web-studio/${menu ? "menu-history?menu" : "page-history?page"}=${id}&currentOnly=true`,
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

  const text = usePageComparison(
    local.original,
    current.data,
    local.unsaved,
    menu,
  );

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3">
      <ComparisonGuide text={text} />
      <PageColumn
        heading="Started from"
        loading={text.loading}
        text={text.original}
        copyText={text.copy.original}
      />
      <PageColumn
        heading="Current draft"
        loading={current.isPending ? "Loading the draft…" : text.loading}
        text={text.current}
        copyText={text.copy.current}
      />
      <PageColumn
        heading="Your unsaved work"
        loading={text.loading}
        text={text.local}
        copyText={text.copy.local}
      />
    </div>
  );
}

export function PageConflict({ id, collection }: Draft) {
  const drawer = useTopDrawer();

  if (!readForm(loadedSaveKey(collection, id))) {
    return null;
  }

  const Comparison =
    collection === "pages" || collection === "navigation"
      ? ConflictColumns
      : WrittenText;

  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline">
            Compare changes
          </Button>
        }
      />
      <DialogContent
        scrollable
        className="sm:max-w-6xl"
        portalProps={{ container: drawer }}
      >
        <DialogHeader>
          <DialogTitle>Compare changes</DialogTitle>
          <DialogDescription>
            Copy anything you want to keep before you reload. Nothing here will
            be saved automatically.
          </DialogDescription>
        </DialogHeader>
        <Comparison id={id} collection={collection} />
      </DialogContent>
    </Dialog>
  );
}
