import {
  useAllFormFields,
  useDocumentInfo,
  useForm,
  useFormModified,
} from "@payloadcms/ui";
import { useEffect, useEffectEvent, useLayoutEffect, useReducer } from "react";
import { z } from "zod";

import { isSavedLater } from "../../../../../cms/stale-document";
import {
  isAnswerAwaited,
  noteDeletion,
  passOverPageData,
  resumeSave,
  takePageData,
} from "../../../shell/web-studio-loaded-save";
import { resumeMenuRestore } from "../../../shell/web-studio-document-save";
import { useSavedTexts } from "../../../shell/web-studio-saved-texts";
import { readSavedForm } from "../../../shell/web-studio-sent-form";
import { holdsOtherValues } from "./use-autosave-retry";

import type { Deletion } from "../../../shell/web-studio-loaded-save";
import type { RecordedText } from "../../../shell/web-studio-saved-texts";
import type { FormState } from "payload";
import type { RefObject } from "react";

export type DocumentText = {
  readonly documentId: number | string | undefined;
  readonly form: Pick<
    ReturnType<typeof useForm>,
    "dispatchFields" | "setModified"
  > | null;
  readonly hasLeft: boolean;
  readonly isModified: boolean;
  readonly saveKey: string | null;
  readonly stored: RecordedText | null;
  readonly typed: RecordedText | null;
};

export const NO_DOCUMENT_TEXT: DocumentText = {
  documentId: undefined,
  form: null,
  hasLeft: false,
  isModified: false,
  saveKey: null,
  stored: null,
  typed: null,
};

const pageSavedAtSchema = z
  .looseObject({ updatedAt: z.string() })
  .transform(({ updatedAt }) => updatedAt)
  .nullable()
  .catch(null);

function asFirstValues(fields: FormState): FormState {
  return Object.fromEntries(
    Object.entries(fields).map(([path, field]) => [
      path,
      { ...field, initialValue: field.value },
    ]),
  );
}

const isUnsent = (
  { fields }: RecordedText,
  saveKey: string | null,
  savedAt: string | null,
): boolean =>
  !saveKey ||
  !savedAt ||
  holdsOtherValues(readSavedForm(saveKey, { updatedAt: savedAt }), fields);

export function DocumentTextRecord({
  deletion,
  isSending,
  onKeep,
  savedAt,
  saveKey,
  textRef,
}: {
  deletion: Deletion | null;
  isSending: boolean;
  onKeep: (keepsText: boolean) => void;
  savedAt: string | null;
  saveKey: string | null;
  textRef: RefObject<DocumentText>;
}): null {
  const { dispatchFields, setModified } = useForm();
  const [fields] = useAllFormFields();
  const modified = useFormModified();

  useEffect(() => {
    const { hasLeft, typed } = textRef.current;

    const keeps =
      deletion !== null &&
      !modified &&
      typed !== null &&
      isUnsent(typed, saveKey, savedAt);

    onKeep(keeps && deletion !== "done");

    if (keeps) {
      if (deletion === "failed") {
        setModified(true);
      }

      return;
    }

    if (deletion === "failed" && saveKey) {
      noteDeletion(saveKey, null);
    }

    const now = { fields, isSending, savedAt };
    const unsaved = hasLeft && typed?.isSending ? typed : now;

    textRef.current = {
      ...textRef.current,
      ...(modified ? { typed: unsaved } : { stored: now, typed: null }),
      form: { dispatchFields, setModified },
      isModified: modified,
      saveKey,
    };
  }, [
    deletion,
    dispatchFields,
    fields,
    isSending,
    modified,
    onKeep,
    savedAt,
    saveKey,
    setModified,
    textRef,
  ]);

  return null;
}

export function DocumentPageData({
  textRef,
}: {
  textRef: RefObject<DocumentText>;
}): null {
  const { collectionSlug, id, initialData, initialState, isInitializing } =
    useDocumentInfo();

  const savedTexts = useSavedTexts();
  const [, runEffectsNow] = useReducer((runs: number) => runs + 1, 0);

  const pageData = isInitializing ? undefined : initialState;

  const settle = useEffectEvent(() => {
    const { form, hasLeft, saveKey, ...last } = textRef.current;

    const pageSavedAt = pageSavedAtSchema.parse(initialData);
    const isSameDocument = last.documentId === id;
    const isOnScreen = isSameDocument && !hasLeft;

    const isAwaited =
      saveKey !== null &&
      pageSavedAt !== null &&
      isAnswerAwaited(saveKey, pageSavedAt);

    const typed =
      isSameDocument && (!hasLeft || last.typed?.isSending || isAwaited)
        ? last.typed
        : null;

    const received =
      isSameDocument &&
      hasLeft &&
      saveKey &&
      !resumeMenuRestore(saveKey, typed !== null)
        ? resumeSave(saveKey, typed !== null)
        : null;

    const stored = isSameDocument
      ? last.stored
      : savedTexts.read(`${collectionSlug}/${id}`);

    const kept =
      typed ??
      (stored && isSavedLater(stored.savedAt, pageSavedAt) ? stored : null);

    textRef.current = {
      ...textRef.current,
      documentId: id,
      hasLeft: false,
      stored,
      typed,
    };

    if (hasLeft || last.isModified !== (typed !== null)) {
      form?.setModified(typed !== null);
    }

    if (!kept) {
      if (saveKey && pageSavedAt) {
        takePageData(
          saveKey,
          pageSavedAt,
          collectionSlug === "pages" ? initialData : null,
        );
      }

      return;
    }

    form?.dispatchFields({
      type: "REPLACE_STATE",
      optimize: false,
      state: isOnScreen ? kept.fields : asFirstValues(kept.fields),
    });

    if (saveKey && pageSavedAt) {
      passOverPageData(saveKey, received ?? kept.savedAt, pageSavedAt);
    }
  });

  useLayoutEffect(() => {
    if (pageData) {
      runEffectsNow();
    }
  }, [pageData]);

  useLayoutEffect(
    () => () => {
      const { documentId, stored } = textRef.current;
      textRef.current = { ...textRef.current, hasLeft: true };

      if (documentId !== undefined && stored) {
        savedTexts.remember(`${collectionSlug}/${documentId}`, stored);
      }
    },
    [collectionSlug, savedTexts, textRef],
  );

  useEffect(() => {
    if (pageData) {
      settle();
    }
  }, [pageData]);

  return null;
}
