import { ServerFunctionsContext, useServerFunctions } from "@payloadcms/ui";
import { useMemo } from "react";

import { isSaveCheckedCollection } from "../../../../../cms/stale-document";
import { loadedSaveKey } from "../../../shell/web-studio-loaded-save";
import {
  readForm,
  readSavedForm,
  withoutOlderText,
} from "../../../shell/web-studio-sent-form";

import type { ServerFunctionsContextType } from "@payloadcms/ui";
import type { ReactNode } from "react";

type GetFormState = ServerFunctionsContextType["getFormState"];

function keepingTypedText(getFormState: GetFormState): GetFormState {
  return async (request) => {
    const answer = await getFormState(request);
    const { collectionSlug, data, formState, id, schemaPath } = request;

    if (
      !answer.state ||
      !formState ||
      id === undefined ||
      schemaPath !== collectionSlug ||
      !isSaveCheckedCollection(collectionSlug)
    ) {
      return answer;
    }

    const key = loadedSaveKey(collectionSlug, String(id));
    const current = readForm(key);

    return current
      ? {
          ...answer,
          state: withoutOlderText(
            answer.state,
            data ? readSavedForm(key, data) : formState,
            current,
          ),
        }
      : answer;
  };
}

export function DocumentTypedText({ children }: { children: ReactNode }) {
  const functions = useServerFunctions();

  const value = useMemo(
    () => ({
      ...functions,
      getFormState: keepingTypedText(functions.getFormState),
    }),
    [functions],
  );

  return (
    <ServerFunctionsContext value={value}>{children}</ServerFunctionsContext>
  );
}
