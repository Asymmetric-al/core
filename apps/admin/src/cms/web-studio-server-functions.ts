import { buildFormStateHandler } from "@payloadcms/ui/utilities/buildFormState";
import { UnauthorizedError } from "payload";

import { withOrganizationLocks } from "./document-locks";
import { withOwnEditor } from "./own-editor";
import { boundedListQuery, boundedSearch } from "./web-studio-native-list";

import type { renderDocumentHandler } from "@payloadcms/ui/views/Document/handleServerFunction";
import type { renderListHandler } from "@payloadcms/ui/views/List/handleServerFunction";

const renderBoundedDocument: typeof renderDocumentHandler = async (args) => {
  const view =
    await import("@payloadcms/ui/views/Document/handleServerFunction");

  return await view.renderDocumentHandler({
    ...args,
    searchParams: boundedSearch(args.searchParams ?? {}),
  });
};

const renderBoundedList: typeof renderListHandler = async (args) => {
  const { payload, user } = args.req;

  if (!user) {
    throw new UnauthorizedError();
  }

  const query = await boundedListQuery({
    payload,
    query: { ...args.query },
    slug: args.collectionSlug,
    userId: user.id,
  });

  const view = await import("@payloadcms/ui/views/List/handleServerFunction");

  return await view.renderListHandler({ ...args, query });
};

export const webStudioServerFunctions = {
  "form-state": withOrganizationLocks(buildFormStateHandler),
  "render-document": withOwnEditor(renderBoundedDocument),
  "render-list": renderBoundedList,
};
