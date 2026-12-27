"use client";

import {
  nativePreviewAnswerSchema,
  nativeRenderAnswerSchema,
  pdfTemplateAnswerSchema,
  pdfTemplatesAnswerSchema,
} from "@asym/api/pdf-templates/answers";
import type { PdfTemplateRowAnswer } from "@asym/api/pdf-templates/answers";
import type { EmailStudioFullConfig } from "@asym/config/email-studio";
import type { PDFStudioFullConfig } from "@asym/config/pdf-studio";
import {
  isTransientLoadFailure,
  readLoadFailure,
} from "@asym/database/load-failure";
import type { LoadFailure } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import {
  DocumentTemplateV1Schema,
  starterPdfTemplateFixtureByCategory,
} from "@asym/pdf-template-schema";
import type {
  DocumentTemplateV1,
  TemplateCategory,
} from "@asym/pdf-template-schema";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  ShortcutHint,
  useShortcut,
  useShortcutHint,
} from "@asym/ui/components/primitives/shortcut";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@asym/ui/components/shadcn/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuShortcut,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@asym/ui/components/shadcn/empty";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Separator } from "@asym/ui/components/shadcn/separator";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { LegacyUnlayerDocumentEditor } from "@asym/ui/components/studio/legacy/UnlayerDocumentEditor";
import { PDFStudioConfigBadge } from "@asym/ui/components/studio/PDFStudioSetupStatus";
import { cn } from "@asym/ui/lib/utils";
import {
  FileText,
  Save,
  Download,
  ChevronRight,
  FileCode,
  Undo2,
  Redo2,
  MoreHorizontal,
  Copy,
  Trash2,
  FolderOpen,
  Plus,
  Check,
  Maximize2,
  Minimize2,
  Sparkles,
  FileDown,
  AlertCircle,
} from "lucide-react";
import React, {
  useRef,
  useState,
  useCallback,
  useEffect,
  useId,
  useReducer,
} from "react";
import { toast } from "sonner";
import { z } from "zod";

import { NativePdfDocumentBuilderSection } from "./native-pdf-document-builder-section";
import type { NativePreviewState } from "./native-pdf-document-builder-section";
import {
  FREE_MODE_PDF_EXPORT_NOTE,
  isUnlayerPdfExportBlocked,
  runUnlayerPdfExport,
} from "./pdf-export";
import { nativeRenderFeedback } from "./pdf-native-feedback";
import { hasClipboardWriteText, runDetached } from "../_lib/route-guards";
import { useLatestCallback } from "../_lib/use-latest-callback";
import {
  StudioDiscardDialog,
  useStudioDiscardGuard,
} from "../../../features/studios/studio-discard-guard";
import { useStudioSaveShortcut } from "../../../features/studios/studio-save-shortcut";

import type { EmailJsonValue } from "@asym/email/types";
import type { PDFTemplateCategory, PDFTemplateEngine } from "@/lib/pdf-studio";
import type { UnlayerDesignJSON } from "@asym/email/email-studio-types";
import type { LegacyUnlayerDocumentEditorHandle } from "@asym/ui/components/studio/legacy/UnlayerDocumentEditor";

import { useStudioFullscreen } from "@/components/studio/shell-navigation-guard";
import {
  StudioExportedHtmlPreview,
  StudioPreviewDeviceToggle,
  StudioSaveButton,
  StudioTemplateBreadcrumb,
} from "@/components/studio/studio-chrome";
import type { StudioPreviewDevice } from "@/components/studio/studio-chrome";
import {
  isUnknownOutcome,
  RefusedWriteError,
  readRefusalError,
  readRoute,
  writeRoute,
  writeRouteNoContent,
} from "@/features/mission-control/route-answer";
import { UnconfirmedWriteAlert } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import {
  PDF_TEMPLATE_CATEGORIES,
  PAGE_SIZES,
  ORIENTATIONS,
} from "@/lib/pdf-studio";

type PreviewDevice = StudioPreviewDevice;

// One key string per action: the controller registers it and the header
// prints it.
const PDF_STUDIO_SHORTCUTS = {
  save: "mod+s",
  undo: "mod+z",
  redo: "mod+shift+z",
  exportHtml: "mod+e",
  exitFullscreen: "escape",
} as const;

interface PDFMetadata {
  id: string | null;
  name: string;
  description: string;
  category: PDFTemplateCategory;
  pageSize: "A4" | "Letter" | "Legal";
  orientation: "portrait" | "landscape";
  engine: PDFTemplateEngine;
}

type PDFTemplateListEntry = PdfTemplateRowAnswer;

interface UnconfirmedPdfDraft {
  id: string;
  metadata: PDFMetadata;
  error: Error;
}

type StudioReadyConfig = PDFStudioFullConfig | EmailStudioFullConfig;

interface PDFStudioUiState {
  isEditorReady: boolean;
  isSaving: boolean;
  isExporting: boolean;
  hasUnsavedChanges: boolean;
  previewDevice: PreviewDevice;
  showSaveDialog: boolean;
  showExportDialog: boolean;
  showDeleteDialog: boolean;
  exportedHtml: string;
  studioConfig: StudioReadyConfig | null;
  isFullscreen: boolean;
  copiedHtml: boolean;
  isCopyingHtml: boolean;
}

type PDFStudioUiAction =
  | { type: "editor_ready"; config: StudioReadyConfig }
  | { type: "set_saving"; value: boolean }
  | { type: "set_exporting"; value: boolean }
  | { type: "set_unsaved_changes"; value: boolean }
  | { type: "set_preview_device"; value: PreviewDevice }
  | { type: "set_show_save_dialog"; value: boolean }
  | { type: "open_export_dialog"; html: string }
  | { type: "set_show_export_dialog"; value: boolean }
  | { type: "set_show_delete_dialog"; value: boolean }
  | { type: "set_fullscreen"; value: boolean }
  | { type: "toggle_fullscreen" }
  | { type: "set_copying_html"; value: boolean }
  | { type: "set_copied_html"; value: boolean };

const DEFAULT_DESIGN: UnlayerDesignJSON = {
  counters: { u_column: 1, u_row: 1 },
  body: {
    rows: [],
    values: {
      backgroundColor: "#ffffff",
      contentWidth: "816px",
    },
  },
};

const DEFAULT_PDF_METADATA: PDFMetadata = {
  id: null,
  name: "Untitled document",
  description: "",
  category: "custom",
  pageSize: "Letter",
  orientation: "portrait",
  engine: "unlayer",
};

const EMPTY_NATIVE_PREVIEW_STATE: NativePreviewState = {
  diagnostics: [],
  error: null,
  html: "",
  status: "idle",
};

const nativeBuilderPublicEnabled =
  process.env.NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED === "true";

const coreToNativeCategory: Record<PDFTemplateCategory, TemplateCategory> = {
  annual_statement: "annual_giving_statement",
  certificate: "certificate",
  custom: "custom",
  donation_receipt: "donation_receipt",
  invoice: "invoice",
  letter: "donor_letter",
  missionary_report: "missionary_report",
  report: "financial_report",
  tax_receipt: "tax_receipt",
};

const nativeToCoreCategory: Record<TemplateCategory, PDFTemplateCategory> = {
  annual_giving_statement: "annual_statement",
  certificate: "certificate",
  custom: "custom",
  donation_receipt: "donation_receipt",
  donor_letter: "letter",
  financial_report: "report",
  invoice: "invoice",
  missionary_report: "missionary_report",
  tax_receipt: "tax_receipt",
};

function corePageSizeToNative(
  pageSize: PDFMetadata["pageSize"],
): DocumentTemplateV1["pageSettings"]["pageSize"] {
  if (pageSize === "A4") {
    return "a4";
  }

  if (pageSize === "Legal") {
    return "legal";
  }

  return "letter";
}

function createNativeTemplateFromMetadata(
  metadata: PDFMetadata,
): DocumentTemplateV1 {
  const nativeCategory = coreToNativeCategory[metadata.category];

  const fixtureCategory =
    nativeCategory === "custom" ? "donation_receipt" : nativeCategory;

  const fixture = starterPdfTemplateFixtureByCategory[fixtureCategory];
  const now = new Date().toISOString();

  return {
    ...fixture.template,
    category: nativeCategory,
    id: metadata.id ?? crypto.randomUUID(),
    metadata: {
      ...fixture.template.metadata,
      description: metadata.description || undefined,
      tags: fixture.template.metadata.tags,
      updatedAt: now,
    },
    name: metadata.name,
    pageSettings: {
      ...fixture.template.pageSettings,
      orientation: metadata.orientation,
      pageSize: corePageSizeToNative(metadata.pageSize),
    },
    status: "draft",
  };
}

