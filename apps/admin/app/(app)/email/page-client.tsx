"use client";

"use no memo";

import { getEmailStudioConfig } from "@asym/config/email-studio";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import {
  getAdminSurfaceQueryKey,
  invalidateAdminSurfaceQuery,
} from "@asym/database/query-keys";
import {
  EMPTY_REACT_EMAIL_DESIGN,
  isRecord,
} from "@asym/email/email-builder-types";
import type {
  EmailStudioEditorHandle,
  EmailStudioExportOptions,
} from "@asym/email/email-builder-types";
import { useShortcut } from "@asym/ui/components/primitives/shortcut";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { EmailStudioEditor } from "@asym/ui/components/studio/EmailStudioEditor";
import { EmailStudioPreviewDialog } from "@asym/ui/components/studio/EmailStudioPreview";
import { cn } from "@asym/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useReducer, useRef, useState } from "react";
import { toast } from "sonner";

import {
  fetchEmailTemplates,
  persistEmailTemplate,
  sendTemplateTestEmail,
} from "./email-studio-api";
import { EmailStudioExportDialog } from "./email-studio-export-dialog";
import {
  EMAIL_STUDIO_SHORTCUTS,
  EmailStudioHeader,
} from "./email-studio-header";
import { EmailStudioSaveDialog } from "./email-studio-save-dialog";
import { EmailStudioTemplatePickerDialog } from "./email-studio-template-picker-dialog";
import { EmailStudioTestSendDialog } from "./email-studio-test-send-dialog";
import {
  emailStudioUiReducer,
  INITIAL_EMAIL_STUDIO_UI_STATE,
} from "./email-studio-ui-reducer";
import {
  StudioDiscardDialog,
  useStudioDiscardGuard,
} from "../../../features/studios/studio-discard-guard";
import { useStudioSaveShortcut } from "../../../features/studios/studio-save-shortcut";

import type {
  EmailMetadata,
  EmailStudioUiAction,
  EmailStudioUiState,
  EmailTemplateListEntry,
  PreviewDevice,
  PreviewResult,
} from "./email-studio-types";

import { useStudioFullscreen } from "@/components/studio/shell-navigation-guard";
import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { UnconfirmedWriteAlert } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import type { ReadSource } from "@/features/mission-control/use-reread-after-unknown";

import { runDetached } from "../_lib/route-guards";

type EmailEditorDesign = Parameters<EmailStudioEditorHandle["loadDesign"]>[0];

const DEFAULT_METADATA: EmailMetadata = {
  id: null,
  name: "Untitled email",
  subject: "",
  preheader: "",
};

const UNKNOWN_SAVE_TITLE = "Template may have been saved";
const TEMPLATES_KEY = getAdminSurfaceQueryKey("emailTemplates");

const emailTemplateWriteVersions = new WeakMap<
  ReturnType<typeof useQueryClient>,
  number
>();

function bumpEmailTemplateWriteVersion(
  client: ReturnType<typeof useQueryClient>,
): void {
  emailTemplateWriteVersions.set(
    client,
    (emailTemplateWriteVersions.get(client) ?? 0) + 1,
  );
}

function readEmailTemplateWriteVersion(
  client: ReturnType<typeof useQueryClient>,
): number {
  return emailTemplateWriteVersions.get(client) ?? 0;
}

const TEST_SEND_KEY = ["admin", "email", "test-send"] as const;

const TEST_SENDS_ARE_NEVER_READ: ReadSource = {
  refetch: async () => ({ isSuccess: false }),
};

const newDraft = () => `draft:${crypto.randomUUID()}`;

function storedAsSent(
  template: EmailTemplateListEntry,
  sent: EmailMetadata,
): boolean {
  return (
    template.builder === "react_email" &&
    template.name === sent.name.trim() &&
    (template.default_subject ?? "") === sent.subject &&
    (template.default_preheader ?? "") === sent.preheader
  );
}

function coercePreviewText(value: string | null | undefined): string {
  return value ?? "";
}

function studioExportOptions(
  metadata: EmailMetadata,
  minifyHtml: boolean | undefined,
  subject = metadata.subject,
): EmailStudioExportOptions {
  return {
    subject,
    preheader: metadata.preheader,
    minify: minifyHtml ?? true,
  };
}

function previewFromTemplate(template: EmailTemplateListEntry): PreviewResult {
  return {
    html: coercePreviewText(template.html_content),
    text: coercePreviewText(template.text_content),
    subject: coercePreviewText(template.default_subject),
    preheader: coercePreviewText(template.default_preheader),
    builder: template.builder,
    builderVersion: template.builder_version ?? undefined,
    design: template.design_json,
  };
}

