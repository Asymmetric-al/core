import { buildFormStateHandler } from "@payloadcms/ui/utilities/buildFormState";

import { withOrganizationLocks } from "./document-locks";
import { withOwnEditor } from "./own-editor";

import type { renderDocumentHandler } from "@payloadcms/ui/views/Document/handleServerFunction";

const renderDocument: typeof renderDocumentHandler = async (args) => {
  const view =
    await import("@payloadcms/ui/views/Document/handleServerFunction");

  return await view.renderDocumentHandler(args);
};

export const webStudioServerFunctions = {
  "form-state": withOrganizationLocks(buildFormStateHandler),
  "render-document": withOwnEditor(renderDocument),
};
