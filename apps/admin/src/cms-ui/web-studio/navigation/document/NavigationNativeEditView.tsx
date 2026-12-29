"use client";

import { ConfigProvider, useConfig } from "@payloadcms/ui";

import { CreateRetryEditView } from "../../collections/shared/document-workspace/CreateRetryEditView";

import type { DocumentViewClientProps } from "payload";

export function NavigationNativeEditView(props: DocumentViewClientProps) {
  const { config } = useConfig();

  const collections = config.collections.map((collection) =>
    collection.slug === "navigation"
      ? { ...collection, disableDuplicate: true }
      : collection,
  );

  return (
    <ConfigProvider config={{ ...config, collections }}>
      <CreateRetryEditView {...props} collection="navigation" />
    </ConfigProvider>
  );
}
