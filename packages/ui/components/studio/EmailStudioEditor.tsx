"use client";

import type {
  EmailStudioDesignDocument,
  EmailStudioEditorHandle,
  EmailStudioExportResult,
} from "@asym/email/email-builder-types";
import type { EmailJsonObject } from "@asym/email/types";
import type { Ref } from "react";

import { ReactEmailEditor } from "./ReactEmailEditor";

export interface EmailStudioEditorProps {
  initialDesign?: EmailStudioDesignDocument | string | null;
  templateId?: string | null;
  className?: string;
  /** Shows the email without letting anyone change it. */
  readOnly?: boolean;
  onReady?: () => void;
  onDesignUpdate?: (design: EmailJsonObject) => void;
  onExport?: (result: EmailStudioExportResult) => void;
  ref?: Ref<EmailStudioEditorHandle>;
}

/**
 * Email Studio editor surface.
 *
 * React Email is the only Email Studio editor. Unlayer remains only for PDF
 * Studio (`LegacyUnlayerDocumentEditor` in `legacy/`) and for reading legacy
 * `builder='unlayer'` templates outside the visual editor.
 */
export function EmailStudioEditor({
  initialDesign,
  templateId,
  className,
  readOnly,
  onReady,
  onDesignUpdate,
  onExport,
  ref,
}: EmailStudioEditorProps) {
  return (
    <ReactEmailEditor
      ref={ref}
      initialDesign={initialDesign}
      templateId={templateId}
      className={className}
      readOnly={readOnly}
      onReady={onReady}
      onDesignUpdate={onDesignUpdate}
      onExport={onExport}
    />
  );
}

export default EmailStudioEditor;
