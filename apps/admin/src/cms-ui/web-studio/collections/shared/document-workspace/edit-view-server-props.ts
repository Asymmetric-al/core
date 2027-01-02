import { isString } from "../../../../../../lib/value-guards";
import { whoElseEdits } from "../../../../../cms/editing-endpoint";

import type { SaveCheckedCollection } from "../../../../../cms/stale-document";
import type { StudioEditViewProps } from "./NativeCollectionEditView";
import type { DocumentViewClientProps, DocumentViewServerProps } from "payload";

export type EditViewServerProps = Pick<
  DocumentViewServerProps,
  "doc" | keyof DocumentViewClientProps
> & { initPageResult: Pick<DocumentViewServerProps["initPageResult"], "req"> };

export async function editViewProps(
  collection: SaveCheckedCollection,
  props: EditViewServerProps,
): Promise<StudioEditViewProps> {
  const id: unknown = props.doc?.id;

  return {
    BeforeDocumentControls: props.BeforeDocumentControls,
    BeforeDocumentMeta: props.BeforeDocumentMeta,
    Description: props.Description,
    documentSubViewType: props.documentSubViewType,
    EditMenuItems: props.EditMenuItems,
    formState: props.formState,
    LivePreview: props.LivePreview,
    otherEditor: isString(id)
      ? await whoElseEdits(props.initPageResult.req, collection, id)
      : null,
    PreviewButton: props.PreviewButton,
    PublishButton: props.PublishButton,
    SaveButton: props.SaveButton,
    SaveDraftButton: props.SaveDraftButton,
    Status: props.Status,
    UnpublishButton: props.UnpublishButton,
    Upload: props.Upload,
    UploadControls: props.UploadControls,
    UploadFilePreview: props.UploadFilePreview,
    viewType: props.viewType,
  };
}
