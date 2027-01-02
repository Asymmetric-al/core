import { registerHooks } from "node:module";

import { isValidElement } from "react";
import { z } from "zod";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import * as richTextClient from "../../../../apps/admin/node_modules/@payloadcms/richtext-lexical/dist/exports/client/index.js";
import { RscEntryLexicalField } from "../../../../apps/admin/node_modules/@payloadcms/richtext-lexical/dist/field/rscEntry.js";
import { buildFormState } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/buildFormState.js";
import {
  BasePayload,
  buildConfig,
  createClientConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { isCallable } from "../../../../apps/admin/lib/value-guards";
import {
  ConfirmationPage,
  FormBuilder,
} from "../../../../apps/admin/src/cms-ui/web-studio/forms/FormBuilder";
import { FormPicker } from "../../../../apps/admin/src/cms-ui/web-studio/forms/FormPicker";
import { PicturePicker } from "../../../../apps/admin/src/cms-ui/web-studio/media/PicturePicker";
import { NavigationItemsField } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/NavigationItemsField";
import { ArticleDateField } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/ArticleDateField";
import { PageAddressField } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageAddressField";
import { PageVideo } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageVideo";
import { UndoSectionRemoval } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/UndoSectionRemoval";
import { StudioSiteField } from "../../../../apps/admin/src/cms-ui/web-studio/sites/StudioSiteField";
import { Forms } from "../../../../apps/admin/src/cms/collections/forms";
import { Media } from "../../../../apps/admin/src/cms/collections/media";
import { Navigation } from "../../../../apps/admin/src/cms/collections/navigation";
import { Pages } from "../../../../apps/admin/src/cms/collections/pages";
import { withOrganizationLocks } from "../../../../apps/admin/src/cms/document-locks";
import { pageEditor } from "../../../../apps/admin/src/cms/page-editor";

import type {
  Data,
  FormState,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type { EditedCollection, Values } from "./web-studio-editing-server";
import type { ComponentProps, ReactNode } from "react";

registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith(".css")
      ? { format: "module", shortCircuit: true, source: "" }
      : nextLoad(url, context),
});

const components = new Map(
  Object.entries<unknown>({
    ...richTextClient,
    ArticleDateField,
    ConfirmationPage,
    FormBuilder,
    FormPicker,
    NavigationItemsField,
    PageAddressField,
    PageVideo,
    PicturePicker,
    RscEntryLexicalField,
    StudioSiteField,
    UndoSectionRemoval,
  }),
);

const importedName = (path: string | symbol) =>
  String(path).split("#")[1] ?? "";

function importedComponent(path: string | symbol) {
  const component = components.get(importedName(path));

  return isCallable(component) && component !== RscEntryLexicalField
    ? Object.assign(component, {
        $$typeof: Symbol.for("react.client.reference"),
      })
    : component;
}

const payload = new BasePayload();

payload.config = await buildConfig({
  secret: "studio-real-fields-test",
  db: postgresAdapter({ pool: {} }),
  telemetry: false,
  editor: pageEditor,
  routes: { admin: "/web-studio", api: "/web-studio/api" },
  collections: [
    Pages,
    Navigation,
    Media,
    Forms,
    ...["site-presentations", "tenants"].map((slug) => ({
      slug,
      fields: [{ name: "label", type: "text" as const }],
    })),
  ],
});

payload.logger = getLogger();

payload.importMap = new Proxy(
  {},
  {
    get: (_map, path) => importedComponent(path),
    has: (_map, path) => components.has(importedName(path)),
  },
);

for (const config of payload.config.collections) {
  payload.collections[config.slug] = { config, customIDType: undefined };
}

const req = await createPayloadRequest({ payload, user: null });

const askedIds = z.object({
  and: z.tuple(
    [z.object({ id: z.object({ in: z.array(z.string()) }) })],
    z.unknown(),
  ),
});

