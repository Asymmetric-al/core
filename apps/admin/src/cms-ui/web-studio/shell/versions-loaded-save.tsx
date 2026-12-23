"use client";

import { useDocumentInfo } from "@payloadcms/ui";

import { isSaveCheckedCollection } from "../../../cms/stale-document";
import { isString } from "../../../../lib/value-guards";
import { usePathname } from "../routing";
import { useLoadedSave } from "./web-studio-loaded-save";
import { versionsDocumentId } from "./web-studio-document-save";

export function VersionsLoadedSave() {
  const { collectionSlug, data } = useDocumentInfo();
  const pathname = usePathname() ?? "";

  const collection = isSaveCheckedCollection(collectionSlug)
    ? collectionSlug
    : null;

  const id = collection ? versionsDocumentId(pathname, collection) : null;
  const savedAt: unknown = data?.updatedAt;

  useLoadedSave(collection, id, isString(savedAt) ? savedAt : null);

  return null;
}
