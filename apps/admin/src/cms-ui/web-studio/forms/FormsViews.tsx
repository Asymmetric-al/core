"use client";

import { CreateRetryEditView } from "../collections/shared/document-workspace/CreateRetryEditView";
import { NativeCollectionListView } from "../collections/shared/list-workspace/NativeCollectionListView";

import type { NativeCollectionListViewProps } from "../collections/shared/list-workspace/NativeCollectionListView";
import type { StudioEditViewProps } from "../collections/shared/document-workspace/NativeCollectionEditView";

export function FormsListView(
  props: Omit<NativeCollectionListViewProps, "collectionSlug">,
) {
  return <NativeCollectionListView {...props} collectionSlug="forms" />;
}

export function FormsEditView(props: StudioEditViewProps) {
  return <CreateRetryEditView {...props} collection="forms" />;
}
