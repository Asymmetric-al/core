"use client";

import { CreateRetryEditView } from "../../collections/shared/document-workspace/CreateRetryEditView";

import type { DocumentViewClientProps } from "payload";

export function NavigationNativeEditView(props: DocumentViewClientProps) {
  return <CreateRetryEditView {...props} collection="navigation" />;
}