function useEmailStudioAuthoringActions({
  syncHistory,
  ui,
  isLegacyReadOnly,
  editorRef,
  pendingDesignRef,
  dispatch,
  legacyPreviewResult,
  setPreviewResult,
  metadata,
  canEditCurrentTemplate,
  setInitialDesign,
  setMetadata,
  queryClient,
  saveInFlightRef,
  testSendInFlightRef,
  setShowTestSendDialog,
  setLegacyPreviewResult,
  setShowTemplatePicker,
  saveHeld,
  afterSaveError,
  startDraft,
}: {
  syncHistory: () => void;
  ui: EmailStudioUiState;
  isLegacyReadOnly: boolean;
  editorRef: React.RefObject<EmailStudioEditorHandle | null>;
  pendingDesignRef: React.RefObject<EmailEditorDesign | null>;
  dispatch: React.Dispatch<EmailStudioUiAction>;
  legacyPreviewResult: PreviewResult | null;
  setPreviewResult: React.Dispatch<React.SetStateAction<PreviewResult | null>>;
  metadata: EmailMetadata;
  canEditCurrentTemplate: boolean;
  setInitialDesign: React.Dispatch<React.SetStateAction<EmailEditorDesign>>;
  setMetadata: React.Dispatch<React.SetStateAction<EmailMetadata>>;
  queryClient: ReturnType<typeof useQueryClient>;
  saveInFlightRef: React.RefObject<boolean>;
  testSendInFlightRef: React.RefObject<boolean>;
  setShowTestSendDialog: React.Dispatch<React.SetStateAction<boolean>>;
  setLegacyPreviewResult: React.Dispatch<
    React.SetStateAction<PreviewResult | null>
  >;
  setShowTemplatePicker: React.Dispatch<React.SetStateAction<boolean>>;
  saveHeld: boolean;
  afterSaveError: (error: Error, sent: EmailMetadata) => void;
  startDraft: () => void;
}) {
  const canPreview = ui.isEditorReady || isLegacyReadOnly;
  const minifyHtml = ui.studioConfig?.export.minifyHtml;

  const loadEditorDesign = useCallback(
    (design: EmailEditorDesign) => {
      if (ui.isEditorReady && editorRef.current) {
        pendingDesignRef.current = null;
        editorRef.current.loadDesign(design);

        return;
      }

      pendingDesignRef.current = design;
    },
    [editorRef, pendingDesignRef, ui.isEditorReady],
  );

  const handleEditorReady = useCallback(() => {
    dispatch({ type: "editor_ready", config: getEmailStudioConfig() });
    const pending = pendingDesignRef.current;

    if (pending !== null) {
      pendingDesignRef.current = null;
      editorRef.current?.loadDesign(pending);
    }

    syncHistory();
  }, [dispatch, editorRef, pendingDesignRef, syncHistory]);

  const handleUndo = useCallback(() => {
    editorRef.current?.undo();
    syncHistory();
  }, [editorRef, syncHistory]);

  const handleRedo = useCallback(() => {
    editorRef.current?.redo();
    syncHistory();
  }, [editorRef, syncHistory]);

  const handlePreview = useCallback(
    async (device: PreviewDevice) => {
      dispatch({ type: "set_preview_device", device });

      if (isLegacyReadOnly && legacyPreviewResult) {
        setPreviewResult(legacyPreviewResult);

        return;
      }

      const editor = editorRef.current;

      if (!editor) {
        return;
      }

      try {
        const exported = await editor.exportEmail(
          studioExportOptions(metadata, minifyHtml),
        );

        setPreviewResult(exported);
      } catch (error) {
        toast.error("Preview failed", {
          description:
            error instanceof Error ? error.message : "Could not export email.",
        });
      }
    },
    [
      dispatch,
      editorRef,
      isLegacyReadOnly,
      legacyPreviewResult,
      metadata,
      setPreviewResult,
      minifyHtml,
    ],
  );

  const handleExportHtml = useCallback(async () => {
    if (isLegacyReadOnly) {
      toast.error("Legacy templates are preview-only in Email Studio");

      return;
    }

    const editor = editorRef.current;

    if (!editor) {
      return;
    }

    try {
      const exported = await editor.exportEmail(
        studioExportOptions(metadata, minifyHtml),
      );

      dispatch({ type: "open_export_dialog", html: exported.html });
    } catch (error) {
      toast.error("Export failed", {
        description:
          error instanceof Error ? error.message : "Could not export HTML.",
      });
    }
  }, [dispatch, editorRef, isLegacyReadOnly, metadata, minifyHtml]);

  const persistCurrentTemplate = useCallback(
    async (metadataOverride?: EmailMetadata) => {
      const editor = editorRef.current;

      if (
        !canEditCurrentTemplate ||
        pendingDesignRef.current !== null ||
        !editor
      ) {
        throw new Error("Email editor is not ready.");
      }

      const nextMetadata = metadataOverride ?? metadata;

      const exportResult = await editor.exportEmail(
        studioExportOptions(nextMetadata, minifyHtml),
      );

      const saved = await persistEmailTemplate(nextMetadata, exportResult);

      const nextDesign: EmailEditorDesign = isRecord(exportResult.design)
        ? exportResult.design
        : EMPTY_REACT_EMAIL_DESIGN;

      setInitialDesign(nextDesign);
      setMetadata({
        ...nextMetadata,
        id: saved.id,
        name: saved.name,
      });

      if (nextMetadata.id !== saved.id) {
        pendingDesignRef.current = null;
        dispatch({ type: "editor_unmounted" });
      }

      dispatch({ type: "set_unsaved_changes", unsaved: false });
      bumpEmailTemplateWriteVersion(queryClient);
      queryClient.setQueryData<EmailTemplateListEntry[]>(
        TEMPLATES_KEY,
        (templates) => {
          if (!templates) {
            return templates;
          }

          const others = templates.filter((row) => row.id !== saved.id);

          return saved.is_active ? [saved, ...others] : others;
        },
      );
      runDetached(invalidateAdminSurfaceQuery(queryClient, "emailTemplates"));

      return saved;
    },
    [
      canEditCurrentTemplate,
      dispatch,
      editorRef,
      metadata,
      pendingDesignRef,
      queryClient,
      setInitialDesign,
      setMetadata,
      minifyHtml,
    ],
  );

  const handleSaveClick = useCallback(() => {
    if (isLegacyReadOnly) {
      toast.error("Legacy templates are read-only in Email Studio");

      return;
    }

    if (saveInFlightRef.current || testSendInFlightRef.current) {
      return;
    }

    dispatch({ type: "set_show_save_dialog", open: true });
  }, [dispatch, isLegacyReadOnly, saveInFlightRef, testSendInFlightRef]);

  const handleConfirmSave = useCallback(
    async (next: EmailMetadata) => {
      if (
        saveHeld ||
        saveInFlightRef.current ||
        testSendInFlightRef.current ||
        isLegacyReadOnly ||
        !canEditCurrentTemplate ||
        pendingDesignRef.current !== null
      ) {
        return;
      }

      saveInFlightRef.current = true;
      dispatch({ type: "set_saving", saving: true });

      try {
        await persistCurrentTemplate(next);
        toast.success("Template saved", {
          description: `"${next.name}" has been saved successfully.`,
        });
        dispatch({ type: "set_show_save_dialog", open: false });
      } catch (error) {
        toast.error(
          isUnknownOutcome(error) ? UNKNOWN_SAVE_TITLE : "Save failed",
          {
            description:
              error instanceof Error
                ? error.message
                : "Could not save template.",
          },
        );

        if (error instanceof Error) {
          afterSaveError(error, next);
        }
      } finally {
        saveInFlightRef.current = false;
        dispatch({ type: "set_saving", saving: false });
      }
    },
    [
      afterSaveError,
      canEditCurrentTemplate,
      dispatch,
      isLegacyReadOnly,
      pendingDesignRef,
      persistCurrentTemplate,
      saveHeld,
      saveInFlightRef,
      testSendInFlightRef,
    ],
  );

  const handleNewTemplate = useCallback(() => {
    if (saveInFlightRef.current || testSendInFlightRef.current) {
      return;
    }

    setShowTestSendDialog(false);
    dispatch({ type: "set_show_save_dialog", open: false });
    const remountEditor = metadata.id !== null || isLegacyReadOnly;
    startDraft();
    setMetadata(DEFAULT_METADATA);
    setPreviewResult(null);
    setLegacyPreviewResult(null);
    setInitialDesign(EMPTY_REACT_EMAIL_DESIGN);
    dispatch({ type: "set_unsaved_changes", unsaved: false });

    if (remountEditor) {
      pendingDesignRef.current = null;
      dispatch({ type: "editor_unmounted" });
    } else {
      loadEditorDesign(EMPTY_REACT_EMAIL_DESIGN);
    }
  }, [
    dispatch,
    isLegacyReadOnly,
    loadEditorDesign,
    metadata.id,
    pendingDesignRef,
    saveInFlightRef,
    setInitialDesign,
    setLegacyPreviewResult,
    setMetadata,
    setPreviewResult,
    setShowTestSendDialog,
    startDraft,
    testSendInFlightRef,
  ]);

  const handleSelectTemplate = useCallback(
    (template: EmailTemplateListEntry) => {
      if (saveInFlightRef.current || testSendInFlightRef.current) {
        return;
      }

      setShowTemplatePicker(false);
      setShowTestSendDialog(false);
      dispatch({ type: "set_show_save_dialog", open: false });

      if (template.builder === "react_email" && template.id === metadata.id) {
        return;
      }

      const preview = previewFromTemplate(template);
      setMetadata({
        id: template.id,
        name: template.name,
        subject: coercePreviewText(template.default_subject),
        preheader: coercePreviewText(template.default_preheader),
      });
      const legacy = template.builder !== "react_email";

      if (legacy || !isRecord(template.design_json)) {
        pendingDesignRef.current = null;
        setLegacyPreviewResult(preview);
        setPreviewResult(preview);
        setInitialDesign(EMPTY_REACT_EMAIL_DESIGN);
        dispatch({ type: "editor_unmounted" });
        dispatch({ type: "set_unsaved_changes", unsaved: false });
        toast.info(
          legacy
            ? "Legacy template opened read-only"
            : "Template opened read-only",
          {
            description: legacy
              ? "Legacy templates cannot be edited in React Email. Showing a preview."
              : "Its stored design can’t be read, so it can’t be edited here. Showing a preview.",
          },
        );

        return;
      }

      const design: EmailEditorDesign = template.design_json;
      setLegacyPreviewResult(null);
      setPreviewResult(null);
      setInitialDesign(design);
      pendingDesignRef.current = null;
      dispatch({ type: "editor_unmounted" });
      dispatch({ type: "set_unsaved_changes", unsaved: false });
    },
    [
      dispatch,
      metadata.id,
      pendingDesignRef,
      setInitialDesign,
      setLegacyPreviewResult,
      setMetadata,
      setPreviewResult,
      setShowTemplatePicker,
      setShowTestSendDialog,
      saveInFlightRef,
      testSendInFlightRef,
    ],
  );

  return {
    handleEditorReady,
    handleUndo,
    handleRedo,
    handlePreview,
    handleExportHtml,
    handleSaveClick,
    handleConfirmSave,
    handleNewTemplate,
    handleSelectTemplate,
    canPreview,
  };
}

