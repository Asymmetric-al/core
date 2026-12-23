import { WEB_STUDIO_API_PATH, WEB_STUDIO_PATH } from "@asym/auth/web-studio";
import { z } from "zod";

import {
  isSaveCheckedCollection,
  staleDocumentAnswer,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../cms/stale-document";
import {
  advanceLoadedSave,
  afterPendingSave,
  loadedSaveKey,
  readLoadedSave,
  refuseLoadedSave,
} from "./web-studio-loaded-save";

import type { SaveCheckedCollection } from "../../../cms/stale-document";

export type DocumentSave = {
  autosave: boolean;
  key: string;
};

const savedAtSchema = z.string().nullable().catch(null);

const saveAnswerSchema = z
  .object({
    doc: z.object({ updatedAt: savedAtSchema }).nullable().catch(null),
    updatedAt: savedAtSchema,
  })
  .transform(({ doc, updatedAt }) => doc?.updatedAt ?? updatedAt)
  .catch(null);

export function versionsDocumentId(
  pagePath: string,
  collection: SaveCheckedCollection,
): string | null {
  const [id, view] = pagePath
    .split(`${WEB_STUDIO_PATH}/collections/${collection}/`)
    .at(1)
    ?.split("/") ?? [undefined, undefined];

  return id && view === "versions" ? id : null;
}

export function documentSaveOf({
  method,
  pagePath,
  pathname,
  searchParams,
}: {
  method: string;
  pagePath: string;
  pathname: string;
  searchParams: URLSearchParams;
}): DocumentSave | null {
  const [collection, second, third, ...rest] = pathname
    .slice(WEB_STUDIO_API_PATH.length + 1)
    .split("/");

  if (!isSaveCheckedCollection(collection) || !second || rest.length > 0) {
    return null;
  }

  if (method === "PATCH" && third === undefined) {
    return {
      autosave: searchParams.get("autosave") === "true",
      key: loadedSaveKey(collection, second),
    };
  }

  if (method === "POST" && second === "versions" && third) {
    const id = versionsDocumentId(pagePath, collection);

    return id ? { autosave: false, key: loadedSaveKey(collection, id) } : null;
  }

  return null;
}

export function sendDocumentSave(
  { autosave, key }: DocumentSave,
  headers: Headers,
  send: (headers: Headers) => Promise<Response>,
  withoutMessage: (response: Response) => Response,
): Promise<Response> {
  return afterPendingSave(key, async () => {
    const loaded = readLoadedSave(key);

    if (autosave && loaded?.conflict) {
      return Response.json({ errors: [] }, { status: 409 });
    }

    if (loaded?.loadedAt) {
      headers.set(WEB_STUDIO_LOADED_AT_HEADER, loaded.loadedAt);
    }

    const response = await send(headers);

    if (!response.ok && response.status !== 409) {
      return response;
    }

    const answer: unknown = await response
      .clone()
      .json()
      .catch(() => null);

    if (response.ok) {
      const savedAt = saveAnswerSchema.parse(answer);

      if (savedAt) {
        advanceLoadedSave(key, loaded, savedAt);
      }

      return response;
    }

    const stale = staleDocumentAnswer.parse(answer);

    if (!stale) {
      return response;
    }

    refuseLoadedSave(key, stale);

    return autosave ? withoutMessage(response) : response;
  });
}
