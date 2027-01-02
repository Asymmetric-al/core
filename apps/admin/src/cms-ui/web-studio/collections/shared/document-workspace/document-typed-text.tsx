import {
  ServerFunctionsContext,
  useForm,
  useServerFunctions,
} from "@payloadcms/ui";
import { deepCopyObjectSimpleWithoutReactComponents } from "payload/shared";
import { createContext, use, useId, useLayoutEffect, useMemo } from "react";

import { retrySavedDrawer } from "./document-first-save";
import { isSaveCheckedCollection } from "../../../../../cms/stale-document";
import { loadedSaveKey } from "../../../shell/web-studio-loaded-save";
import {
  changedLists,
  fieldsInLists,
  openForm,
  readForm,
  readSavedForm,
  withoutOlderText,
} from "../../../shell/web-studio-sent-form";

import type { ServerFunctionsContextType } from "@payloadcms/ui";
import type { ReactNode } from "react";

type GetFormState = ServerFunctionsContextType["getFormState"];

type Editor = {
  getFormState: GetFormState;
  formId: string;
};

const LOST_CHECKS_ALLOWED = 1;
const RETRY_PAUSE_MS = 1000;

const DocumentEditor = createContext<Editor | null>(null);

export function useDocumentFields(saveKey: string | null) {
  const editor = use(DocumentEditor);
  const { getFields } = useForm();

  useLayoutEffect(() => {
    const closeEditor = editor ? openForm(editor.formId, getFields) : null;
    const close = saveKey ? openForm(saveKey, getFields) : null;

    return () => {
      closeEditor?.();
      close?.();
    };
  }, [editor, getFields, saveKey]);
}

function keepingTypedText({ getFormState, formId }: Editor): GetFormState {
  return async (request) => {
    const answer = await getFormState(request);
    const { collectionSlug, data, formState, id, schemaPath, signal } = request;

    if (
      !answer.state ||
      !formState ||
      schemaPath !== collectionSlug ||
      !isSaveCheckedCollection(collectionSlug)
    ) {
      return answer;
    }

    let sent =
      data && id !== undefined
        ? readSavedForm(loadedSaveKey(collectionSlug, String(id)), data)
        : formState;

    let { state } = answer;
    let lost = 0;
    let current = readForm(formId);

    while (current) {
      const lists = changedLists(sent, current);
      const kept = withoutOlderText(state, sent, current, lists);

      if (!lists.length || lost > LOST_CHECKS_ALLOWED || signal?.aborted) {
        return { ...answer, state: kept };
      }

      const next = await getFormState({
        ...request,
        data: undefined,
        formState: deepCopyObjectSimpleWithoutReactComponents(current, {
          excludeFiles: true,
        }),
        checkForStaleData: false,
        originalUpdatedAt: undefined,
        returnLivePreviewURL: false,
        returnLockStatus: false,
        returnPreviewURL: false,
        updateLastEdited: false,
      });

      if (next.state) {
        state = { ...kept, ...fieldsInLists(next.state, lists) };
        sent = current;
      } else {
        lost += 1;

        if (lost <= LOST_CHECKS_ALLOWED) {
          await new Promise((resolve) => {
            setTimeout(resolve, RETRY_PAUSE_MS);
          });
        }
      }

      current = readForm(formId);
    }

    return answer;
  };
}

export function DocumentTypedText({ children }: { children: ReactNode }) {
  const functions = useServerFunctions();
  const parent = use(DocumentEditor);
  const getFormState = parent?.getFormState ?? functions.getFormState;
  const formId = useId();

  const editor = useMemo(
    () => ({ getFormState, formId }),
    [getFormState, formId],
  );

  const value = useMemo(
    () => ({
      ...functions,
      getFormState: keepingTypedText(editor),
      renderDocument: parent
        ? functions.renderDocument
        : retrySavedDrawer(functions.renderDocument),
    }),
    [editor, functions, parent],
  );

  return (
    <DocumentEditor value={editor}>
      <ServerFunctionsContext value={value}>{children}</ServerFunctionsContext>
    </DocumentEditor>
  );
}
