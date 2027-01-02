import { useAllFormFields, useFormModified, useRouter } from "@payloadcms/ui";
import {
  focusManager,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";

import { runDetached } from "../../../../../../lib/detached";
import { isSavedLater } from "../../../../../cms/stale-document";
import { lookAtEditing } from "../../../shell/web-studio-editing";
import { holdsOtherValues } from "./use-autosave-retry";

import type { EditedDocument } from "../../../shell/web-studio-editing";
import type { LoadedSave } from "../../../shell/web-studio-loaded-save";

const WHILE_HELD_MS = 30_000;
const AFTER_FIRST_CHANGE_MS = 2000;
const WHILE_TYPING_MS = 10_000;
const PAUSE_MS = 60_000;

const editingQuery = (edited: EditedDocument, loaded: LoadedSave | null) =>
  queryOptions({
    queryKey: ["web-studio", "editing", edited, loaded?.refusals],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const editing = await lookAtEditing(edited, signal);

      if (!editing) {
        throw new Error("Nobody could say who is editing");
      }

      return editing;
    },
  });

export const useIsAskingWhoEdits = (
  edited: EditedDocument,
  loaded: LoadedSave | null,
): boolean =>
  useQuery({ ...editingQuery(edited, loaded), enabled: false }).isPending;

export function useEditingLook({
  edited,
  isOpening,
  isTaking,
  loaded,
  savesByItself,
}: {
  edited: EditedDocument;
  isOpening: boolean;
  isTaking: boolean;
  loaded: LoadedSave | null;
  savesByItself: boolean;
}) {
  const isHeld = loaded?.isHeld ?? false;
  const loadedAt = loaded?.loadedAt ?? null;
  const savedAt = loaded?.editing?.savedAt;
  const question = editingQuery(edited, loaded);
  const client = useQueryClient();
  const router = useRouter();

  const { errorUpdateCount, refetch } = useQuery({
    ...question,
    enabled: loaded !== null,
    refetchInterval: isHeld && !isTaking ? WHILE_HELD_MS : false,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });

  const askAnew = useEffectEvent(async (isBack: boolean) => {
    if (isBack && loaded) {
      await client.cancelQueries({ queryKey: question.queryKey });
      await refetch();
    }
  });

  useEffect(
    () => focusManager.subscribe((isBack) => runDetached(askAnew(isBack))),
    [],
  );

  useEffect(() => {
    if (!isOpening) {
      return;
    }

    if (isSavedLater(savedAt, loadedAt)) {
      router.refresh();
    } else {
      runDetached(refetch());
    }
  }, [isOpening, loadedAt, refetch, router, savedAt]);

  const [fields] = useAllFormFields();
  const modified = useFormModified();

  const last = useRef({
    fields,
    loadedAt,
    lookedAt: 0,
    modified,
    typedAt: 0,
  });

  const second = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const { current: before } = last;
    const now = Date.now();

    const hasTyped =
      modified &&
      !isHeld &&
      (!before.modified || holdsOtherValues(before.fields, fields));

    const hasSaved = !savesByItself && before.loadedAt !== loadedAt;
    const isFirst = hasTyped && (hasSaved || now - before.typedAt > PAUSE_MS);

    const isDue =
      isFirst ||
      (hasTyped && !savesByItself && now - before.lookedAt >= WHILE_TYPING_MS);

    last.current = {
      fields,
      loadedAt: hasTyped ? loadedAt : before.loadedAt,
      lookedAt: isDue ? now : before.lookedAt,
      modified,
      typedAt: hasTyped ? now : before.typedAt,
    };

    if (isDue) {
      runDetached(refetch());
    }

    if (isFirst) {
      clearTimeout(second.current);
      second.current = setTimeout(
        () => runDetached(refetch()),
        AFTER_FIRST_CHANGE_MS,
      );
    }
  }, [fields, isHeld, loadedAt, modified, refetch, savesByItself]);

  useEffect(() => () => clearTimeout(second.current), []);

  return errorUpdateCount > 0;
}