Object.assign(payload, {
  db: { drizzle: { execute: async () => ({ rows: [] }) } },
  find: async ({ where }: { where?: unknown }) => ({
    docs: askedIds.parse(where).and[0].id.in.map((id) => ({ id })),
  }),
});

const editor = {
  id: "00000000-0000-4000-8000-0000000000c1",
  collection: "principal-links" as const,
  tenantId: "44444444-4444-4444-8444-444444444444",
};

const editorRequest = await createPayloadRequest({ payload, user: editor });

export const realConfig = createClientConfig({
  config: payload.config,
  i18n: req.i18n,
  importMap: payload.importMap,
  user: true,
});

type RichTextProps = ComponentProps<typeof RscEntryLexicalField>;

async function shownField(field: ReactNode): Promise<ReactNode> {
  if (!isValidElement<{ children?: ReactNode }>(field)) {
    return await field;
  }

  const inner = field.props.children;

  if (
    !isValidElement<RichTextProps>(inner) ||
    inner.type !== RscEntryLexicalField
  ) {
    return field;
  }

  const Frame = field.type;

  return (
    <Frame {...field.props}>{await RscEntryLexicalField(inner.props)}</Frame>
  );
}

const requestSchema = z.object({
  id: z.string().optional(),
  collectionSlug: z.enum(["forms", "media", "navigation", "pages"]),
  data: z.record(z.string(), z.unknown()).optional(),
  formState: z.record(z.string(), z.looseObject({})).optional(),
  renderAllFields: z.boolean().optional(),
  skipValidation: z.boolean().optional(),
});

export async function answerFormState(
  args: unknown,
): Promise<{ state: FormState }> {
  const { collectionSlug, data, ...asked } = requestSchema.parse(
    structuredClone(args),
  );

  const { state } = await buildFormState({
    ...asked,
    collectionSlug,
    data,
    docPermissions: { create: true, fields: true, read: true, update: true },
    docPreferences: { fields: {} },
    operation: asked.id ? "update" : "create",
    req,
    schemaPath: collectionSlug,
    skipClientConfigAuth: true,
  });

  for (const { customComponents } of Object.values(state)) {
    if (customComponents?.Field !== undefined) {
      customComponents.Field = await shownField(customComponents.Field);
    }
  }

  return { state };
}

const editorStateSchema = requestSchema
  .pick({ id: true, collectionSlug: true })
  .extend({
    checkForStaleData: z.boolean().optional(),
    originalUpdatedAt: z.string().optional(),
    returnLockStatus: z.boolean().optional(),
    updateLastEdited: z.boolean().optional(),
  });

type EditorStateArgs = z.infer<typeof editorStateSchema> & {
  req: typeof editorRequest;
};

type HasNewer = (
  collection: EditedCollection,
  id: string,
  loadedAt: string,
) => boolean;

export const answerOpenEditor =
  (hasNewer: HasNewer) =>
  async (
    args: unknown,
  ): Promise<{ staleDataState: { isStale: boolean }; state: FormState }> => {
    const answer = withOrganizationLocks(async (asked: EditorStateArgs) => {
      const { id, checkForStaleData, collectionSlug, originalUpdatedAt } =
        asked;

      const isStale =
        id !== undefined &&
        originalUpdatedAt !== undefined &&
        checkForStaleData === true &&
        hasNewer(collectionSlug, id, originalUpdatedAt);

      return { ...(await answerFormState(args)), staleDataState: { isStale } };
    });

    return await answer({
      ...editorStateSchema.parse(args),
      req: editorRequest,
    });
  };

export async function realFields(
  collectionSlug: EditedCollection,
  id: string,
  values: Values,
): Promise<FormState> {
  const data: Data = { ...values, id };

  const { state } = await answerFormState({
    id,
    collectionSlug,
    data,
    renderAllFields: true,
  });

  return state;
}

export const richText = (text: string) => ({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          {
            type: "text",
            detail: 0,
            format: 0,
            mode: "normal",
            style: "",
            text,
            version: 1,
          },
        ],
        direction: null,
        format: "",
        indent: 0,
        version: 1,
      },
    ],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  },
});
