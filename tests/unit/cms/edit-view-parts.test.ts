import { expect, test } from "vitest";

import { postgresAdapter } from "../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { FormsEditViewServer } from "../../../apps/admin/src/cms-ui/web-studio/forms/FormsEditViewServer";
import { MediaNativeEditViewServer } from "../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditViewServer";
import { NavigationNativeEditViewServer } from "../../../apps/admin/src/cms-ui/web-studio/navigation/document/NavigationNativeEditViewServer";
import { PagesNativeEditViewServer } from "../../../apps/admin/src/cms-ui/web-studio/pages/document/PagesNativeEditViewServer";

import type { DocumentSlots } from "../../../apps/admin/node_modules/payload/dist/index.js";

const PARTS: Required<DocumentSlots> = {
  BeforeDocumentControls: "before the buttons",
  BeforeDocumentMeta: "before the details",
  Description: "description",
  EditMenuItems: "entries of the menu",
  LivePreview: "live preview",
  PreviewButton: "preview button",
  PublishButton: "publish button",
  SaveButton: "save button",
  SaveDraftButton: "save draft button",
  Status: "status",
  UnpublishButton: "unpublish button",
  Upload: "upload",
  UploadControls: "buttons of the upload",
  UploadFilePreview: "preview of the file",
};

const payload = new BasePayload();

payload.config = await buildConfig({
  secret: "edit-view-parts-test",
  db: postgresAdapter({ pool: {} }),
  telemetry: false,
  collections: [],
});

const req = await createPayloadRequest({ payload, user: null });

test.each([
  ["page", PagesNativeEditViewServer],
  ["menu", NavigationNativeEditViewServer],
  ["page form", FormsEditViewServer],
  ["picture", MediaNativeEditViewServer],
])(
  "hands every part of the screen on to the editor of a %s",
  async (_name, View) => {
    const view = await View({
      ...PARTS,
      doc: {},
      documentSubViewType: "default",
      formState: {},
      initPageResult: { req },
      viewType: "document",
    });

    expect(view).toMatchObject({ props: PARTS });
  },
);
