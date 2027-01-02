import { isString } from "../../../../../../lib/value-guards";
import { whoElseEdits } from "../../../../../cms/editing-endpoint";

import type { SaveCheckedCollection } from "../../../../../cms/stale-document";
import type { StudioEditViewProps } from "./NativeCollectionEditView";
import type { DocumentViewServerProps } from "payload";

export type EditViewServerProps = Pick<
  DocumentViewServerProps,
  | "BeforeDocumentMeta"
  | "Description"
  | "EditMenuItems"
  | "LivePreview"
  | "SaveButton"
  | "SaveDraftButton"
  | "doc"
  | "documentSubViewType"
  | "formState"
  | "viewType"
> & { initPageResult: Pick<DocumentViewServerProps["initPageResult"], "req"> };

export async function editViewProps(
  collection: SaveCheckedCollection,
  props: EditViewServerProps,
): Promise<StudioEditViewProps> {
  const id: unknown = props.doc?.id;

  return {
    BeforeDocumentMeta: props.BeforeDocumentMeta,
    Description: props.Description,
    documentSubViewType: props.documentSubViewType,
    EditMenuItems: props.EditMenuItems,
    formState: props.formState,
    LivePreview: props.LivePreview,
    otherEditor: isString(id)
      ? await whoElseEdits(props.initPageResult.req, collection, id)
      : null,
    SaveButton: props.SaveButton,
    SaveDraftButton: props.SaveDraftButton,
    viewType: props.viewType,
  };
}
