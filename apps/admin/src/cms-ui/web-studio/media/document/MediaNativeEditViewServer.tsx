import { isString } from "../../../../../lib/value-guards";
import { readMediaEditorStatus } from "../../../../cms/tenancy/core-session";
import { editViewProps } from "../../collections/shared/document-workspace/edit-view-server-props";
import { MediaNativeEditView } from "./MediaNativeEditView";

import type { EditViewServerProps } from "../../collections/shared/document-workspace/edit-view-server-props";

export async function MediaNativeEditViewServer(props: EditViewServerProps) {
  const id: unknown = props.doc?.id;

  const [custody, view] = await Promise.all([
    isString(id) ? readMediaEditorStatus(props.initPageResult.req, id) : null,
    editViewProps("media", props),
  ]);

  return <MediaNativeEditView {...view} custody={custody} />;
}