function stringifyNativeTemplate(template: DocumentTemplateV1): string {
  return JSON.stringify(template, null, 2);
}

function parseNativeTemplateJson(value: string): DocumentTemplateV1 {
  return DocumentTemplateV1Schema.parse(JSON.parse(value));
}

function nativePageSizeToCore(
  pageSize: DocumentTemplateV1["pageSettings"]["pageSize"],
): PDFMetadata["pageSize"] {
  if (pageSize === "a4") {
    return "A4";
  }

  if (pageSize === "legal") {
    return "Legal";
  }

  return "Letter";
}

function metadataFromNativeTemplate(
  template: DocumentTemplateV1,
  existingId: string | null,
): PDFMetadata {
  return {
    category: nativeToCoreCategory[template.category],
    description: template.metadata.description ?? "",
    engine: "asym_pdf_document_builder",
    id: existingId,
    name: template.name,
    orientation: template.pageSettings.orientation,
    pageSize: nativePageSizeToCore(template.pageSettings.pageSize),
  };
}

const INITIAL_PDF_STUDIO_UI_STATE: PDFStudioUiState = {
  isEditorReady: false,
  isSaving: false,
  isExporting: false,
  hasUnsavedChanges: false,
  previewDevice: "desktop",
  showSaveDialog: false,
  showExportDialog: false,
  showDeleteDialog: false,
  exportedHtml: "",
  studioConfig: null,
  isFullscreen: false,
  copiedHtml: false,
  isCopyingHtml: false,
};

function pdfStudioUiReducer(
  state: PDFStudioUiState,
  action: PDFStudioUiAction,
): PDFStudioUiState {
  switch (action.type) {
    case "editor_ready": {
      return {
        ...state,
        isEditorReady: true,
        studioConfig: action.config,
      };
    }

    case "set_saving": {
      return { ...state, isSaving: action.value };
    }

    case "set_exporting": {
      return { ...state, isExporting: action.value };
    }

    case "set_unsaved_changes": {
      return { ...state, hasUnsavedChanges: action.value };
    }

    case "set_preview_device": {
      return { ...state, previewDevice: action.value };
    }

    case "set_show_save_dialog": {
      return { ...state, showSaveDialog: action.value };
    }

    case "open_export_dialog": {
      return {
        ...state,
        exportedHtml: action.html,
        showExportDialog: true,
      };
    }

    case "set_show_export_dialog": {
      return { ...state, showExportDialog: action.value };
    }

    case "set_show_delete_dialog": {
      return { ...state, showDeleteDialog: action.value };
    }

    case "set_fullscreen": {
      return { ...state, isFullscreen: action.value };
    }

    case "toggle_fullscreen": {
      return { ...state, isFullscreen: !state.isFullscreen };
    }

    case "set_copying_html": {
      return {
        ...state,
        isCopyingHtml: action.value,
        copiedHtml: action.value ? false : state.copiedHtml,
      };
    }

    case "set_copied_html": {
      return { ...state, copiedHtml: action.value };
    }

    default: {
      return state;
    }
  }
}

interface PDFStudioHeaderStatus {
  hasUnsavedChanges: boolean;
  isEditorReady: boolean;
  isSaving: boolean;
  isWriteHeld?: boolean;
  isExporting: boolean;
  previewDevice: PreviewDevice;
  isFullscreen: boolean;
  engine: PDFTemplateEngine;
  nativeBuilderEnabled: boolean;
  exportsWithBranding: boolean;
  /** Free mode: Unlayer refuses PDF export, so the item says so up front. */
  pdfExportBlocked?: boolean;
}

interface PDFStudioHeaderActions {
  onUndo: () => void;
  onRedo: () => void;
  onPreview: (device: PreviewDevice) => void;
  onExportPDF: () => void;
  onExportHtml: () => void;
  onSaveClick: () => void;
  onNewTemplate: () => void;
  onNewNativeTemplate: () => void;
  onLoadTemplate: () => void;
  onToggleFullscreen: () => void;
  onOpenDeleteDialog: () => void;
}

const PDF_CANVAS_HINT =
  "Scroll left or right within the editor below for tools.";

interface PDFStudioHeaderSectionProps {
  metadata: PDFMetadata;
  status: PDFStudioHeaderStatus;
  actions: PDFStudioHeaderActions;
}

