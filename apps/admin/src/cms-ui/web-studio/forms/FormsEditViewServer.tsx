import { editViewProps } from "../collections/shared/document-workspace/edit-view-server-props";
import { FormsEditView } from "./FormsViews";

import type { EditViewServerProps } from "../collections/shared/document-workspace/edit-view-server-props";

export async function FormsEditViewServer(props: EditViewServerProps) {
  return <FormsEditView {...await editViewProps("forms", props)} />;
}
