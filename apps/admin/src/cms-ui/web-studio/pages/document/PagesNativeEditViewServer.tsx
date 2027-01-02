import { editViewProps } from "../../collections/shared/document-workspace/edit-view-server-props";
import { PagesNativeEditView } from "./PagesNativeEditView";

import type { EditViewServerProps } from "../../collections/shared/document-workspace/edit-view-server-props";

export async function PagesNativeEditViewServer(props: EditViewServerProps) {
  return <PagesNativeEditView {...await editViewProps("pages", props)} />;
}