export function PDFStudioHeaderSection({
  metadata,
  status: {
    hasUnsavedChanges,
    isEditorReady,
    isSaving,
    isWriteHeld = false,
    isExporting,
    previewDevice,
    isFullscreen,
    engine,
    nativeBuilderEnabled,
    exportsWithBranding,
    pdfExportBlocked = false,
  },
  actions: {
    onUndo,
    onRedo,
    onPreview,
    onExportPDF,
    onExportHtml,
    onSaveClick,
    onNewTemplate,
    onNewNativeTemplate,
    onLoadTemplate,
    onToggleFullscreen,
    onOpenDeleteDialog,
  },
}: PDFStudioHeaderSectionProps) {
  const showCanvasHint = isEditorReady && engine === "unlayer";
  const exportNoteId = useId();
  const brandingNoteId = useId();
  const saveShortcut = useShortcutHint(PDF_STUDIO_SHORTCUTS.save);
  const undoShortcut = useShortcutHint(PDF_STUDIO_SHORTCUTS.undo);
  const redoShortcut = useShortcutHint(PDF_STUDIO_SHORTCUTS.redo);
  const exportShortcut = useShortcutHint(PDF_STUDIO_SHORTCUTS.exportHtml);

  const exitFullscreenShortcut = useShortcutHint(
    PDF_STUDIO_SHORTCUTS.exitFullscreen,
  );

  return (
    <>
      <header className="h-12 md:h-14 bg-background border-b border-border flex items-center justify-between px-2 md:px-4 shrink-0 z-20">
        <h1 className="sr-only">PDF Studio</h1>
        <div className="flex items-center gap-2 md:gap-3 min-w-0">
          <div className="p-1.5 rounded-lg bg-chart-3/10 text-foreground">
            <FileText aria-hidden="true" className="size-4" />
          </div>

          {engine === "unlayer" && (
            <div className="hidden md:block">
              <PDFStudioConfigBadge />
            </div>
          )}

          <div className="hidden md:block">
            <Separator orientation="vertical" className="h-5" />
          </div>

          <StudioTemplateBreadcrumb
            name={metadata.name}
            hasUnsavedChanges={hasUnsavedChanges}
          />
        </div>

        <div className="flex items-center gap-1.5 md:gap-2">
          <div className="hidden xl:flex items-center gap-1 p-0.5 bg-muted rounded-lg">
            <Tooltip>
              <TooltipTrigger
                aria-label="Undo"
                aria-keyshortcuts={undoShortcut.ariaKeyshortcuts}
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={onUndo}
                    disabled={!isEditorReady}
                  >
                    <Undo2 className="size-3.5" />
                  </Button>
                }
              />
              <TooltipContent side="bottom">
                <p>Undo</p>
                <ShortcutHint
                  keys={PDF_STUDIO_SHORTCUTS.undo}
                  className="ml-1.5"
                />
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                aria-label="Redo"
                aria-keyshortcuts={redoShortcut.ariaKeyshortcuts}
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={onRedo}
                    disabled={!isEditorReady}
                  >
                    <Redo2 className="size-3.5" />
                  </Button>
                }
              />
              <TooltipContent side="bottom">
                <p>Redo</p>
                <ShortcutHint
                  keys={PDF_STUDIO_SHORTCUTS.redo}
                  className="ml-1.5"
                />
              </TooltipContent>
            </Tooltip>
          </div>

          <div className="hidden md:block">
            <StudioPreviewDeviceToggle
              value={previewDevice}
              onChange={onPreview}
              disabled={!isEditorReady}
            />
          </div>

          <div className="hidden md:block">
            <Separator orientation="vertical" className="h-5" />
          </div>

          <span className="hidden lg:flex">
            <Badge variant="outline">
              <FileCode aria-hidden="true" />
              {engine === "asym_pdf_document_builder"
                ? "Native editor"
                : "Classic editor"}
            </Badge>
          </span>

          <Tooltip>
            <TooltipTrigger
              aria-label="Open template"
              render={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onLoadTemplate}
                  disabled={isSaving || isExporting}
                >
                  <FolderOpen aria-hidden="true" />
                  <span className="hidden xl:inline">Open template</span>
                </Button>
              }
            />
            <TooltipContent side="bottom">Open template</TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger
                aria-label="Export"
                render={
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!isEditorReady || isExporting}
                      >
                        {isExporting ? (
                          <span className="size-3.5 motion-safe:animate-spin rounded-full border-2 border-current border-t-transparent" />
                        ) : (
                          <Download className="size-3.5" />
                        )}
                        <span className="hidden sm:inline text-xs font-medium">
                          Export
                        </span>
                      </Button>
                    }
                  />
                }
              />
              <TooltipContent side="bottom">Export options</TooltipContent>
            </Tooltip>
            <DropdownMenuContent
              align="end"
              aria-describedby={
                exportsWithBranding ? brandingNoteId : undefined
              }
            >
              <DropdownMenuItem
                onClick={onExportPDF}
                disabled={pdfExportBlocked}
                aria-describedby={pdfExportBlocked ? exportNoteId : undefined}
              >
                <FileDown className="size-4 mr-2" />
                {engine === "asym_pdf_document_builder"
                  ? "Test render with sample data"
                  : "Export as PDF"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={onExportHtml}
                aria-keyshortcuts={exportShortcut.ariaKeyshortcuts}
              >
                <FileCode className="size-4 mr-2" />
                {engine === "asym_pdf_document_builder"
                  ? "Export as JSON"
                  : "Export as HTML"}
                <DropdownMenuShortcut aria-hidden="true">
                  {exportShortcut.text}
                </DropdownMenuShortcut>
              </DropdownMenuItem>
              {exportsWithBranding && (
                <p
                  id={brandingNoteId}
                  className="px-2 py-1.5 text-xs text-muted-foreground"
                >
                  Exports include Unlayer branding.
                </p>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <StudioSaveButton
            onClick={onSaveClick}
            disabled={!isEditorReady || isSaving || isWriteHeld}
            isSaving={isSaving}
            aria-keyshortcuts={saveShortcut.ariaKeyshortcuts}
          />

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="More PDF template actions"
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onNewTemplate}>
                <Plus className="size-4 mr-2" />
                New template
              </DropdownMenuItem>
              {nativeBuilderEnabled && (
                <DropdownMenuItem onClick={onNewNativeTemplate}>
                  <Sparkles className="size-4 mr-2" />
                  New native template
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={onToggleFullscreen}
                aria-keyshortcuts={
                  isFullscreen
                    ? exitFullscreenShortcut.ariaKeyshortcuts
                    : undefined
                }
              >
                {isFullscreen ? (
                  <Minimize2 className="size-4 mr-2" />
                ) : (
                  <Maximize2 className="size-4 mr-2" />
                )}
                {isFullscreen ? "Exit full screen" : "Full screen"}
                {isFullscreen ? (
                  <DropdownMenuShortcut aria-hidden="true">
                    {exitFullscreenShortcut.text}
                  </DropdownMenuShortcut>
                ) : null}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={!metadata.id || isWriteHeld}
                onClick={onOpenDeleteDialog}
              >
                <Trash2 className="size-4 mr-2" />
                Archive template
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {pdfExportBlocked ? (
        <Alert role="note" variant="warning" className="shrink-0">
          <AlertDescription>
            <div>
              <span id={exportNoteId}>{FREE_MODE_PDF_EXPORT_NOTE}</span>
              {showCanvasHint && (
                <span className="lg:hidden"> {PDF_CANVAS_HINT}</span>
              )}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {!pdfExportBlocked && showCanvasHint && (
        <p
          role="note"
          className="shrink-0 border-b px-4 py-2 text-sm text-muted-foreground lg:hidden"
        >
          {PDF_CANVAS_HINT}
        </p>
      )}
    </>
  );
}

function saveSubmitLabel(
  templateId: string | null,
  saveAnother: boolean,
): string {
  if (templateId) {
    return "Update template";
  }

  return saveAnother ? "Save another anyway" : "Save template";
}

export function PDFSaveDialogSection({
  open,
  onOpenChange,
  metadata,
  setMetadata,
  isSaving,
  saveAnother = false,
  onConfirmSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  metadata: PDFMetadata;
  setMetadata: React.Dispatch<React.SetStateAction<PDFMetadata>>;
  isSaving: boolean;
  saveAnother?: boolean;
  onConfirmSave: () => void;
}) {
  const fieldId = useId();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-130">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();

            if (!isSaving && metadata.name.trim()) {
              onConfirmSave();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <span className="p-2 rounded-lg bg-chart-3/10">
                  <Save className="size-4 text-foreground" />
                </span>
                {metadata.id ? "Update PDF Template" : "Save PDF Template"}
              </span>
            </DialogTitle>
            <DialogDescription>
              Enter the details for your PDF template. These will help organize
              your documents.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-name`}>
                Template Name <span className="text-destructive">*</span>
              </FieldLabel>
              <Input
                id={`${fieldId}-name`}
                required
                aria-required="true"
                value={metadata.name}
                onChange={(e) =>
                  setMetadata((prev) => ({ ...prev, name: e.target.value }))
                }
                placeholder="e.g., Annual Tax Receipt"
              />
            </Field>

            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor={`${fieldId}-category`}>
                  Category
                </FieldLabel>
                <Select
                  value={metadata.category}
                  onValueChange={(value) => {
                    if (value === null) {
                      return;
                    }

                    setMetadata((prev) => ({
                      ...prev,
                      category: value,
                    }));
                  }}
                >
                  <SelectTrigger id={`${fieldId}-category`}>
                    <SelectValue placeholder="Select category" />
                  </SelectTrigger>
                  <SelectContent>
                    {PDF_TEMPLATE_CATEGORIES.map((cat) => (
                      <SelectItem key={cat.value} value={cat.value}>
                        {cat.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor={`${fieldId}-pageSize`}>
                  Page Size
                </FieldLabel>
                <Select
                  value={metadata.pageSize}
                  onValueChange={(value) => {
                    if (value === null) {
                      return;
                    }

                    setMetadata((prev) => ({ ...prev, pageSize: value }));
                  }}
                >
                  <SelectTrigger id={`${fieldId}-pageSize`}>
                    <SelectValue placeholder="Select size" />
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_SIZES.map((size) => (
                      <SelectItem key={size.value} value={size.value}>
                        {size.label} ({size.dimensions})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor={`${fieldId}-orientation`}>
                Orientation
              </FieldLabel>
              <Select
                value={metadata.orientation}
                onValueChange={(value) => {
                  if (value === null) {
                    return;
                  }

                  setMetadata((prev) => ({ ...prev, orientation: value }));
                }}
              >
                <SelectTrigger id={`${fieldId}-orientation`}>
                  <SelectValue placeholder="Select orientation" />
                </SelectTrigger>
                <SelectContent>
                  {ORIENTATIONS.map((orientation) => (
                    <SelectItem
                      key={orientation.value}
                      value={orientation.value}
                    >
                      {orientation.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor={`${fieldId}-description`}>
                Description
              </FieldLabel>
              <Textarea
                id={`${fieldId}-description`}
                aria-describedby={`${fieldId}-description-hint`}
                value={metadata.description}
                onChange={(e) =>
                  setMetadata((prev) => ({
                    ...prev,
                    description: e.target.value,
                  }))
                }
              />
              <FieldDescription id={`${fieldId}-description-hint`}>
                Tell team members when to use this template.
              </FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!metadata.name.trim() || isSaving}>
              {isSaving ? (
                <>
                  <Spinner data-icon="inline-start" />
                  Saving…
                </>
              ) : (
                <>
                  <Save className="size-4 mr-2" />
                  {saveSubmitLabel(metadata.id, saveAnother)}
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function copyExportLabel(
  isCopyingHtml: boolean,
  copiedHtml: boolean,
  engine: PDFTemplateEngine,
): string {
  if (isCopyingHtml) {
    return "Copying…";
  }

  if (copiedHtml) {
    return "Copied!";
  }

  return engine === "asym_pdf_document_builder" ? "Copy JSON" : "Copy HTML";
}

function templateOrientationLabel(
  orientation: PDFTemplateListEntry["orientation"],
): string {
  if (orientation === null) {
    return "Orientation unavailable";
  }

  return orientation === "portrait" ? "Portrait" : "Landscape";
}

function PDFExportDialogSection({
  open,
  onOpenChange,
  engine,
  exportedHtml,
  copiedHtml,
  isCopyingHtml,
  onCopyHtml,
  onDownloadHtml,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  engine: PDFTemplateEngine;
  exportedHtml: string;
  copiedHtml: boolean;
  isCopyingHtml: boolean;
  onCopyHtml: () => void;
  onDownloadHtml: () => void;
}) {
  let copyButtonIcon: React.ReactNode = <Copy className="size-4 mr-2" />;

  if (isCopyingHtml) {
    copyButtonIcon = <Spinner aria-hidden="true" data-icon="inline-start" />;
  } else if (copiedHtml) {
    copyButtonIcon = <Check className="size-4 mr-2 text-success" />;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-170" aria-busy={isCopyingHtml}>
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <span className="p-2 rounded-lg bg-chart-3/10">
                <FileCode className="size-4 text-foreground" />
              </span>
              {engine === "asym_pdf_document_builder"
                ? "Export Native JSON"
                : "Export HTML"}
            </span>
          </DialogTitle>
          <DialogDescription>
            {engine === "asym_pdf_document_builder"
              ? "Copy or download the template’s JSON source."
              : "Copy or download the generated HTML."}
          </DialogDescription>
        </DialogHeader>
        <StudioExportedHtmlPreview
          html={exportedHtml}
          copied={copiedHtml}
          onCopy={onCopyHtml}
          readyLabel={
            engine === "asym_pdf_document_builder"
              ? "Native source"
              : "Ready for PDF conversion"
          }
        />
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            variant="outline"
            onClick={onCopyHtml}
            disabled={isCopyingHtml}
            aria-busy={isCopyingHtml}
          >
            {copyButtonIcon}
            {copyExportLabel(isCopyingHtml, copiedHtml, engine)}
          </Button>
          <Button onClick={onDownloadHtml}>
            <Download className="size-4 mr-2" />
            Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PDFDeleteDialogSection({
  open,
  onOpenChange,
  templateName,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateName: string;
  onDelete: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <span className="flex items-center gap-2">
              <AlertCircle className="size-5 text-destructive" />
              Archive template
            </span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            Archiving removes &ldquo;{templateName}&rdquo; from the active list
            and discards any unsaved changes. We keep the saved copy, but you
            can’t reopen or restore it in PDF Studio.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onDelete} variant="destructive">
            Archive template
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PDFTemplatePickerDialog({
  open,
  onOpenChange,
  templates,
  isLoading,
  loadFailed,
  refreshFailed,
  onRetry,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: PDFTemplateListEntry[];
  isLoading: boolean;
  loadFailed: boolean;
  refreshFailed?: boolean;
  onRetry: () => void;
  onSelect: (template: PDFTemplateListEntry) => void;
}) {
  const [search, setSearch] = useState("");

  const visibleTemplates = templates.filter((template) =>
    `${template.name} ${template.category.replaceAll("_", " ")} ${template.engine === "asym_pdf_document_builder" ? "Native document builder" : "Unlayer"} ${template.status ?? ""}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );

  let pickerContent: React.ReactNode;

  if (loadFailed) {
    pickerContent = (
      <Alert variant="destructive">
        <AlertDescription>
          Templates couldn’t be loaded. Try again.
        </AlertDescription>
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </Alert>
    );
  } else if (isLoading) {
    pickerContent = (
      <div role="status" className="space-y-2 py-4">
        <span className="sr-only">Loading templates…</span>
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    );
  } else if (templates.length === 0) {
    pickerContent = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No saved PDF templates yet.</EmptyTitle>
          <EmptyDescription>
            Save a template to reopen it here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (visibleTemplates.length === 0) {
    pickerContent = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No matching templates</EmptyTitle>
          <EmptyDescription>Try a different search.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    pickerContent = (
      <div className="space-y-2">
        {visibleTemplates.map((template) => (
          <button
            key={template.id}
            type="button"
            className="flex w-full items-center justify-between rounded-md border bg-background px-4 py-3 text-left transition-colors hover:bg-muted"
            onClick={() => onSelect(template)}
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">
                {template.name}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {PDF_TEMPLATE_CATEGORIES.find(
                  (category) => category.value === template.category,
                )?.label ?? "Custom"}{" "}
                · {template.page_size ?? "Page size unavailable"} ·{" "}
                {templateOrientationLabel(template.orientation)} ·{" "}
                {template.engine === "asym_pdf_document_builder"
                  ? "Native document builder"
                  : "Unlayer"}{" "}
                ·{" "}
                <Badge variant="outline">
                  {template.status?.replaceAll("_", " ") ??
                    "Status unavailable"}
                </Badge>
              </div>
            </div>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <span className="rounded-lg bg-chart-3/10 p-2">
                <FolderOpen className="text-foreground size-4" />
              </span>
              Open PDF template
            </span>
          </DialogTitle>
          <DialogDescription>
            Choose a saved PDF template from this organization.
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Search templates"
          type="search"
          placeholder="Search templates…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {refreshFailed ? (
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh PDF templates",
              message: "This is the last loaded list. It may be out of date.",
              onRetry,
            }}
          />
        ) : null}
        <div className="max-h-105 overflow-y-auto py-2">{pickerContent}</div>
      </DialogContent>
    </Dialog>
  );
}

const TEMPLATES_KEY = ["admin", "pdf-templates"] as const;
const newPdfDraft = () => `draft:${crypto.randomUUID()}`;
const archiveThing = (templateId: string) => `archive:${templateId}`;

function storedAsSent(template: PDFTemplateListEntry, sent: PDFMetadata) {
  return (
    template.engine === sent.engine &&
    template.category === sent.category &&
    template.name.trim() === sent.name.trim()
  );
}

const UNKNOWN_WRITE_TITLES = {
  save: "Template may have been saved",
  archive: "Template may have been archived",
} as const;

const TEMPLATES_REFUSED = "Failed to load PDF templates";
const TEMPLATES_UNREAD = "The saved templates couldn’t be read.";
const ARCHIVE_REFUSED = "Failed to archive template";
const SAVE_REFUSED = "Failed to save template";
const NATIVE_SAVE_REFUSED = "Failed to save native template";
const PREVIEW_REFUSED = "Failed to preview native template";
const PREVIEW_UNREAD = "The preview couldn’t be read.";

const UNKNOWN_PDF_SAVE =
  "The template may have been saved, but its answer couldn’t be read. The saved templates are being read again: check them before you save again.";

const UNKNOWN_PDF_ARCHIVE =
  "The template may have been archived, but its answer couldn’t be read. The saved templates are being read again: check them before you try again.";

const UNREAD_TEST_RENDER =
  "The render may have finished, but its answer couldn’t be read. No file was saved or downloaded.";

async function fetchPdfTemplates(): Promise<PDFTemplateListEntry[]> {
  const { templates } = await readRoute(
    () => ownApiFetch("/api/pdf-templates", { method: "GET" }),
    pdfTemplatesAnswerSchema,
    { refused: TEMPLATES_REFUSED, unread: TEMPLATES_UNREAD },
  );

  return templates;
}

async function archivePdfTemplate(templateId: string): Promise<void> {
  await writeRouteNoContent(
    () => ownApiFetch(`/api/pdf-templates/${templateId}`, { method: "DELETE" }),
    { refused: ARCHIVE_REFUSED, unknown: UNKNOWN_PDF_ARCHIVE },
  );
}

type TemplateSavePayload =
  | {
      id: string;
      name: string;
      description: string | undefined;
      design: Awaited<
        ReturnType<LegacyUnlayerDocumentEditorHandle["exportDesign"]>
      >;
      html: string;
      category: PDFTemplateCategory;
      page_size: PDFMetadata["pageSize"];
      orientation: PDFMetadata["orientation"];
      status: string;
    }
  | {
      id: string;
      name: string;
      description: string | undefined;
      design: DocumentTemplateV1;
      html: null;
      category: PDFTemplateCategory;
      page_size: PDFMetadata["pageSize"];
      orientation: PDFMetadata["orientation"];
      status: string;
      engine: "asym_pdf_document_builder";
      native_schema_version: DocumentTemplateV1["version"];
      migration_status: "rebuilt";
    };

const emailJsonValueSchema: z.ZodType<EmailJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(emailJsonValueSchema),
    z.record(z.string(), emailJsonValueSchema),
  ]),
);

const storedUnlayerDesignSchema = z.looseObject({
  counters: z.record(z.string(), z.number()).optional(),
  schemaVersion: z.number().optional(),
  body: z.looseObject({
    id: z.string().optional(),
    rows: z.array(z.unknown()),
    headers: z.array(z.unknown()).optional(),
    footers: z.array(z.unknown()).optional(),
    values: z.record(z.string(), emailJsonValueSchema).default({}),
  }),
});

async function sendTemplateSave(
  metadata: PDFMetadata,
  payload: TemplateSavePayload,
  refused: string,
): Promise<PDFTemplateListEntry> {
  const { template } = await writeRoute(
    () =>
      ownApiFetch(
        metadata.id
          ? `/api/pdf-templates/${metadata.id}`
          : "/api/pdf-templates",
        {
          method: metadata.id ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      ),
    pdfTemplateAnswerSchema,
    { refused, unknown: UNKNOWN_PDF_SAVE },
  );

  return template;
}

type SaveTemplateResult =
  | { ok: true; template: PDFTemplateListEntry }
  | { ok: false; error: Error };

async function runSaveTemplate(options: {
  editor: LegacyUnlayerDocumentEditorHandle;
  templateId: string;
  metadata: PDFMetadata;
}): Promise<SaveTemplateResult> {
  try {
    const exportData = await options.editor.exportHtml({
      minify: false,
      cleanup: true,
    });

    const payload = {
      id: options.templateId,
      name: options.metadata.name,
      description: options.metadata.description || undefined,
      design: exportData.design,
      html: exportData.html,
      category: options.metadata.category,
      page_size: options.metadata.pageSize,
      orientation: options.metadata.orientation,
      status: "draft",
    };

    return {
      ok: true,
      template: await sendTemplateSave(options.metadata, payload, SAVE_REFUSED),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(SAVE_REFUSED),
    };
  }
}

async function runSaveNativeTemplate(options: {
  template: DocumentTemplateV1;
  metadata: PDFMetadata;
}): Promise<SaveTemplateResult> {
  try {
    const payload: TemplateSavePayload = {
      id: options.metadata.id ?? options.template.id,
      name: options.metadata.name,
      description: options.metadata.description || undefined,
      design: options.template,
      html: null,
      category: options.metadata.category,
      page_size: options.metadata.pageSize,
      orientation: options.metadata.orientation,
      status: "draft",
      engine: "asym_pdf_document_builder",
      native_schema_version: options.template.version,
      migration_status: "rebuilt",
    };

    return {
      ok: true,
      template: await sendTemplateSave(
        options.metadata,
        payload,
        NATIVE_SAVE_REFUSED,
      ),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(NATIVE_SAVE_REFUSED),
    };
  }
}

async function runNativePreview(template: DocumentTemplateV1) {
  const sampleDataCategory =
    template.category === "custom" ? "donation_receipt" : template.category;

  const { preflight, preview } = await readRoute(
    () =>
      ownApiFetch("/api/pdf-templates/native/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dataContext:
            starterPdfTemplateFixtureByCategory[sampleDataCategory].sampleData,
          previewId: `native_preview_${template.id}`,
          template,
        }),
      }),
    nativePreviewAnswerSchema,
    { refused: PREVIEW_REFUSED, unread: PREVIEW_UNREAD },
  );

  return {
    diagnostics: [...preflight.diagnostics, ...preview.diagnostics],
    html: preview.snapshots?.html ?? "",
  };
}

