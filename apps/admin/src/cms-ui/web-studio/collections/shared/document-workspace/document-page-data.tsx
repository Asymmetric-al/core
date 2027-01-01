import {
  useAllFormFields,
  useDocumentInfo,
  useForm,
  useFormModified,
} from "@payloadcms/ui";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
} from "react";
import { z } from "zod";

import { readInstant } from "../../../../../cms/stale-document";
import {
  isAnswerAwaited,
  passOverPageData,
  resumeSave,
  takePageData,
} from "../../../shell/web-studio-loaded-save";
import { resumeMenuRestore } from "../../../shell/web-studio-document-save";
import { useSavedTexts } from "../../../shell/web-studio-saved-texts";

import type { RecordedText } from "../../../shell/web-studio-saved-texts";
import type { FormState } from "payload";
import type { RefObject } from "react";

export type DocumentText = {
  readonly documentId: number | string | undefined;
  readonly form: Pick<
    ReturnType<typeof useForm>,
    "dispatchFields" | "setModified"
  > | null;
  readonly hasAgreedToReload: boolean;
  readonly hasLeft: boolean;
  readonly isModified: boolean;
  readonly saveKey: string | null;
  readonly stored: RecordedText | null;
  readonly typed: RecordedText | null;
};

export const NO_DOCUMENT_TEXT: DocumentText = {
  documentId: undefined,
  form: null,
  hasAgreedToReload: false,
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

function isSavedLater(first: string | null, second: string | null): boolean {
  const [firstAt, secondAt] = [readInstant(first), readInstant(second)];

  return firstAt !== null && secondAt !== null && firstAt > secondAt;
}

function asFirstValues(fields: FormState): FormState {
  return Object.fromEntries(
    Object.entries(fields).map(([path, field]) => [
      path,
      { ...field, initialValue: field.value },
    ]),
  );
}

export function DocumentTextRecord({
  isSending,
  savedAt,
  saveKey,
  textRef,
}: {
  isSending: boolean;
  savedAt: string | null;
  saveKey: string | null;
  textRef: RefObject<DocumentText>;
}): null {
  const { dispatchFields, setModified } = useForm();
  const [fields] = useAllFormFields();
  const modified = useFormModified();

  useEffect(() => {
    const { form, hasLeft, stored, typed } = textRef.current;

    const remounted =
      !modified &&
      typed !== null &&
      saveKey !== null &&
      saveKey === textRef.current.saveKey &&
      form?.setModified !== setModified;

    const now = { fields, isSending, savedAt };
    const unsaved = hasLeft && typed?.isSending ? typed : now;
    const nextTyped = modified ? unsaved : null;

    textRef.current = {
      ...textRef.current,
      stored: modified || remounted ? stored : now,
      typed: remounted ? typed : nextTyped,
      form: { dispatchFields, setModified },
      isModified: modified,
      saveKey,
    };
  }, [
    dispatchFields,
    fields,
    isSending,
    modified,
    savedAt,
    saveKey,
    setModified,
    textRef,
  ]);

  return null;
}

export function DocumentPageData({
  textRef,
  takeover,
}: {
  takeover: number;
  textRef: RefObject<DocumentText>;
}): null {
  const {
    collectionSlug,
    id,
    initialData,
    initialState,
    isInitializing,
    isStale,
    setIsStale,
  } = useDocumentInfo();

  const savedTexts = useSavedTexts();
  const [, runEffectsNow] = useReducer((runs: number) => runs + 1, 0);

  const pageData = useMemo(
    () =>
      isInitializing || !initialState ? undefined : { initialState, takeover },
    [initialState, isInitializing, takeover],
  );

  const settle = useEffectEvent(() => {
    const { form, hasAgreedToReload, hasLeft, saveKey, ...last } =
      textRef.current;

    const pageSavedAt = pageSavedAtSchema.parse(initialData);
    const isSameDocument = last.documentId === id;
    const isOnScreen = isSameDocument && !hasLeft;

    const isAwaited =
      saveKey !== null &&
      pageSavedAt !== null &&
      isAnswerAwaited(saveKey, pageSavedAt);

    const typed =
      isSameDocument &&
      !hasAgreedToReload &&
      (!hasLeft || last.typed?.isSending || isAwaited)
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
      hasAgreedToReload: false,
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
    } else if (!kept.isSending && isSavedLater(pageSavedAt, kept.savedAt)) {
      setIsStale(true);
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

  useEffect(() => {
    if (!isStale) {
      return () => undefined;
    }

    return () => {
      textRef.current = { ...textRef.current, hasAgreedToReload: true };
    };
  }, [isStale, textRef]);

  return null;
}