function useEmailStudioTestDelivery({
  testSendInFlightRef,
  saveInFlightRef,
  isLegacyReadOnly,
  canEditCurrentTemplate,
  pendingDesignRef,
  editorRef,
  setIsSendingTest,
  setTestSendError,
  testSendHeld,
  afterTestSendError,
  metadata,
  ui,
  testToEmail,
  setShowTestSendDialog,
  setTestToEmail,
}: {
  testSendInFlightRef: React.RefObject<boolean>;
  saveInFlightRef: React.RefObject<boolean>;
  isLegacyReadOnly: boolean;
  canEditCurrentTemplate: boolean;
  pendingDesignRef: React.RefObject<EmailEditorDesign | null>;
  editorRef: React.RefObject<EmailStudioEditorHandle | null>;
  setIsSendingTest: React.Dispatch<React.SetStateAction<boolean>>;
  setTestSendError: React.Dispatch<React.SetStateAction<string | null>>;
  testSendHeld: boolean;
  afterTestSendError: (error: Error) => void;
  metadata: EmailMetadata;
  ui: EmailStudioUiState;
  testToEmail: string;
  setShowTestSendDialog: React.Dispatch<React.SetStateAction<boolean>>;
  setTestToEmail: React.Dispatch<React.SetStateAction<string>>;
}) {
  const minifyHtml = ui.studioConfig?.export.minifyHtml;

  const handleConfirmTestSend = useCallback(async () => {
    if (
      testSendHeld ||
      testSendInFlightRef.current ||
      saveInFlightRef.current ||
      isLegacyReadOnly ||
      !canEditCurrentTemplate ||
      pendingDesignRef.current !== null
    ) {
      return;
    }

    const editor = editorRef.current;

    if (!editor) {
      return;
    }

    testSendInFlightRef.current = true;
    setIsSendingTest(true);
    setTestSendError(null);

    try {
      const exportResult = await editor.exportEmail(
        studioExportOptions(
          metadata,
          minifyHtml,
          metadata.subject || metadata.name,
        ),
      );

      await sendTemplateTestEmail(testToEmail, metadata, exportResult);
      toast.success("Test email sent", {
        description: `Resend accepted the message for ${testToEmail}.`,
      });
      setShowTestSendDialog(false);
      setTestToEmail("");
    } catch (error) {
      setTestSendError(
        error instanceof Error
          ? error.message
          : "Could not send the test email.",
      );

      if (error instanceof Error) {
        afterTestSendError(error);
      }
    } finally {
      testSendInFlightRef.current = false;
      setIsSendingTest(false);
    }
  }, [
    canEditCurrentTemplate,
    editorRef,
    isLegacyReadOnly,
    metadata,
    pendingDesignRef,
    saveInFlightRef,
    setIsSendingTest,
    setTestSendError,
    afterTestSendError,
    setShowTestSendDialog,
    setTestToEmail,
    testSendHeld,
    testSendInFlightRef,
    testToEmail,
    minifyHtml,
  ]);

  return { handleConfirmTestSend };
}