type PDFTemplateRead = {
  token: symbol;
  recheck: boolean;
  promise: Promise<PDFTemplateListEntry[] | null>;
  supersededBy: Promise<PDFTemplateListEntry[] | null> | null;
};

export function usePDFStudioController() {
  const editorRef = useRef<LegacyUnlayerDocumentEditorHandle>(null);
  const saveInFlightRef = useRef(false);
  const editRevision = useRef(0);
  const copyHtmlInFlightRef = useRef(false);
  const copiedHtmlTimeoutRef = useRef<number | null>(null);

  const [ui, dispatchUi] = useReducer(
    pdfStudioUiReducer,
    INITIAL_PDF_STUDIO_UI_STATE,
  );

  const currentDesignRef = useRef<UnlayerDesignJSON | null>(null);
  const [metadata, setMetadata] = useState<PDFMetadata>(DEFAULT_PDF_METADATA);

  const [showTemplatePicker, setShowTemplatePickerState] = useState(false);
  const showTemplatePickerRef = useRef(false);

  const setShowTemplatePicker = useCallback((open: boolean) => {
    showTemplatePickerRef.current = open;
    setShowTemplatePickerState(open);
  }, []);

  const [templateList, setTemplateList] = useState<
    LoadFailure & { data: PDFTemplateListEntry[] | null }
  >({ data: null, blocking: null, retained: null });

  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);

  const templateRead = useRef<PDFTemplateRead | null>(null);

  const hasTemplateListRef = useRef(false);
  const authorizedListRevision = useRef(0);

  const [nativeTemplateText, setNativeTemplateText] = useState(() =>
    stringifyNativeTemplate(
      createNativeTemplateFromMetadata(DEFAULT_PDF_METADATA),
    ),
  );

  const [nativePreview, setNativePreview] = useState<NativePreviewState>(
    EMPTY_NATIVE_PREVIEW_STATE,
  );

  const {
    isEditorReady,
    isSaving,
    isExporting,
    hasUnsavedChanges,
    previewDevice,
    showSaveDialog,
    showExportDialog,
    showDeleteDialog,
    exportedHtml,
    studioConfig,
    isFullscreen,
    copiedHtml,
    isCopyingHtml,
  } = ui;

  const discardGuard = useStudioDiscardGuard(hasUnsavedChanges);

  const loadTemplates = useCallback(
    (options?: {
      recheck?: boolean;
    }): Promise<PDFTemplateListEntry[] | null> => {
      const token = Symbol("pdf-templates-read");
      const previous = templateRead.current;
      const recheck = options?.recheck === true || previous?.recheck === true;
      const revision = authorizedListRevision.current;
      const request = fetchPdfTemplates();

      const record: PDFTemplateRead = {
        token,
        recheck,
        promise: Promise.resolve(null),
        supersededBy: null,
      };

      const promise = (async (): Promise<PDFTemplateListEntry[] | null> => {
        try {
          const read = await request;

          if (templateRead.current?.token !== token) {
            return recheck && record.supersededBy
              ? await record.supersededBy
              : null;
          }

          authorizedListRevision.current += 1;
          hasTemplateListRef.current = true;
          setTemplateList({ data: read, blocking: null, retained: null });

          return read;
        } catch (error) {
          const loadError =
            error instanceof Error
              ? error
              : new Error(TEMPLATES_UNREAD, { cause: error });

          if (
            revision !== authorizedListRevision.current ||
            (templateRead.current?.token !== token &&
              isTransientLoadFailure(loadError))
          ) {
            return recheck && record.supersededBy
              ? await record.supersededBy
              : null;
          }

          if (!isTransientLoadFailure(loadError)) {
            hasTemplateListRef.current = false;
          }

          setTemplateList(({ data }) => {
            const failure = readLoadFailure(loadError, {
              hasRows: data !== null,
            });

            return { ...failure, data: failure.blocking ? null : data };
          });

          return null;
        } finally {
          if (templateRead.current?.token === token) {
            templateRead.current = null;
            setIsLoadingTemplates(false);
          }
        }
      })();

      record.promise = promise;

      if (previous) {
        previous.supersededBy = promise;
      }

      templateRead.current = record;
      setIsLoadingTemplates(true);

      return promise;
    },
    [],
  );

  const applyTemplateWrite = useCallback(
    (id: string, saved?: PDFTemplateListEntry) => {
      const pending = templateRead.current;

      const needsFreshRead =
        pending !== null &&
        (!hasTemplateListRef.current ||
          showTemplatePickerRef.current ||
          pending.recheck);

      setTemplateList((list) => {
        if (!list.data) {
          return list;
        }

        const others = list.data.filter((template) => template.id !== id);

        return { ...list, data: saved ? [saved, ...others] : others };
      });

      if (needsFreshRead) {
        runDetached(loadTemplates({ recheck: pending.recheck }));

        return;
      }

      templateRead.current = null;
      setIsLoadingTemplates(false);
    },
    [loadTemplates],
  );

  const [draft, setDraft] = useState(newPdfDraft);
  const saveTarget = metadata.id ? `template:${metadata.id}` : draft;
  const sentDrafts = useRef(new Map<string, UnconfirmedPdfDraft>());

  const [draftFound, setDraftFound] = useState<{
    draft: string;
    sent: UnconfirmedPdfDraft;
    templateId: string | null;
  } | null>(null);

  const {
    held,
    write: heldWrite,
    readFailed: heldReadFailed,
    afterWriteError,
    readAgain,
  } = useRereadAfterUnknown<PDFTemplateListEntry[]>(
    TEMPLATES_KEY,
    {
      refetch: async () => {
        const read = await loadTemplates({ recheck: true });

        return read ? { isSuccess: true, data: read } : { isSuccess: false };
      },
    },
    (things, read) => {
      for (const thing of things) {
        const sent = sentDrafts.current.get(thing);

        if (!sent) {
          continue;
        }

        sentDrafts.current.delete(thing);
        setDraftFound({
          draft: thing,
          sent,
          templateId:
            read?.find((template) => template.id === sent.id)?.id ??
            read?.find((template) => storedAsSent(template, sent.metadata))
              ?.id ??
            null,
        });
      }
    },
  );

  const isWriteHeld =
    held(saveTarget) ||
    (metadata.id !== null && held(archiveThing(metadata.id)));

  const recovery = draftFound?.draft === saveTarget ? draftFound : null;

  const draftMatch = recovery &&
    templateList.data && {
      template:
        templateList.data.find(
          (template) => template.id === recovery.templateId,
        ) ?? null,
    };

  useEffect(
    () => () => {
      if (copiedHtmlTimeoutRef.current !== null) {
        window.clearTimeout(copiedHtmlTimeoutRef.current);
      }
    },
    [],
  );

  const handleUndo = useCallback(() => {
    editorRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    editorRef.current?.redo();
  }, []);

  const handleSaveClick = useCallback(() => {
    if (saveInFlightRef.current || isWriteHeld) {
      return;
    }

    if (metadata.engine !== "asym_pdf_document_builder" && !editorRef.current) {
      return;
    }

    dispatchUi({ type: "set_show_save_dialog", value: true });
  }, [isWriteHeld, metadata.engine]);

  const handleExportHtml = useCallback(async () => {
    if (metadata.engine === "asym_pdf_document_builder") {
      dispatchUi({ type: "open_export_dialog", html: nativeTemplateText });

      return;
    }

    if (!editorRef.current) {
      return;
    }

    try {
      const data = await editorRef.current.exportHtml({
        minify: false,
        cleanup: studioConfig?.export.cleanupCss ?? true,
      });

      dispatchUi({ type: "open_export_dialog", html: data.html });
    } catch {
      toast.error("Failed to export HTML");
    }
  }, [metadata.engine, nativeTemplateText, studioConfig]);

  const handleExportPDF = useCallback(async () => {
    if (metadata.engine === "asym_pdf_document_builder") {
      try {
        dispatchUi({ type: "set_exporting", value: true });
        const template = parseNativeTemplateJson(nativeTemplateText);

        const response = await ownApiFetch("/api/pdf-templates/native/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dataContext:
              starterPdfTemplateFixtureByCategory[
                template.category === "custom"
                  ? "donation_receipt"
                  : template.category
              ].sampleData,
            renderId: `native_render_${template.id}`,
            template,
          }),
        });

        const { ok, body } = await readJsonBody(response);
        const answer = nativeRenderAnswerSchema.safeParse(body);

        const said =
          ok || response.status >= 500 ? null : readRefusalError(body);

        if (ok && !answer.success) {
          toast.error("Test render couldn’t be read", {
            description: UNREAD_TEST_RENDER,
          });
        } else if (said) {
          toast.error("Test render unavailable", { description: said });
        } else {
          const feedback = nativeRenderFeedback(
            ok,
            answer.success ? answer.data : undefined,
          );

          const notify = feedback.success ? toast.success : toast.error;
          notify(feedback.title, { description: feedback.description });
        }
      } catch {
        toast.error("Test render unavailable", {
          description:
            "Check the document JSON and preview diagnostics, then try again.",
        });
      } finally {
        dispatchUi({ type: "set_exporting", value: false });
      }

      return;
    }

    if (
      isUnlayerPdfExportBlocked({
        engine: metadata.engine,
        config: studioConfig,
      })
    ) {
      // Unlayer refuses the export in free mode and never answers, so say
      // so instead of starting an export that cannot finish.
      toast.error("PDF export isn't available in free mode", {
        description: FREE_MODE_PDF_EXPORT_NOTE,
      });

      return;
    }

    const editor = editorRef.current;

    if (!editor) {
      return;
    }

    dispatchUi({ type: "set_exporting", value: true });
    const result = await runUnlayerPdfExport(() => editor.exportPdf());

    if (result.status === "ready") {
      window.open(result.url, "_blank", "noopener,noreferrer");
      toast.success("PDF exported", {
        description: "It opened in a new tab, ready to download.",
        duration: 4000,
      });
    } else if (result.status === "failed") {
      console.error("PDF export error:", result.error);
      toast.error("Couldn't export the PDF", {
        description: "The editor could not export this document. Try again.",
      });
    } else {
      // No link, or no answer: Unlayer made no file. The usual cause is an
      // Unlayer plan without PDF export.
      toast.error("Unlayer didn't make a PDF", {
        description:
          "Unlayer only exports PDFs on a paid plan. Check the plan for this Unlayer project, or export as HTML.",
      });
    }

    dispatchUi({ type: "set_exporting", value: false });
  }, [metadata.engine, nativeTemplateText, studioConfig]);

  // The studio's dialogs are Base UI dialogs, so the shared shortcut owner
  // pauses the other keys while one of them holds focus.
  useStudioSaveShortcut(PDF_STUDIO_SHORTCUTS.save, {
    saveDialogOpen: showSaveDialog,
    otherDialogOpen:
      showExportDialog ||
      showDeleteDialog ||
      showTemplatePicker ||
      discardGuard.pending,
    openSaveDialog: () => {
      if (
        (isEditorReady || metadata.engine === "asym_pdf_document_builder") &&
        !isSaving &&
        !isExporting &&
        !isWriteHeld
      ) {
        handleSaveClick();
      }
    },
  });
  useShortcut(PDF_STUDIO_SHORTCUTS.undo, handleUndo, {
    description: "Undo",
    repeat: true,
  });
  useShortcut(PDF_STUDIO_SHORTCUTS.redo, handleRedo, {
    description: "Redo",
    repeat: true,
  });
  useShortcut(
    PDF_STUDIO_SHORTCUTS.exportHtml,
    () => {
      runDetached(handleExportHtml());
    },
    { description: "Export template source" },
  );
  useShortcut(
    isFullscreen ? PDF_STUDIO_SHORTCUTS.exitFullscreen : null,
    () => dispatchUi({ type: "set_fullscreen", value: false }),
    { description: "Exit full screen" },
  );

  const handleEditorReady = useCallback((config: StudioReadyConfig) => {
    dispatchUi({
      type: "editor_ready",
      config,
    });
  }, []);

  const handleDesignUpdate = useCallback((design: UnlayerDesignJSON) => {
    editRevision.current += 1;
    currentDesignRef.current = design;
    dispatchUi({ type: "set_unsaved_changes", value: true });
  }, []);

  const handleNativeTemplateTextChange = useCallback((value: string) => {
    editRevision.current += 1;
    setNativeTemplateText(value);
    dispatchUi({ type: "set_unsaved_changes", value: true });
  }, []);

  const saveTemplate = useCallback(async () => {
    const editor = editorRef.current;

    if (metadata.engine !== "asym_pdf_document_builder" && !editor) {
      return;
    }

    dispatchUi({ type: "set_show_save_dialog", value: false });
    dispatchUi({ type: "set_saving", value: true });

    let result: SaveTemplateResult;
    let normalizedNativeTemplateText: string | null = null;
    const retry = recovery?.templateId === null ? recovery.sent : null;
    const savedRevision = editRevision.current;
    let templateId = metadata.id ?? retry?.id;

    if (metadata.engine === "asym_pdf_document_builder") {
      try {
        const template = parseNativeTemplateJson(nativeTemplateText);
        templateId ??= recovery?.templateId ? crypto.randomUUID() : template.id;

        const normalizedTemplate = {
          ...template,
          id: templateId,
          category: coreToNativeCategory[metadata.category],
          name: metadata.name,
          pageSettings: {
            ...template.pageSettings,
            orientation: metadata.orientation,
            pageSize: corePageSizeToNative(metadata.pageSize),
          },
          status: "draft" as const,
        };

        normalizedNativeTemplateText =
          stringifyNativeTemplate(normalizedTemplate);
        result = await runSaveNativeTemplate({
          metadata,
          template: normalizedTemplate,
        });
      } catch (error) {
        result = {
          ok: false,
          error:
            error instanceof Error
              ? error
              : new Error("Native template JSON is invalid"),
        };
      }
    } else if (editor) {
      templateId ??= crypto.randomUUID();
      result = await runSaveTemplate({
        editor,
        templateId,
        metadata,
      });
    } else {
      return;
    }

    if (result.ok) {
      const { template } = result;
      applyTemplateWrite(template.id, template);
      setMetadata((prev) => ({ ...prev, id: template.id }));

      if (editRevision.current === savedRevision) {
        if (normalizedNativeTemplateText) {
          setNativeTemplateText(normalizedNativeTemplateText);
        }

        dispatchUi({ type: "set_unsaved_changes", value: false });
      }

      toast.success("Template saved", {
        description: `"${metadata.name}" has been saved successfully`,
        duration: 3000,
      });

      return;
    }

    const { error } = result;
    toast.error(
      isUnknownOutcome(error) ? UNKNOWN_WRITE_TITLES.save : "Save failed",
      { description: error.message },
    );

    if (retry && error instanceof RefusedWriteError && error.status === 400) {
      sentDrafts.current.set(saveTarget, retry);
      afterWriteError(retry.error, saveTarget);

      return;
    }

    if (!metadata.id && templateId && isUnknownOutcome(error)) {
      sentDrafts.current.set(saveTarget, { id: templateId, metadata, error });
    }

    afterWriteError(error, saveTarget);
  }, [
    afterWriteError,
    applyTemplateWrite,
    metadata,
    nativeTemplateText,
    recovery,
    saveTarget,
  ]);

  const handleConfirmSave = useCallback(async () => {
    if (saveInFlightRef.current || isWriteHeld) {
      return;
    }

    saveInFlightRef.current = true;

    try {
      await saveTemplate();
    } finally {
      saveInFlightRef.current = false;
      dispatchUi({ type: "set_saving", value: false });
    }
  }, [isWriteHeld, saveTemplate]);

  const handleDelete = useCallback(async () => {
    if (!metadata.id || isWriteHeld) {
      return;
    }

    dispatchUi({ type: "set_show_delete_dialog", value: false });

    try {
      await archivePdfTemplate(metadata.id);
    } catch (error) {
      toast.error(
        isUnknownOutcome(error)
          ? UNKNOWN_WRITE_TITLES.archive
          : "Archive failed",
        {
          description: error instanceof Error ? error.message : ARCHIVE_REFUSED,
        },
      );

      if (error instanceof Error) {
        afterWriteError(error, archiveThing(metadata.id));
      }

      return;
    }

    toast.success("Template archived");
    applyTemplateWrite(metadata.id);
    setDraft(newPdfDraft());
    setMetadata(DEFAULT_PDF_METADATA);
    currentDesignRef.current = null;
    setNativeTemplateText(
      stringifyNativeTemplate(
        createNativeTemplateFromMetadata(DEFAULT_PDF_METADATA),
      ),
    );
    setNativePreview(EMPTY_NATIVE_PREVIEW_STATE);

    if (editorRef.current) {
      editorRef.current.loadDesign(DEFAULT_DESIGN);
    }

    dispatchUi({ type: "set_unsaved_changes", value: false });
  }, [afterWriteError, applyTemplateWrite, isWriteHeld, metadata.id]);

  const handleCopyHtml = useCallback(async () => {
    if (copyHtmlInFlightRef.current) {
      return;
    }

    copyHtmlInFlightRef.current = true;

    if (copiedHtmlTimeoutRef.current !== null) {
      window.clearTimeout(copiedHtmlTimeoutRef.current);
      copiedHtmlTimeoutRef.current = null;
    }

    dispatchUi({ type: "set_copying_html", value: true });

    const format =
      metadata.engine === "asym_pdf_document_builder" ? "JSON" : "HTML";

    try {
      const clipboard: unknown = navigator.clipboard;

      if (!hasClipboardWriteText(clipboard)) {
        toast.error("Copy unavailable", {
          description:
            "Clipboard access is unavailable. Download the source instead.",
        });

        return;
      }

      await clipboard.writeText(exportedHtml);
      dispatchUi({ type: "set_copied_html", value: true });
      copiedHtmlTimeoutRef.current = window.setTimeout(() => {
        copiedHtmlTimeoutRef.current = null;
        dispatchUi({ type: "set_copied_html", value: false });
      }, 2000);
      toast.success(`${format} copied to clipboard`);
    } catch {
      toast.error("Copy failed", {
        description: `Could not copy ${format} to the clipboard. Try again or download the source.`,
      });
    } finally {
      copyHtmlInFlightRef.current = false;
      dispatchUi({ type: "set_copying_html", value: false });
    }
  }, [exportedHtml, metadata.engine]);

  const handleDownloadHtml = useCallback(() => {
    const isNative = metadata.engine === "asym_pdf_document_builder";

    const blob = new Blob([exportedHtml], {
      type: isNative ? "application/json" : "text/html",
    });

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${metadata.name.toLowerCase().replaceAll(/\s+/g, "-")}.${
      isNative ? "json" : "html"
    }`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success(isNative ? "JSON downloaded" : "HTML downloaded");
  }, [exportedHtml, metadata.engine, metadata.name]);

  const handlePreview = useCallback(
    async (device: PreviewDevice) => {
      if (metadata.engine === "asym_pdf_document_builder") {
        dispatchUi({ type: "set_preview_device", value: device });

        try {
          const template = parseNativeTemplateJson(nativeTemplateText);
          setNativePreview((prev) => ({
            ...prev,
            error: null,
            status: "loading",
          }));
          const preview = await runNativePreview(template);
          setNativePreview({
            diagnostics: preview.diagnostics,
            error: null,
            html: preview.html,
            status: "success",
          });
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : "Failed to preview native template";

          setNativePreview((prev) => ({
            ...prev,
            error: message,
            status: "error",
          }));
        }

        return;
      }

      if (!editorRef.current) {
        return;
      }

      dispatchUi({ type: "set_preview_device", value: device });
      editorRef.current.showPreview(device);
    },
    [metadata.engine, nativeTemplateText],
  );

  const replaceWithNewTemplate = useCallback(() => {
    setDraft(newPdfDraft());
    setMetadata(DEFAULT_PDF_METADATA);
    currentDesignRef.current = null;
    setNativePreview(EMPTY_NATIVE_PREVIEW_STATE);

    if (editorRef.current) {
      editorRef.current.loadDesign(DEFAULT_DESIGN);
    }

    dispatchUi({ type: "set_unsaved_changes", value: false });
  }, []);

  const replaceWithNewNativeTemplate = useCallback(() => {
    const nextMetadata: PDFMetadata = {
      ...DEFAULT_PDF_METADATA,
      engine: "asym_pdf_document_builder",
    };

    const template = createNativeTemplateFromMetadata(nextMetadata);

    setDraft(newPdfDraft());
    setMetadata(metadataFromNativeTemplate(template, null));
    setNativeTemplateText(stringifyNativeTemplate(template));
    setNativePreview(EMPTY_NATIVE_PREVIEW_STATE);
    currentDesignRef.current = null;
    dispatchUi({ type: "set_unsaved_changes", value: false });
  }, []);

  const refreshTemplates = async () => {
    if (templateRead.current) {
      return;
    }

    if (heldWrite) {
      readAgain();
    } else {
      await loadTemplates();
    }
  };

  const replaceWithTemplate = useLatestCallback((id: string) => {
    const cannotOpen = (description: string) =>
      toast.error("This template can’t be opened", { description });

    const template = templateList.data?.find((row) => row.id === id);

    if (!template) {
      cannotOpen("It’s no longer available in the template list.");

      return;
    }

    if (template.engine === "asym_pdf_document_builder") {
      const stored = DocumentTemplateV1Schema.safeParse(template.design);

      if (!stored.success) {
        cannotOpen("Its stored design can’t be read.");

        return;
      }

      const nativeTemplate = stored.data;
      setMetadata(metadataFromNativeTemplate(nativeTemplate, template.id));
      setNativeTemplateText(stringifyNativeTemplate(nativeTemplate));
      setNativePreview(EMPTY_NATIVE_PREVIEW_STATE);
      currentDesignRef.current = null;
    } else {
      const {
        page_size: pageSize,
        orientation,
        design: storedDesign,
      } = template;

      const parsedDesign = storedUnlayerDesignSchema.safeParse(storedDesign);

      if (pageSize === null || orientation === null || !parsedDesign.success) {
        cannotOpen("Its page size, orientation or design is unavailable.");

        return;
      }

      setMetadata({
        id: template.id,
        name: template.name,
        description: template.description ?? "",
        category: template.category,
        pageSize,
        orientation,
        engine: "unlayer",
      });
      const design: UnlayerDesignJSON = parsedDesign.data;
      currentDesignRef.current = design;
      editorRef.current?.loadDesign(design);
    }

    dispatchUi({ type: "set_unsaved_changes", value: false });
    setShowTemplatePicker(false);
    toast.success("PDF template opened", {
      description: template.name,
    });
  });

  return {
    editorRef,
    metadata,
    setMetadata,
    dispatchUi,
    isEditorReady,
    isSaving,
    isExporting,
    hasUnsavedChanges,
    previewDevice,
    showSaveDialog,
    showExportDialog,
    showDeleteDialog,
    showTemplatePicker,
    setShowTemplatePicker,
    templates: templateList.data ?? [],
    isLoadingTemplates: isLoadingTemplates && templateList.data === null,
    templateLoadFailed: !isLoadingTemplates && Boolean(templateList.blocking),
    templateRefreshFailed:
      !isLoadingTemplates && Boolean(templateList.retained),
    isWriteHeld,
    heldWrite,
    heldReadFailed,
    readAgain: () => runDetached(refreshTemplates()),
    draftMatch,
    saveAnother: Boolean(recovery?.templateId),
    discardGuard,
    exportedHtml,
    studioConfig,
    isFullscreen,
    copiedHtml,
    isCopyingHtml,
    nativeTemplateText,
    nativePreview,
    handleUndo,
    handleRedo,
    handleSaveClick,
    handleExportHtml,
    handleExportPDF,
    handleEditorReady,
    handleDesignUpdate,
    handleNativeTemplateTextChange,
    handleConfirmSave,
    handleDelete,
    handleCopyHtml,
    handleDownloadHtml,
    handlePreview,
    handleNewTemplate: () => {
      if (!isSaving && !isExporting) {
        discardGuard.requestAction(replaceWithNewTemplate);
      }
    },
    handleNewNativeTemplate: () => {
      if (!isSaving && !isExporting) {
        discardGuard.requestAction(replaceWithNewNativeTemplate);
      }
    },
    handleOpenTemplatePicker: () => {
      setShowTemplatePicker(true);

      return refreshTemplates();
    },
    handleSelectTemplate: ({ id }: PDFTemplateListEntry) => {
      if (isSaving || isExporting) {
        return;
      }

      setShowTemplatePicker(false);

      if (id === metadata.id) {
        return;
      }

      discardGuard.requestAction(() => replaceWithTemplate(id));
    },
  };
}

export function PDFWorkspace({
  DocumentEditor,
}: {
  DocumentEditor: React.ComponentType<
    React.ComponentProps<typeof LegacyUnlayerDocumentEditor>
  >;
}) {
  const {
    editorRef,
    metadata,
    setMetadata,
    dispatchUi,
    isEditorReady,
    isSaving,
    isExporting,
    hasUnsavedChanges,
    previewDevice,
    showSaveDialog,
    showExportDialog,
    showDeleteDialog,
    showTemplatePicker,
    setShowTemplatePicker,
    templates,
    isLoadingTemplates,
    templateLoadFailed,
    templateRefreshFailed,
    isWriteHeld,
    heldWrite,
    heldReadFailed,
    readAgain,
    draftMatch,
    saveAnother,
    discardGuard,
    exportedHtml,
    studioConfig,
    isFullscreen,
    copiedHtml,
    isCopyingHtml,
    nativeTemplateText,
    nativePreview,
    handleUndo,
    handleRedo,
    handleSaveClick,
    handleExportHtml,
    handleExportPDF,
    handleEditorReady,
    handleDesignUpdate,
    handleNativeTemplateTextChange,
    handleConfirmSave,
    handleDelete,
    handleCopyHtml,
    handleDownloadHtml,
    handlePreview,
    handleNewTemplate,
    handleNewNativeTemplate,
    handleOpenTemplatePicker,
    handleSelectTemplate,
  } = usePDFStudioController();

  const storedDraft = draftMatch?.template ?? null;
  const rootRef = useRef<HTMLDivElement>(null);
  useStudioFullscreen(isFullscreen, rootRef);
  const isNativeBuilder = metadata.engine === "asym_pdf_document_builder";
  const effectiveEditorReady = isNativeBuilder || isEditorReady;

  return (
    <div
      ref={rootRef}
      className={cn(
        "flex flex-col bg-background",
        isFullscreen
          ? "fixed inset-0 z-50 overflow-hidden"
          : "h-full min-h-0 overflow-hidden",
      )}
    >
      <PDFStudioHeaderSection
        metadata={metadata}
        status={{
          hasUnsavedChanges,
          isEditorReady: effectiveEditorReady,
          isSaving,
          isWriteHeld,
          isExporting,
          previewDevice,
          isFullscreen,
          engine: metadata.engine,
          nativeBuilderEnabled: nativeBuilderPublicEnabled,
          exportsWithBranding:
            !isNativeBuilder &&
            !!studioConfig?.account.isConfigured &&
            !studioConfig.account.isWhiteLabel,
          pdfExportBlocked: isUnlayerPdfExportBlocked({
            engine: metadata.engine,
            config: studioConfig,
          }),
        }}
        actions={{
          onUndo: handleUndo,
          onRedo: handleRedo,
          onPreview: (device) => runDetached(handlePreview(device)),
          onExportPDF: () => runDetached(handleExportPDF()),
          onExportHtml: () => runDetached(handleExportHtml()),
          onSaveClick: handleSaveClick,
          onNewTemplate: handleNewTemplate,
          onNewNativeTemplate: handleNewNativeTemplate,
          onLoadTemplate: () => runDetached(handleOpenTemplatePicker()),
          onToggleFullscreen: () => dispatchUi({ type: "toggle_fullscreen" }),
          onOpenDeleteDialog: () =>
            dispatchUi({ type: "set_show_delete_dialog", value: true }),
        }}
      />

      {heldWrite ? (
        <div className="shrink-0 border-b px-4 py-3">
          <UnconfirmedWriteAlert
            title={
              heldWrite.thing.startsWith("archive:")
                ? UNKNOWN_WRITE_TITLES.archive
                : UNKNOWN_WRITE_TITLES.save
            }
            write={heldWrite}
            readFailed={heldReadFailed}
            readLabel="Reload PDF templates"
            onReadAgain={readAgain}
          />
        </div>
      ) : null}

      {draftMatch ? (
        <div className="shrink-0 border-b px-4 py-3">
          <Alert role="status">
            <AlertTitle>Saved templates read again</AlertTitle>
            <AlertDescription>
              <p>
                {storedDraft
                  ? `A stored template matches this draft: “${storedDraft.name}”.`
                  : "No stored template matches this draft."}
              </p>
              {storedDraft ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleSelectTemplate(storedDraft)}
                >
                  Open it
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      <div className="flex-1 relative min-w-0 overflow-hidden bg-muted/30">
        {isNativeBuilder ? (
          <NativePdfDocumentBuilderSection
            templateText={nativeTemplateText}
            preview={nativePreview}
            onTemplateTextChange={handleNativeTemplateTextChange}
            onPreview={() => runDetached(handlePreview(previewDevice))}
          />
        ) : (
          <ScrollArea
            className="h-full"
            scrollbars="horizontal"
            viewportProps={{
              role: "region",
              "aria-label": "PDF editor canvas",
              tabIndex: 0,
              className:
                "overflow-x-auto! overflow-y-hidden! focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            }}
            contentClassName="h-full"
          >
            <div
              className={cn(
                "relative h-full",
                effectiveEditorReady && "min-w-5xl lg:min-w-0",
              )}
            >
              <DocumentEditor
                editorId="pdf-studio-editor"
                onReady={handleEditorReady}
                onDesignUpdate={handleDesignUpdate}
                ref={editorRef}
                className="absolute inset-0"
                appearance={{
                  theme: "modern_light",
                  panels: {
                    tools: {
                      dock: "right",
                      collapsible: true,
                      defaultUncollapsed: true,
                    },
                  },
                }}
              />
            </div>
          </ScrollArea>
        )}
      </div>

      <PDFSaveDialogSection
        open={showSaveDialog}
        onOpenChange={(open) =>
          dispatchUi({ type: "set_show_save_dialog", value: open })
        }
        metadata={metadata}
        setMetadata={setMetadata}
        isSaving={isSaving}
        saveAnother={saveAnother}
        onConfirmSave={() => runDetached(handleConfirmSave())}
      />

      <PDFExportDialogSection
        open={showExportDialog}
        onOpenChange={(open) =>
          dispatchUi({ type: "set_show_export_dialog", value: open })
        }
        engine={metadata.engine}
        exportedHtml={exportedHtml}
        copiedHtml={copiedHtml}
        isCopyingHtml={isCopyingHtml}
        onCopyHtml={() => runDetached(handleCopyHtml())}
        onDownloadHtml={handleDownloadHtml}
      />

      <PDFDeleteDialogSection
        open={showDeleteDialog}
        onOpenChange={(open) =>
          dispatchUi({ type: "set_show_delete_dialog", value: open })
        }
        templateName={metadata.name}
        onDelete={() => runDetached(handleDelete())}
      />

      <PDFTemplatePickerDialog
        open={showTemplatePicker}
        onOpenChange={setShowTemplatePicker}
        templates={templates}
        isLoading={isLoadingTemplates}
        loadFailed={templateLoadFailed}
        refreshFailed={templateRefreshFailed}
        onRetry={() => {
          runDetached(handleOpenTemplatePicker());
        }}
        onSelect={handleSelectTemplate}
      />
      <StudioDiscardDialog guard={discardGuard} />
    </div>
  );
}

export default function PDFStudio() {
  return <PDFWorkspace DocumentEditor={LegacyUnlayerDocumentEditor} />;
}
