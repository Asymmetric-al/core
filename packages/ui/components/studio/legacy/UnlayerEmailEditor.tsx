"use client";

import {
  getEmailStudioConfig,
  getUnlayerAccountConfig,
  DEFAULT_APPEARANCE,
  DEFAULT_MERGE_TAGS,
} from "@asym/config/email-studio";
import type { EmailStudioFullConfig } from "@asym/config/email-studio";
import {
  getPDFStudioConfig,
  DEFAULT_PDF_APPEARANCE,
  DEFAULT_PDF_MERGE_TAGS,
} from "@asym/config/pdf-studio";
import type { PDFStudioFullConfig } from "@asym/config/pdf-studio";
import { isRecord } from "@asym/email/email-builder-types";
import { Mail, FileText, Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import {
  useRef,
  useCallback,
  useEffect,
  useState,
  useImperativeHandle,
  useMemo,
  useId,
  useSyncExternalStore,
} from "react";
import type { Ref, RefAttributes } from "react";

import { Button } from "@asym/ui/components/shadcn/button";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { cn } from "@asym/ui/lib/utils";

import type {
  UnlayerDesignJSON,
  UnlayerExportHTML,
  UnlayerMergeTags,
  UnlayerAppearance,
} from "@asym/email/email-studio-types";
import type { EmailJsonObject } from "@asym/email/types";
import type { EditorRef, EmailEditorProps } from "react-email-editor";

type StudioConfig = EmailStudioFullConfig | PDFStudioFullConfig;

type UnlayerDisplayMode = "email" | "web" | "popup" | "document";

type UnlayerEmailEditorProps = EmailEditorProps<UnlayerDisplayMode>;

type UnlayerEditorInstance = Parameters<
  NonNullable<UnlayerEmailEditorProps["onReady"]>
>[0];

type UnlayerExportHtmlCallbackData = Parameters<
  Parameters<UnlayerEditorInstance["exportHtml"]>[0]
>[0];

type UnlayerTemplateJson = UnlayerExportHtmlCallbackData["design"];

type UnlayerEmbedOptions = NonNullable<UnlayerEmailEditorProps["options"]>;

type StockImageOptions = NonNullable<
  UnlayerEmbedOptions["features"]
>["stockImages"];

const EmailEditor = dynamic<
  UnlayerEmailEditorProps & RefAttributes<EditorRef<UnlayerDisplayMode>>
>(() => import("react-email-editor"), {
  ssr: false,
  loading: () => null,
});

type LegacyUnlayerDesign = Omit<UnlayerDesignJSON, "body"> & {
  body: Omit<UnlayerDesignJSON["body"], "values"> & {
    values?: EmailJsonObject;
  };
};

type LegacyHtmlExport = {
  design: LegacyUnlayerDesign;
  html: string;
  chunks?: Omit<NonNullable<UnlayerExportHTML["chunks"]>, "fonts"> & {
    fonts?: (string | EmailJsonObject)[];
  };
};

type UnlayerPdfCallbackData = Parameters<
  Parameters<UnlayerEditorInstance["exportPdf"]>[0]
>[0];

function toUnlayerDesignJson(
  template: UnlayerTemplateJson,
): LegacyUnlayerDesign {
  if (!isRecord(template.body) || !Array.isArray(template.body.rows)) {
    throw new Error("Invalid Unlayer design body");
  }

  const { values, ...body } = template.body;

  if (values === undefined) {
    return { ...template, body };
  }

  if (!isRecord(values)) {
    throw new Error("Invalid Unlayer design values");
  }

  return { ...template, body: { ...template.body, values } };
}

const EMBED_SCRIPT_URL = "https://editor.unlayer.com/embed.js?2";
const EDITOR_READY_TIMEOUT_MS = 15_000;

const DEFAULT_BLANK_DESIGN: UnlayerDesignJSON = {
  counters: { u_column: 1, u_row: 1, u_content_text: 1 },
  body: {
    id: "blank-template",
    rows: [],
    headers: [],
    footers: [],
    values: {
      _meta: {
        htmlID: "u_body",
        htmlClassNames: "u_body",
      },
      backgroundColor: "#ffffff",
      fontFamily: {
        label: "Arial",
        value: "arial,helvetica,sans-serif",
      },
      textColor: "#1f2937",
      linkStyle: {
        body: true,
        linkColor: "#2563eb",
        linkHoverColor: "#1d4ed8",
        linkUnderline: true,
        linkHoverUnderline: true,
      },
      contentWidth: "600px",
      contentAlign: "center",
      preheaderText: "",
      _previewText: "",
    },
  },
  schemaVersion: 16,
};

export interface UnlayerPdfExportResult {
  design: LegacyUnlayerDesign;
  url: string | null;
}

export interface PdfExportOptions {
  mergeTags?: Record<string, string>;
}

export interface LegacyUnlayerEditorHandle {
  exportHtml: (options?: ExportOptions) => Promise<LegacyHtmlExport>;
  exportPdf: (options?: PdfExportOptions) => Promise<UnlayerPdfExportResult>;
  exportDesign: () => Promise<LegacyUnlayerDesign>;
  loadDesign: (design: LegacyUnlayerDesign) => void;
  saveDesign: () => Promise<LegacyUnlayerDesign>;
  setMergeTags: (mergeTags: UnlayerMergeTags) => void;
  showPreview: (device: "desktop" | "mobile") => void;
  undo: () => void;
  redo: () => void;
  getConfig: () => StudioConfig;
}

interface ExportOptions {
  minify?: boolean;
  cleanup?: boolean;
  mergeTags?: Record<string, string>;
}

export interface LegacyUnlayerEmailEditorProps {
  mode?: "email" | "web" | "popup" | "document";
  initialDesign?: LegacyUnlayerDesign;
  projectId?: number;
  editorId?: string;
  onReady?: (config: StudioConfig) => void;
  onLoad?: () => void;
  onDesignUpdate?: (design: UnlayerDesignJSON) => void;
  onSave?: (data: { design: LegacyUnlayerDesign; html: string }) => void;
  onExport?: (data: LegacyHtmlExport) => void;
  className?: string;
  minHeight?: string;
  appearance?: Partial<UnlayerAppearance>;
  mergeTags?: UnlayerMergeTags;
  user?: {
    id?: string;
    email?: string;
    name?: string;
  };
  locale?: string;
  customCSS?: string[];
  customJS?: string[];
  ref?: Ref<LegacyUnlayerEditorHandle>;
}

const emptySubscribe = () => () => undefined;
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function useLegacyUnlayerController({
  editorId,
  mode,
  projectIdProp,
  appearance,
  mergeTags,
  onExport,
  onSave,
  ref,
}: {
  editorId: string | undefined;
  mode: "email" | "web" | "popup" | "document";
  projectIdProp: number | undefined;
  appearance: Partial<UnlayerAppearance> | undefined;
  mergeTags: UnlayerMergeTags | undefined;
  onExport: ((data: LegacyHtmlExport) => void) | undefined;
  onSave:
    | ((data: { design: LegacyUnlayerDesign; html: string }) => void)
    | undefined;
  ref: Ref<LegacyUnlayerEditorHandle> | undefined;
}) {
  const emailEditorRef = useRef<EditorRef<UnlayerDisplayMode>>(null);

  const [loadingState, setLoadingState] = useState<
    "mounting" | "loading" | "ready" | "unavailable"
  >("mounting");

  const designLoadedRef = useRef(false);
  const pendingDesignRef = useRef<LegacyUnlayerDesign | null>(null);

  const [readyEditor, setReadyEditor] = useState<UnlayerEditorInstance | null>(
    null,
  );

  const isMounted = useSyncExternalStore(
    emptySubscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  const reactId = useId();

  const stableEditorId =
    editorId || `unlayer-editor-${mode}-${reactId.replaceAll(":", "")}`;

  const isDocumentMode = mode === "document";

  const studioConfig = useMemo(
    () => (isDocumentMode ? getPDFStudioConfig() : getEmailStudioConfig()),
    [isDocumentMode],
  );

  const accountConfig = useMemo(() => getUnlayerAccountConfig(), []);

  const defaultAppearance = isDocumentMode
    ? DEFAULT_PDF_APPEARANCE
    : DEFAULT_APPEARANCE;

  const defaultMergeTags = isDocumentMode
    ? DEFAULT_PDF_MERGE_TAGS
    : DEFAULT_MERGE_TAGS;

  const resolvedProjectId = useMemo(() => {
    if (projectIdProp !== undefined && projectIdProp > 0) {
      return projectIdProp;
    }

    const configuredProjectId = accountConfig.projectId;

    return configuredProjectId !== null && configuredProjectId > 0
      ? configuredProjectId
      : undefined;
  }, [projectIdProp, accountConfig.projectId]);

  const mergedAppearance: UnlayerAppearance = useMemo(
    () => ({
      ...defaultAppearance,
      ...studioConfig.appearance,
      ...appearance,
      panels: {
        ...defaultAppearance.panels,
        ...studioConfig.appearance?.panels,
        ...appearance?.panels,
        tools: {
          ...defaultAppearance.panels?.tools,
          ...studioConfig.appearance?.panels?.tools,
          ...appearance?.panels?.tools,
        },
      },
      features: {
        ...defaultAppearance.features,
        ...studioConfig.appearance?.features,
        ...appearance?.features,
      },
    }),
    [defaultAppearance, studioConfig.appearance, appearance],
  );

  const mergedMergeTags = useMemo(
    () => mergeTags ?? studioConfig.mergeTags ?? defaultMergeTags,
    [mergeTags, studioConfig.mergeTags, defaultMergeTags],
  );

  const LoadingIcon = isDocumentMode ? FileText : Mail;
  const loadingLabel = isDocumentMode ? "document" : "email";

  const exportHtml = useCallback(
    async (options?: ExportOptions): Promise<LegacyHtmlExport> => {
      const unlayer = emailEditorRef.current?.editor;

      if (!unlayer) {
        throw new Error("Editor not ready");
      }

      const data = await new Promise<UnlayerExportHtmlCallbackData>(
        (resolve) => {
          unlayer.exportHtml(resolve, {
            minify: options?.minify ?? studioConfig.export.minifyHtml,
            cleanup: options?.cleanup ?? studioConfig.export.cleanupCss,
            mergeTags: options?.mergeTags,
          });
        },
      );

      const payload = { ...data, design: toUnlayerDesignJson(data.design) };
      onExport?.(payload);

      return payload;
    },
    [onExport, studioConfig.export],
  );

  const exportPdf = useCallback(
    async (options?: PdfExportOptions): Promise<UnlayerPdfExportResult> => {
      const unlayer = emailEditorRef.current?.editor;

      if (!unlayer) {
        throw new Error("Editor not ready");
      }

      const data = await new Promise<UnlayerPdfCallbackData>((resolve) => {
        unlayer.exportPdf(
          resolve,
          options?.mergeTags ? { mergeTags: options.mergeTags } : undefined,
        );
      });

      return { ...data, design: toUnlayerDesignJson(data.design) };
    },
    [],
  );

  const exportDesign = useCallback(async (): Promise<LegacyUnlayerDesign> => {
    const unlayer = emailEditorRef.current?.editor;

    if (!unlayer) {
      throw new Error("Editor not ready");
    }

    const design = await new Promise<UnlayerTemplateJson>((resolve) => {
      unlayer.saveDesign(resolve);
    });

    return toUnlayerDesignJson(design);
  }, []);

  const loadDesign = useCallback((design: LegacyUnlayerDesign) => {
    const unlayer = emailEditorRef.current?.editor;

    if (unlayer && designLoadedRef.current) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- AL-2728: pass legacy rows intact, including designs that omit counters and body.values.
      unlayer.loadDesign(design as UnlayerTemplateJson);
    } else {
      pendingDesignRef.current = design;
    }
  }, []);

  const saveDesign = useCallback(async (): Promise<LegacyUnlayerDesign> => {
    const unlayer = emailEditorRef.current?.editor;

    if (!unlayer) {
      throw new Error("Editor not ready");
    }

    const data = await new Promise<UnlayerExportHtmlCallbackData>((resolve) => {
      unlayer.exportHtml(resolve, {
        minify: studioConfig.export.minifyHtml,
        cleanup: studioConfig.export.cleanupCss,
      });
    });

    const design = toUnlayerDesignJson(data.design);
    onSave?.({ design, html: data.html });

    return design;
  }, [onSave, studioConfig.export]);

  const setMergeTags = useCallback((tags: UnlayerMergeTags) => {
    const unlayer = emailEditorRef.current?.editor;

    if (unlayer) {
      unlayer.setMergeTags(tags);
    }
  }, []);

  const showPreview = useCallback((device: "desktop" | "mobile") => {
    const unlayer = emailEditorRef.current?.editor;

    if (unlayer) {
      unlayer.showPreview({ device });
    }
  }, []);

  const undo = useCallback(() => {
    const unlayer = emailEditorRef.current?.editor;

    if (unlayer) {
      unlayer.undo();
    }
  }, []);

  const redo = useCallback(() => {
    const unlayer = emailEditorRef.current?.editor;

    if (unlayer) {
      unlayer.redo();
    }
  }, []);

  const getConfig = useCallback(() => studioConfig, [studioConfig]);

  useImperativeHandle(
    ref,
    () => ({
      exportHtml,
      exportPdf,
      exportDesign,
      loadDesign,
      saveDesign,
      setMergeTags,
      showPreview,
      undo,
      redo,
      getConfig,
    }),
    [
      exportHtml,
      exportPdf,
      exportDesign,
      loadDesign,
      saveDesign,
      setMergeTags,
      showPreview,
      undo,
      redo,
      getConfig,
    ],
  );

  return {
    emailEditorRef,
    setLoadingState,
    designLoadedRef,
    pendingDesignRef,
    setReadyEditor,
    readyEditor,
    isMounted,
    stableEditorId,
    studioConfig,
    accountConfig,
    mergedAppearance,
    mergedMergeTags,
    loadingLabel,
    LoadingIcon,
    resolvedProjectId,
    loadingState,
  };
}

export function LegacyUnlayerEmailEditor({
  mode = "email",
  initialDesign,
  projectId: projectIdProp,
  editorId,
  onReady,
  onLoad,
  onDesignUpdate,
  onSave,
  onExport,
  className,
  appearance,
  mergeTags,
  user,
  locale = "en-US",
  customCSS,
  customJS,
  ref,
}: LegacyUnlayerEmailEditorProps) {
  const {
    emailEditorRef,
    setLoadingState,
    designLoadedRef,
    pendingDesignRef,
    setReadyEditor,
    readyEditor,
    isMounted,
    stableEditorId,
    studioConfig,
    accountConfig,
    mergedAppearance,
    mergedMergeTags,
    loadingLabel,
    LoadingIcon,
    resolvedProjectId,
    loadingState,
  } = useLegacyUnlayerController({
    editorId,
    mode,
    projectIdProp,
    appearance,
    mergeTags,
    onExport,
    onSave,
    ref,
  });

  const [attempt, setAttempt] = useState(0);
  const editorRegionRef = useRef<HTMLDivElement>(null);
  useEffect((): (() => void) | undefined => {
    if (
      !isMounted ||
      loadingState === "ready" ||
      loadingState === "unavailable"
    ) {
      return undefined;
    }

    const unavailable = () =>
      setLoadingState((current) =>
        current === "ready" ? current : "unavailable",
      );

    const onResourceError = (event: Event) => {
      const target = event.target;

      if (
        target instanceof HTMLScriptElement &&
        target.src === EMBED_SCRIPT_URL
      ) {
        unavailable();
      }
    };

    const timer = window.setTimeout(unavailable, EDITOR_READY_TIMEOUT_MS);
    window.addEventListener("error", onResourceError, true);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("error", onResourceError, true);
    };
  }, [isMounted, loadingState, setLoadingState]);

  function retryEditor() {
    if (typeof unlayer === "undefined") {
      document
        .querySelector<HTMLScriptElement>(`script[src="${EMBED_SCRIPT_URL}"]`)
        ?.remove();
    }

    editorRegionRef.current?.focus();
    setLoadingState("mounting");
    setAttempt((current) => current + 1);
  }

  const handleEditorLoad: UnlayerEmailEditorProps["onLoad"] =
    useCallback(() => {
      setLoadingState("loading");
      onLoad?.();
    }, [onLoad, setLoadingState]);

  const handleEditorReady: UnlayerEmailEditorProps["onReady"] = useCallback(
    (unlayer: UnlayerEditorInstance) => {
      if (emailEditorRef.current?.editor !== unlayer) {
        return;
      }

      if (!designLoadedRef.current) {
        const designToLoad =
          pendingDesignRef.current ?? initialDesign ?? DEFAULT_BLANK_DESIGN;

        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- AL-2728: queued and initial designs keep their original Unlayer schema, including absent counters and body.values.
        unlayer.loadDesign(designToLoad as UnlayerTemplateJson);
        designLoadedRef.current = true;
        pendingDesignRef.current = null;
      }

      setReadyEditor(unlayer);
      setLoadingState("ready");
      onReady?.(studioConfig);
    },
    [
      designLoadedRef,
      emailEditorRef,
      initialDesign,
      pendingDesignRef,
      onReady,
      setLoadingState,
      setReadyEditor,
      studioConfig,
    ],
  );

  // Subscribe to design changes as an effect so the listener is detached on
  // unmount and re-bound when the callback prop changes (the previous
  // onReady-time listener kept the first `onDesignUpdate` forever). Unlayer
  // detaches listeners by type only, so the cleanup is complete even though
  // the linter looks for a handler-based removeEventListener pair.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect((): (() => void) | undefined => {
    if (!readyEditor) {
      return undefined;
    }

    readyEditor.addEventListener(
      "design:updated",
      (data: { design: UnlayerDesignJSON }) => {
        onDesignUpdate?.(data.design);
      },
    );

    return () => {
      readyEditor.removeEventListener("design:updated");
    };
  }, [readyEditor, onDesignUpdate]);

  const editorOptions: UnlayerEmbedOptions = useMemo(
    () => ({
      projectId: resolvedProjectId,
      displayMode: mode,
      locale,
      appearance: mergedAppearance,
      mergeTags: mergedMergeTags,
      version: "latest",
      user: user
        ? {
            id: user.id,
            email: user.email,
            name: user.name,
          }
        : undefined,
      features: {
        audit: studioConfig.features.audit,
        preview: studioConfig.features.preview,
        imageEditor: studioConfig.features.imageEditor,
        undoRedo: studioConfig.features.undoRedo,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- AL-2728: preserve both enabled states and safe search. The SDK type requires enabled: true and a search term the embed does not receive.
        stockImages: {
          enabled: studioConfig.features.stockImages,
          safeSearch: true,
        } as StockImageOptions,
        userUploads: studioConfig.features.userUploads,
      },
      tools: {
        button: {
          enabled: true,
          properties: {
            borderRadius: { value: "6px" },
            buttonColors: {
              editor: {
                data: {
                  colors: [
                    studioConfig.brand.accentColor,
                    "#16a34a",
                    "#dc2626",
                    "#7c3aed",
                    "#0d9488",
                    "#ea580c",
                    studioConfig.brand.primaryColor,
                  ],
                },
              },
            },
          },
        },
        text: { enabled: true },
        image: { enabled: true },
        divider: { enabled: true },
        social: { enabled: true },
        video: { enabled: true },
        menu: { enabled: true },
        html: { enabled: true },
        heading: { enabled: true },
        timer: { enabled: true },
      },
      editor: {
        minRows: 1,
        maxRows: 500,
        confirmOnDelete: true,
      },
      customCSS: customCSS ?? [],
      customJS: customJS ?? [],
    }),
    [
      resolvedProjectId,
      mode,
      locale,
      mergedAppearance,
      mergedMergeTags,
      user,
      studioConfig,
      customCSS,
      customJS,
    ],
  );

  if (!isMounted) {
    return (
      <div
        className={cn(
          "unlayer-editor-wrapper flex flex-col items-center justify-center",
          className,
        )}
      >
        <div className="flex flex-col items-center gap-6 max-w-xs text-center">
          <div className="relative">
            <div className="absolute inset-0 rounded-2xl bg-primary/20 blur-xl animate-pulse" />
            <div className="relative p-4 rounded-2xl bg-primary/10 border border-primary/20">
              <LoadingIcon className="size-8 text-primary" />
            </div>
          </div>
          <div className="space-y-2 w-full">
            <div className="flex items-center justify-center gap-2">
              <Loader2 className="size-4 animate-spin text-primary" />
              <span className="text-sm font-medium text-foreground">
                Initializing {loadingLabel} editor…
              </span>
            </div>
            <Progress
              aria-label={`Loading ${loadingLabel} editor`}
              value={null}
              className="h-1.5 w-48"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={editorRegionRef}
      role="group"
      aria-label={`${loadingLabel} editor`}
      tabIndex={-1}
      className={cn("unlayer-editor-wrapper", className)}
    >
      {loadingState === "unavailable" ? (
        <section className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-background p-6 text-center">
          <p role="alert">The {loadingLabel} editor hasn’t finished loading.</p>
          <Button type="button" variant="outline" onClick={retryEditor}>
            Retry editor
          </Button>
        </section>
      ) : (
        loadingState !== "ready" && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-background/95 backdrop-blur-sm transition-opacity duration-300">
            <div className="flex flex-col items-center gap-6 max-w-xs text-center">
              <div className="relative">
                <div className="absolute inset-0 rounded-2xl bg-primary/20 blur-xl animate-pulse" />
                <div className="relative p-4 rounded-2xl bg-primary/10 border border-primary/20">
                  <LoadingIcon className="size-8 text-primary" />
                </div>
              </div>

              <div className="space-y-2 w-full">
                <div className="flex items-center justify-center gap-2">
                  <Loader2 className="size-4 animate-spin text-primary" />
                  <span className="text-sm font-medium text-foreground">
                    {loadingState === "mounting"
                      ? `Preparing ${loadingLabel} editor…`
                      : "Loading components…"}
                  </span>
                </div>
                <Progress
                  aria-label={`Loading ${loadingLabel} editor`}
                  value={null}
                  className="h-1.5 w-48"
                />
              </div>

              {!accountConfig.isConfigured && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/50 px-3 py-2 rounded-full">
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  Free mode - Limited features
                </div>
              )}
            </div>
          </div>
        )
      )}

      <div inert={loadingState !== "ready"}>
        <EmailEditor
          key={attempt}
          scriptUrl={EMBED_SCRIPT_URL}
          ref={emailEditorRef}
          editorId={stableEditorId}
          onLoad={handleEditorLoad}
          onReady={handleEditorReady}
          options={editorOptions}
          style={{
            width: "100%",
            opacity: loadingState === "ready" ? 1 : 0,
            transition: "opacity 0.3s ease-in-out",
          }}
        />
      </div>
    </div>
  );
}

export default LegacyUnlayerEmailEditor;
