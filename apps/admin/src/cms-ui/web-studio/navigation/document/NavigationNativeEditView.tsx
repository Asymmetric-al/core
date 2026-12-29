"use client";

import { ConfigProvider, useConfig, useDocumentInfo } from "@payloadcms/ui";

import { isString } from "../../../../../lib/value-guards";
import { CreateRetryEditView } from "../../collections/shared/document-workspace/CreateRetryEditView";

import type { DocumentViewClientProps } from "payload";

export function NavigationNativeEditView(props: DocumentViewClientProps) {
  const { config } = useConfig();
  const { id } = useDocumentInfo();

  const collections = config.collections.map((collection) =>
    collection.slug === "navigation"
      ? {
          ...collection,
          disableDuplicate: true,
          fields: collection.fields.map((field) => {
            if (
              !isString(id) ||
              field.type !== "select" ||
              field.name !== "purpose" ||
              !field.admin
            ) {
              return field;
            }

            return { ...field, admin: { ...field.admin, readOnly: true } };
          }),
        }
      : collection,
  );

  return (
    <ConfigProvider config={{ ...config, collections }}>
      <CreateRetryEditView {...props} collection="navigation" />
    </ConfigProvider>
  );
}
