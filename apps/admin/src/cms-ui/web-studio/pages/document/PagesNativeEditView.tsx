"use client";

import { DocumentTypedText } from "../../collections/shared/document-workspace/document-typed-text";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";

import type { DocumentViewClientProps } from "payload";

export function PagesNativeEditView(props: DocumentViewClientProps) {
  return (
    <DocumentTypedText>
      <NativeCollectionEditView {...props} studioCollection="pages" />
    </DocumentTypedText>
  );
}
