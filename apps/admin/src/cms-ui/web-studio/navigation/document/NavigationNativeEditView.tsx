"use client";

import { SaveButton } from "@payloadcms/ui";

import { useCreateRetry } from "../../shell/web-studio-document-create";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";

import type { DocumentViewClientProps } from "payload";

export function NavigationNativeEditView(props: DocumentViewClientProps) {
  const retry = useCreateRetry();

  return (
    <NativeCollectionEditView
      {...props}
      studioCollection="navigation"
      SaveButton={retry ? <SaveButton label="Try again" /> : props.SaveButton}
    />
  );
}