function useEmailStudioExportAndShortcuts({
  syncHistory,
  ui,
  otherDialogOpen,
  dispatch,
  metadata,
  canEditCurrentTemplate,
  saveInFlightRef,
  testSendInFlightRef,
  editorRef,
  handleExportHtml,
}: {
  syncHistory: () => void;
  ui: EmailStudioUiState;
  otherDialogOpen: boolean;
  dispatch: React.Dispatch<EmailStudioUiAction>;
  metadata: EmailMetadata;
  canEditCurrentTemplate: boolean;
  saveInFlightRef: React.RefObject<boolean>;
  testSendInFlightRef: React.RefObject<boolean>;
  editorRef: React.RefObject<EmailStudioEditorHandle | null>;
  handleExportHtml: () => Promise<void>;
}) {
  const handleCopyHtml = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(ui.exportedHtml);
      dispatch({ type: "set_copied_html", copied: true });
      window.setTimeout(() => {
        dispatch({ type: "set_copied_html", copied: false });
      }, 2000);
    } catch {
      toast.error("Copy failed", {
        description: "Could not copy HTML to the clipboard.",
      });
    }
  }, [dispatch, ui.exportedHtml]);

  const handleDownloadHtml = useCallback(() => {
    const blob = new Blob([ui.exportedHtml], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${metadata.name || "email-template"}.html`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [metadata.name, ui.exportedHtml]);

  useStudioSaveShortcut(EMAIL_STUDIO_SHORTCUTS.save, {
    saveDialogOpen: ui.showSaveDialog,
    otherDialogOpen,
    openSaveDialog: () => {
      if (
        canEditCurrentTemplate &&
        !saveInFlightRef.current &&
        !testSendInFlightRef.current
      ) {
        dispatch({ type: "set_show_save_dialog", open: true });
      }
    },
  });
  // A read-only template leaves these keys to the browser.
  const canEdit = () => canEditCurrentTemplate;
  useShortcut(
    EMAIL_STUDIO_SHORTCUTS.undo,
    () => {
      editorRef.current?.undo();
      syncHistory();
    },
    { description: "Undo", when: canEdit, repeat: true },
  );
  useShortcut(
    EMAIL_STUDIO_SHORTCUTS.redo,
    () => {
      editorRef.current?.redo();
      syncHistory();
    },
    { description: "Redo", when: canEdit, repeat: true },
  );
  useShortcut(
    EMAIL_STUDIO_SHORTCUTS.exportHtml,
    () => {
      runDetached(handleExportHtml());
    },
    { description: "Export as HTML", when: canEdit },
  );
  useShortcut(
    ui.isFullscreen ? EMAIL_STUDIO_SHORTCUTS.exitFullscreen : null,
    () => dispatch({ type: "set_fullscreen", fullscreen: false }),
    { description: "Exit full screen" },
  );

  return { handleCopyHtml, handleDownloadHtml };
}

export function EmailWorkspace({
  Editor,
  Preview,
}: {
  Editor: React.ComponentType<React.ComponentProps<typeof EmailStudioEditor>>;
  Preview: React.ComponentType<
    React.ComponentProps<typeof EmailStudioPreviewDialog>
  >;
}) {
  const queryClient = useQueryClient();
  const rootRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EmailStudioEditorHandle>(null);
  const pendingDesignRef = useRef<EmailEditorDesign | null>(null);
  const saveInFlightRef = useRef(false);
  const testSendInFlightRef = useRef(false);
  const [metadata, setMetadata] = useState<EmailMetadata>(DEFAULT_METADATA);

  const [initialDesign, setInitialDesign] = useState<EmailEditorDesign>(
    EMPTY_REACT_EMAIL_DESIGN,
  );

  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(
    null,
  );

  const [legacyPreviewResult, setLegacyPreviewResult] =
    useState<PreviewResult | null>(null);

  const [ui, dispatch] = useReducer(
    emailStudioUiReducer,
    INITIAL_EMAIL_STUDIO_UI_STATE,
  );

  useStudioFullscreen(ui.isFullscreen, rootRef);
  const [showTestSendDialog, setShowTestSendDialog] = useState(false);
  const [testToEmail, setTestToEmail] = useState("");
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testSendError, setTestSendError] = useState<string | null>(null);

  const testSend = useRereadAfterUnknown(
    TEST_SEND_KEY,
    TEST_SENDS_ARE_NEVER_READ,
  );

  const testSendHeld = testSend.unavailable;
  const [draft, setDraft] = useState(newDraft);
  const saveTarget = metadata.id ? `template:${metadata.id}` : draft;
  const sentDrafts = useRef(new Map<string, EmailMetadata>());

  const [draftFound, setDraftFound] = useState<{
    draft: string;
    templateId: string | null;
  } | null>(null);

  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const discardGuard = useStudioDiscardGuard(ui.hasUnsavedChanges);
  const [history, setHistory] = useState({ canUndo: false, canRedo: false });

  const syncHistory = useCallback(() => {
    setHistory({
      canUndo: editorRef.current?.canUndo?.() ?? false,
      canRedo: editorRef.current?.canRedo?.() ?? false,
    });
  }, []);

  const templatesQuery = useQuery({
    ...useListLoadOptions(TEMPLATES_KEY),
    queryKey: TEMPLATES_KEY,
    queryFn: async (request) => {
      const cacheRevision = () =>
        `${request.client.getQueryState(request.queryKey)?.dataUpdateCount ?? 0}:${readEmailTemplateWriteVersion(request.client)}`;

      let revisionBeforeRead: string;
      let templates: EmailTemplateListEntry[];

      do {
        revisionBeforeRead = cacheRevision();
        templates = await fetchEmailTemplates();
      } while (
        cacheRevision() !== revisionBeforeRead &&
        !request.signal.aborted
      );

      return templates;
    },
    enabled: showTemplatePicker,
  });

  const keptTemplates = readKeptLoad(templatesQuery);

  const templateReadPending = () => {
    const state = queryClient.getQueryState(TEMPLATES_KEY);

    return state !== undefined && state.fetchStatus !== "idle";
  };

  const refetchTemplates = () =>
    templatesQuery.refetch({ cancelRefetch: false });

  const templatesReread = useRereadAfterUnknown<EmailTemplateListEntry[]>(
    TEMPLATES_KEY,
    {
      refetch: async () => {
        if (templateReadPending()) {
          await refetchTemplates();
        }

        return await refetchTemplates();
      },
    },
    (things, templates) => {
      for (const thing of things) {
        const sent = sentDrafts.current.get(thing);

        if (!sent) {
          continue;
        }

        sentDrafts.current.delete(thing);
        setDraftFound({
          draft: thing,
          templateId:
            templates?.find((template) => storedAsSent(template, sent))?.id ??
            null,
        });
      }
    },
  );

  const saveHeld = templatesReread.held(saveTarget);

  const retryTemplates = () => {
    if (!templateReadPending()) {
      templatesReread.readAgain();
    }
  };

  const unconfirmedSave = templatesReread.write ? (
    <UnconfirmedWriteAlert
      title={UNKNOWN_SAVE_TITLE}
      write={templatesReread.write}
      readFailed={templatesReread.readFailed}
      readLabel="Reload email templates"
      onReadAgain={retryTemplates}
    />
  ) : null;

  const isLegacyReadOnly = legacyPreviewResult !== null;
  const canEditCurrentTemplate = ui.isEditorReady && !isLegacyReadOnly;

  const {
    handleEditorReady,
    handleUndo,
    handleRedo,
    handlePreview,
    handleExportHtml,
    handleSaveClick,
    handleConfirmSave,
    handleNewTemplate,
    handleSelectTemplate,
    canPreview,
  } = useEmailStudioAuthoringActions({
    ui,
    isLegacyReadOnly,
    syncHistory,
    editorRef,
    pendingDesignRef,
    dispatch,
    legacyPreviewResult,
    setPreviewResult,
    metadata,
    canEditCurrentTemplate,
    setInitialDesign,
    setMetadata,
    queryClient,
    saveInFlightRef,
    testSendInFlightRef,
    setShowTestSendDialog,
    setLegacyPreviewResult,
    setShowTemplatePicker,
    saveHeld,
    afterSaveError: (error, sent) => {
      if (!sent.id) {
        sentDrafts.current.set(saveTarget, sent);
      }

      templatesReread.afterWriteError(error, saveTarget);
    },
    startDraft: () => setDraft(newDraft()),
  });

  const requestTemplate = (templateId: string) => {
    discardGuard.requestAction(() => {
      const list =
        queryClient.getQueryState<EmailTemplateListEntry[]>(TEMPLATES_KEY);

      const template =
        list && readKeptLoad(list).data?.find((row) => row.id === templateId);

      if (!template) {
        toast.error("This template is no longer available");

        return;
      }

      handleSelectTemplate(template);
    });
  };

  const recovery = draftFound?.draft === saveTarget ? draftFound : null;

  const found = recovery &&
    keptTemplates.data && {
      template:
        keptTemplates.data.find(
          (template) => template.id === recovery.templateId,
        ) ?? null,
    };

  const foundNotice = found ? (
    <Alert role="status">
      <AlertTitle>Saved templates read again</AlertTitle>
      <AlertDescription>
        <p>
          {found.template
            ? `A stored template matches this draft: “${found.template.name}”.`
            : "No stored template matches this draft."}
        </p>
        {found.template ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              const stored = found.template;

              if (!stored) {
                return;
              }

              dispatch({ type: "set_show_save_dialog", open: false });
              requestTemplate(stored.id);
            }}
          >
            Open it
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  ) : null;

  const saveNotices =
    unconfirmedSave || foundNotice ? (
      <div className="flex flex-col gap-3">
        {unconfirmedSave}
        {foundNotice}
      </div>
    ) : null;

  const { handleConfirmTestSend } = useEmailStudioTestDelivery({
    testSendInFlightRef,
    saveInFlightRef,
    isLegacyReadOnly,
    canEditCurrentTemplate,
    pendingDesignRef,
    editorRef,
    setIsSendingTest,
    setTestSendError,
    testSendHeld,
    afterTestSendError: testSend.afterWriteError,
    metadata,
    ui,
    testToEmail,
    setShowTestSendDialog,
    setTestToEmail,
  });

  const { handleCopyHtml, handleDownloadHtml } =
    useEmailStudioExportAndShortcuts({
      ui,
      otherDialogOpen:
        previewResult !== null ||
        showTestSendDialog ||
        showTemplatePicker ||
        ui.showExportDialog ||
        discardGuard.pending,
      dispatch,
      metadata,
      canEditCurrentTemplate,
      saveInFlightRef,
      testSendInFlightRef,
      editorRef,
      handleExportHtml,
      syncHistory,
    });

  return (
    <div
      ref={rootRef}
      className={cn(
        "flex flex-col bg-background transition-colors duration-300 motion-reduce:transition-none",
        ui.isFullscreen
          ? "fixed inset-0 z-50 overflow-hidden"
          : "flex-1 min-h-0 overflow-hidden",
      )}
    >
      <EmailStudioHeader
        metadata={metadata}
        onMetadataChange={(next) => {
          setMetadata(next);
          dispatch({ type: "set_unsaved_changes", unsaved: true });
        }}
        isEditorReady={canEditCurrentTemplate}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        canPreview={canPreview}
        isSaving={ui.isSaving}
        isSaveHeld={saveHeld}
        isSendingTest={isSendingTest}
        hasUnsavedChanges={ui.hasUnsavedChanges}
        isFullscreen={ui.isFullscreen}
        previewDevice={ui.previewDevice}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onPreview={(device) => runDetached(handlePreview(device))}
        onPreviewDeviceChange={(device) =>
          dispatch({ type: "set_preview_device", device })
        }
        onExportHtml={() => {
          runDetached(handleExportHtml());
        }}
        onTestSend={() => {
          if (saveInFlightRef.current || testSendInFlightRef.current) {
            return;
          }

          if (!testSendHeld) {
            setTestSendError(null);
          }

          setShowTestSendDialog(true);
        }}
        onInsertMergeTag={(key) => editorRef.current?.insertMergeTag?.(key)}
        onSaveClick={handleSaveClick}
        onNewTemplate={() => {
          if (saveInFlightRef.current || testSendInFlightRef.current) {
            return;
          }

          discardGuard.requestAction(handleNewTemplate);
        }}
        onLoadTemplate={() => {
          if (saveInFlightRef.current || testSendInFlightRef.current) {
            return;
          }

          setShowTemplatePicker(true);
        }}
        onToggleFullscreen={() => dispatch({ type: "toggle_fullscreen" })}
      />

      {saveNotices ? (
        <div className="shrink-0 border-b px-4 py-3">{saveNotices}</div>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        {isLegacyReadOnly ? (
          <Alert
            role="status"
            aria-live="polite"
            aria-label="Legacy template selected read-only"
            className="m-4 self-start"
          >
            <AlertTitle>Legacy template selected read-only</AlertTitle>
            <AlertDescription>
              Legacy templates cannot be edited in React Email. Preview remains
              available after closing the dialog.
            </AlertDescription>
          </Alert>
        ) : (
          <Editor
            key={metadata.id ?? "draft"}
            ref={editorRef}
            initialDesign={initialDesign}
            templateId={metadata.id}
            onReady={handleEditorReady}
            onDesignUpdate={() => {
              dispatch({ type: "set_unsaved_changes", unsaved: true });
              syncHistory();
            }}
          />
        )}
      </div>

      <Preview
        open={previewResult !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewResult(null);
          }
        }}
        html={previewResult?.html ?? ""}
        text={previewResult?.text ?? ""}
        subject={previewResult?.subject}
        preheader={previewResult?.preheader}
        initialDevice={ui.previewDevice}
      />

      <EmailStudioSaveDialog
        open={ui.showSaveDialog}
        onOpenChange={(open) => {
          if (!open && ui.isSaving) {
            return;
          }

          dispatch({ type: "set_show_save_dialog", open });
        }}
        metadata={metadata}
        isSaving={ui.isSaving}
        isSaveHeld={saveHeld}
        unconfirmed={saveNotices}
        saveAnother={Boolean(recovery?.templateId)}
        onConfirmSave={(next) => {
          runDetached(handleConfirmSave(next));
        }}
      />

      <EmailStudioExportDialog
        open={ui.showExportDialog}
        onOpenChange={(open) =>
          dispatch({ type: "set_show_export_dialog", open })
        }
        exportedHtml={ui.exportedHtml}
        copiedHtml={ui.copiedHtml}
        studioConfig={ui.studioConfig}
        onCopyHtml={() => {
          runDetached(handleCopyHtml());
        }}
        onDownloadHtml={handleDownloadHtml}
      />

      <EmailStudioTestSendDialog
        open={showTestSendDialog}
        error={testSendError ?? testSend.write?.message ?? null}
        outcomeUnknown={testSendHeld}
        onSendAnother={() => {
          testSend.releaseByChoice();
          setTestSendError(null);
        }}
        onOpenChange={(open) => {
          if (!open && isSendingTest) {
            return;
          }

          setShowTestSendDialog(open);
        }}
        toEmail={testToEmail}
        onToEmailChange={setTestToEmail}
        isSending={isSendingTest}
        onSend={() => {
          runDetached(handleConfirmTestSend());
        }}
      />

      <EmailStudioTemplatePickerDialog
        open={showTemplatePicker}
        onOpenChange={setShowTemplatePicker}
        templates={keptTemplates.data ?? []}
        isLoading={templatesQuery.isLoading}
        isError={Boolean(keptTemplates.loadError)}
        refreshFailed={Boolean(keptTemplates.refreshError)}
        onRetry={retryTemplates}
        onSelect={(template) => {
          if (saveInFlightRef.current || testSendInFlightRef.current) {
            return;
          }

          if (
            template.builder === "react_email" &&
            template.id === metadata.id
          ) {
            setShowTemplatePicker(false);

            return;
          }

          setShowTemplatePicker(false);
          requestTemplate(template.id);
        }}
      />
      <StudioDiscardDialog guard={discardGuard} />
    </div>
  );
}

export default function EmailStudio() {
  return (
    <EmailWorkspace
      Editor={EmailStudioEditor}
      Preview={EmailStudioPreviewDialog}
    />
  );
}
