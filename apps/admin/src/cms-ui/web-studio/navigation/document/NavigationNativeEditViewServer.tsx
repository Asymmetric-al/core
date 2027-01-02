import { editViewProps } from "../../collections/shared/document-workspace/edit-view-server-props";
import { NavigationNativeEditView } from "./NavigationNativeEditView";

import type { EditViewServerProps } from "../../collections/shared/document-workspace/edit-view-server-props";

export async function NavigationNativeEditViewServer(
  props: EditViewServerProps,
) {
  return (
    <NavigationNativeEditView {...await editViewProps("navigation", props)} />
  );
}
