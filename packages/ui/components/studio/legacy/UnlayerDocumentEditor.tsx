"use client";

import { LegacyUnlayerEmailEditor } from "./UnlayerEmailEditor";
import type {
  LegacyUnlayerEmailEditorProps,
  LegacyUnlayerEditorHandle,
} from "./UnlayerEmailEditor";

export type LegacyUnlayerDocumentEditorHandle = LegacyUnlayerEditorHandle;

export type LegacyUnlayerDocumentEditorProps = Omit<
  LegacyUnlayerEmailEditorProps,
  "mode"
>;

export function LegacyUnlayerDocumentEditor(
  props: LegacyUnlayerDocumentEditorProps,
) {
  return <LegacyUnlayerEmailEditor {...props} mode="document" />;
}

export default LegacyUnlayerDocumentEditor;
