import { isString } from "../../../../../lib/value-guards";
import { readMediaEditorStatus } from "../../../../cms/tenancy/core-session";
import { MediaNativeEditView } from "./MediaNativeEditView";

import type { DocumentViewServerProps } from "payload";

type MediaNativeEditViewServerProps = Pick<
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

export async function MediaNativeEditViewServer(
  props: MediaNativeEditViewServerProps,
) {
  const id: unknown = props.doc?.id;

  const custody = isString(id)
    ? await readMediaEditorStatus(props.initPageResult.req, id)
    : null;

  return (
    <MediaNativeEditView
      custody={custody}
      documentSubViewType={props.documentSubViewType}
      formState={props.formState}
      viewType={props.viewType}
      BeforeDocumentMeta={props.BeforeDocumentMeta}
      Description={props.Description}
      EditMenuItems={props.EditMenuItems}
      LivePreview={props.LivePreview}
      SaveButton={props.SaveButton}
      SaveDraftButton={props.SaveDraftButton}
    />
  );
}
