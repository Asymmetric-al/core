"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { cn } from "@asym/ui/lib/utils";
import {
  DefaultEditView,
  useAuth,
  useDocumentInfo,
  useDocumentTitle,
  useForm,
  useFormBackgroundProcessing,
  useFormFields,
  useFormInitializing,
  useFormModified,
  useFormProcessing,
  useFormSubmitted,
  useLivePreviewContext,
  usePreferences,
} from "@payloadcms/ui";
import { getDataFromFormState } from "payload/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, ExternalLink, Settings2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isNonZeroNumber,
  isNumber,
  isString,
} from "../../../../../../lib/value-guards";

import { canPublishDocument } from "./document-access";
import { DocumentLeaveGuard } from "./document-leave-guard";
import { SavedDraftLink, useFirstSave } from "./document-first-save";
import { DocumentOpenOnce } from "./document-open-once";
import { MenuHistory } from "../../../pages/document/PageHistory";
import { LockedDocumentFields } from "./locked-document-fields";
import { OtherEditingTab, useDocumentTakeover } from "./other-editing-tab";
import { OldAddresses } from "./old-addresses";
import {
  DocumentPageData,
  DocumentTextRecord,
  NO_DOCUMENT_TEXT,
} from "./document-page-data";
import { DocumentPinToggle } from "./document-pin-toggle";
import {
  DocumentPreviewLinks,
  DocumentPreviewMenu,
} from "./document-preview-links";
import { DocumentSaveButton } from "./document-save-button";
import { DocumentSaveAnnouncer } from "./document-save-announcer";
import { NativeDocumentSubtitle } from "./document-subtitle";
import { DocumentTypedText, useDocumentFields } from "./document-typed-text";
import { DocumentUndoneText } from "./document-undone-text";
import {
  buildNativeDocumentStateItems,
  documentIdFromData,
  isLockedByAnotherEditor,
  documentHeading,
  glanceNativeDocumentStateItems,
  needsFixes,
} from "./editor-state";
import { NativeRevertToPublished } from "./native-revert-status";
import { NativeDocumentWorkspaceSettingsDialog } from "./NativeDocumentWorkspaceSettingsDialog";
import { usePopupTriggerRoles } from "./popup-trigger-roles";
import {
  DocumentPublishControls,
  EMPTY_GIVING_LIST_MESSAGE,
} from "./publish-controls";
import { AutosaveRetry, hasInvalidField } from "./use-autosave-retry";
import { useDocumentLockRelease } from "./use-document-lock-release";
import {
  useDocumentReleaseHead,
  useOpenVersionId,
} from "./use-document-release-head";
import { usePublishedPageURL } from "./use-published-page-url";
import { isSaveCheckedCollection } from "../../../../../cms/stale-document";
import { buildWebStudioAuthenticatedPreviewPath } from "../../../adapters/preview-url";
import { mediaAddress } from "../../../media/media-upload";
import { MENU_PLACEMENTS_QUERY_KEY } from "../../../navigation/document/menu-placements";
import { Link } from "../../../routing";
import { StudioLayout } from "../../../shell/studio-layout";
import {
  isCreateForm,
  useOpenCreate,
  useCreateProblem,
} from "../../../shell/web-studio-document-create";
import {
  holdLockedDraft,
  loadedSaveKey,
  useLoadedSave,
  useStaleDocument,
} from "../../../shell/web-studio-loaded-save";
import {
  askForRetry,
  useOpenSaveStatus,
} from "../../../shell/web-studio-save-status";
import { getWebStudioCollectionConfig } from "../../config";
import { CollectionImage } from "../collection-image";
import { DocumentReference } from "../list-workspace/document-reference";
import { PAGE_PUBLICATION_QUERY_KEY } from "../list-workspace/page-publication";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../../../../lib/value-guards";
import type { DocumentText } from "./document-page-data";
import type { NativeDocumentStateTone } from "./editor-state";
import type {
  WebStudioCollectionConfig,
  WebStudioCollectionSlug,
} from "../../config";
import type { DocumentViewClientProps } from "payload";
import type { ReactNode, RefObject } from "react";

const workspacePreferenceSchema = z.object({
  inspectorOpen: z.boolean().catch(true),
  showSlugChip: z.boolean().catch(true),
});

function warnPreferenceDev(context: string, cause: unknown) {
  if (process.env.NODE_ENV === "development") {
    console.warn(`[Web Studio] ${context}`, cause);
  }
}

export type NativeCollectionEditViewProps = DocumentViewClientProps & {
  documentPanel?: ReactNode;
  documentActions?: ReactNode;
  documentSummary?: ReactNode;
  hideMediaPreview?: boolean;
  inspectorPanel?: ReactNode;
  studioCollection: WebStudioCollectionSlug;
};

type InspectorItem = { label: string; value: string };

/** The tenant's name when the document carries it, else its ID. */
function tenantItem(tenant: JsonBodyValue): InspectorItem | null {
  if (isString(tenant) || isNumber(tenant)) {
    return { label: "Organization ID", value: String(tenant) };
  }

  if (isJsonBodyRecord(tenant)) {
    if (isString(tenant.name) && tenant.name) {
      return { label: "Organization", value: tenant.name };
    }

    if (isString(tenant.id) || isNumber(tenant.id)) {
      return { label: "Organization ID", value: String(tenant.id) };
    }
  }

  return null;
}

function buildNativeInspectorItems({
  data,
  studioCollection,
  studioConfig,
  versionCount,
}: {
  data: JsonBodyObject | null | undefined;
  studioCollection: WebStudioCollectionSlug;
  studioConfig: WebStudioCollectionConfig;
  versionCount: number | undefined;
}): InspectorItem[] {
  const inspectorItems: InspectorItem[] = [
    {
      label: "Document ID",
      value: documentIdFromData(data) ?? "Unsaved",
    },
  ];

  const tenant = tenantItem(data?.tenant);

  if (tenant) {
    inspectorItems.push(tenant);
  }

  if (studioCollection === "navigation" && isJsonBodyArray(data?.items)) {
    inspectorItems.push({
      label: "Nav items",
      value: String(data.items.length),
    });
  }

  if (studioCollection === "media") {
    inspectorItems.push({
      label: "Image",
      value: "Added through Core",
    });
  }

  if (studioConfig.hasVersions) {
    inspectorItems.push({
      label: "Versions including autosaves",
      value: String(versionCount ?? 0),
    });
  }

  return inspectorItems;
}

function resolveNativeCollectionEditModel({
  collectionSlug,
  data,
  documentId,
  hasSavePermission,
  previewSupported,
  publicPreviewURL,
  studioCollection,
  studioConfig,
  title,
  versionCount,
}: {
  collectionSlug: string | undefined;
  data: JsonBodyObject | null | undefined;
  documentId: string | null;
  hasSavePermission: boolean | undefined;
  previewSupported: boolean;
  publicPreviewURL: string | null;
  studioCollection: WebStudioCollectionSlug;
  studioConfig: WebStudioCollectionConfig;
  title: string | undefined;
  versionCount: number | undefined;
}) {
  const authenticatedPreviewURL =
    previewSupported &&
    documentId &&
    (studioCollection === "navigation" || studioCollection === "pages")
      ? buildWebStudioAuthenticatedPreviewPath({
          collectionSlug: studioCollection,
          id: documentId,
        })
      : null;

  // The page address under the title; documents without one show none (the
  // Document state card lists the ID).
  let slugOrIdentifier: string | null = null;

  if (isString(data?.slug) && data.slug.length > 0) {
    slugOrIdentifier = data.slug === "home" ? "/" : `/${data.slug}`;
  }

  const readOnly = !hasSavePermission;

  const heading = documentHeading({
    title,
    documentId,
    singular: studioConfig.titleSingular,
  });

  const documentPath =
    collectionSlug && documentId
      ? `${studioConfig.listPath}/${encodeURIComponent(documentId)}`
      : null;

  const versionsHref =
    studioConfig.hasVersions && documentPath
      ? `${documentPath}/versions`
      : null;

  const inspectorItems = buildNativeInspectorItems({
    data,
    studioCollection,
    studioConfig,
    versionCount,
  });

  const mediaPreviewUrl =
    studioCollection === "media" && isString(data?.id)
      ? mediaAddress(data.id)
      : null;

  return {
    authenticatedPreviewURL,
    documentPath,
    heading,
    inspectorItems,
    mediaPreviewUrl,
    publicPreviewURL,
    readOnly,
    slugOrIdentifier,
    versionsHref,
  };
}

type NativeCollectionEditModel = ReturnType<
  typeof resolveNativeCollectionEditModel
>;

function useNativeCollectionWorkspace({
  getPreference,
  studioCollection,
  studioConfig,
}: {
  getPreference: ReturnType<typeof usePreferences>["getPreference"];
  studioCollection: WebStudioCollectionSlug;
  studioConfig: WebStudioCollectionConfig;
}) {
  const [workspace, setWorkspace] = useState({
    inspectorOpen: true,
    showSlugChip: true,
  });

  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleSettingsOpenChange = useCallback(
    (open: boolean) => {
      setSettingsOpen(open);

      if (!open) {
        runDetached(
          (async () => {
            try {
              const pref = await getPreference(
                studioConfig.preferences.workspace,
              );

              const parsed = workspacePreferenceSchema.safeParse(pref);

              if (!parsed.success) {
                return;
              }

              setWorkspace(parsed.data);
            } catch {
              /* ignore */
            }
          })(),
        );
      }
    },
    [getPreference, studioConfig.preferences.workspace],
  );

  useEffect(() => {
    let cancelled = false;

    const preferenceKey =
      getWebStudioCollectionConfig(studioCollection).preferences.workspace;

    runDetached(
      (async () => {
        try {
          const pref = await getPreference(preferenceKey);
          const parsed = workspacePreferenceSchema.safeParse(pref);

          if (cancelled || !parsed.success) {
            return;
          }

          setWorkspace(parsed.data);
        } catch (error) {
          warnPreferenceDev("workspace preference read failed", error);
        }
      })(),
    );

    return () => {
      cancelled = true;
    };
    // `studioCollection`: re-hydrate when navigating between native collections even if the
    // workspace preference key string were unchanged (defensive); ESLint allows this here.
  }, [getPreference, studioCollection]);

  return {
    handleSettingsOpenChange,
    setSettingsOpen,
    settingsOpen,
    workspace,
  };
}

const STATE_BADGE_VARIANT: Record<
  NativeDocumentStateTone,
  "destructive-subtle" | "info" | "outline" | "success" | "warning"
> = {
  danger: "destructive-subtle",
  info: "info",
  muted: "outline",
  success: "success",
  warning: "warning",
};

const STATE_DOT_CLASS: Record<NativeDocumentStateTone, string> = {
  danger: "bg-destructive",
  info: "bg-info",
  muted: "bg-muted-foreground",
  success: "bg-success",
  warning: "bg-warning",
};

const STATE_LABELS = {
  autosave: "Autosave",
  editing: "Status",
  preview: "Preview",
  publication: "Visibility",
} as const;

function NativeCollectionEditHeader({
  actions,
  heading,
  pageLocale,
  readOnly,
  reference,
  setStatusTarget,
  showSlugChip,
  slugOrIdentifier,
  studioConfig,
}: {
  actions: ReactNode;
  heading: string;
  pageLocale: string | null;
  readOnly: boolean;
  /** The record the document is for ("for Grace Okafor"), if any. */
  reference: ReactNode;
  setStatusTarget: (node: HTMLSpanElement | null) => void;
  showSlugChip: boolean;
  slugOrIdentifier: string | null;
  studioConfig: WebStudioCollectionConfig;
}) {
  return (
    <header className="flex flex-col gap-3 md:gap-4 xl:flex-row xl:items-end xl:justify-between">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <h1
            tabIndex={-1}
            className="min-w-0 text-2xl font-semibold tracking-tight text-balance wrap-break-word"
          >
            {heading}
          </h1>
          <span ref={setStatusTarget} className="flex items-center" />
          {readOnly ? <Badge variant="outline">View only</Badge> : null}
        </div>
        <NativeDocumentSubtitle
          pageLocale={pageLocale}
          readOnly={readOnly}
          reference={reference}
          slug={showSlugChip ? slugOrIdentifier : null}
          titleSingular={studioConfig.titleSingular}
        />
      </div>
      {actions}
    </header>
  );
}

function NativeCollectionEditActions({
  documentPath,
  onOpenSettings,
  pinToggle,
  previewLinks,
  previewMenu,
  versionCount,
  versionsHref,
}: {
  documentPath: string | null;
  onOpenSettings: () => void;
  pinToggle?: ReactNode;
  previewLinks?: ReactNode;
  /** Phones: the preview links as one menu, after the views. */
  previewMenu?: ReactNode;
  versionCount: number | undefined;
  versionsHref: string | null;
}) {
  const views = [
    documentPath ? { href: documentPath, label: "Edit", current: true } : null,
    versionsHref
      ? {
          href: versionsHref,
          label: "Versions",
          count: versionCount,
          current: false,
        }
      : null,
  ].filter((view) => view !== null);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {previewLinks}
      {views.length > 1 ? (
        <nav aria-label="Document views">
          <ul className="flex flex-wrap items-center gap-1 rounded-lg bg-muted p-1">
            {views.map((view) => (
              <li key={view.href}>
                <Link
                  href={view.href}
                  aria-current={view.current ? "page" : undefined}
                  className={cn(
                    buttonVariants({ variant: "ghost", size: "sm" }),
                    view.current
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground",
                  )}
                >
                  {view.label}
                  {"count" in view && isNonZeroNumber(view.count) ? (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {view.count}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {previewMenu}
        {pinToggle}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Workspace settings"
                onClick={onOpenSettings}
              >
                <Settings2 aria-hidden="true" />
              </Button>
            }
          />
          <TooltipContent>Workspace settings</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

/** Where "Open preview" and "Open published page" point, when they apply. */
function resolvePreviewLinks({
  previewSupported,
  previewURL,
  publicPreviewURL,
}: {
  previewSupported: boolean;
  previewURL: string | undefined;
  publicPreviewURL: string | null;
}) {
  return {
    previewHref: previewSupported && previewURL ? previewURL : null,
    publishedHref: publicPreviewURL,
  };
}

/** The document facts list: ids, counts and the viewer's access. */
function NativeCollectionDetailsList({
  canPublish,
  docPermissions,
  inspectorItems,
}: {
  canPublish: boolean;
  docPermissions: { read?: boolean; update?: boolean } | null | undefined;
  inspectorItems: InspectorItem[];
}) {
  const access = docPermissions
    ? [
        docPermissions.read ? "read" : null,
        docPermissions.update ? "edit" : null,
        canPublish ? "publish" : null,
      ].filter(Boolean)
    : [];

  return (
    <dl className="flex flex-col gap-2 text-sm">
      {inspectorItems.map((item) => (
        <div
          key={`${item.label}-${item.value}`}
          className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
        >
          <dt className="text-muted-foreground">{item.label}</dt>
          <dd className="min-w-0 font-medium wrap-anywhere tabular-nums">
            {item.value}
          </dd>
        </div>
      ))}
      {docPermissions ? (
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">Your access</dt>
          <dd className="text-right font-medium capitalize">
            {access.length > 0 ? access.join(", ") : "None"}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

function NativeCollectionStateStrip({
  details,
  setCompactTarget,
  setStateTarget,
}: {
  details: ReactNode;
  setCompactTarget: (node: HTMLDivElement | null) => void;
  setStateTarget: (node: HTMLDivElement | null) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div
      data-web-studio-state-strip=""
      className="rounded-xl border bg-card px-4 py-3 shadow-sm md:p-4 xl:hidden"
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center justify-between gap-3">
          <div
            ref={setCompactTarget}
            className={cn("min-w-0 flex-1", open && "hidden")}
          />
          {open ? (
            <p className="min-w-0 flex-1 text-sm font-medium">Document state</p>
          ) : null}
          <CollapsibleTrigger
            render={
              <Button type="button" variant="outline" size="sm">
                Details
                {open ? (
                  <ChevronUp aria-hidden="true" />
                ) : (
                  <ChevronDown aria-hidden="true" />
                )}
              </Button>
            }
          />
        </div>
        <CollapsibleContent>
          <div className="mt-4 flex flex-col gap-6 border-t pt-4 md:flex-row">
            <div ref={setStateTarget} className="min-w-0 flex-1" />
            <div className="md:w-64 md:shrink-0">{details}</div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function NativeCollectionInspector({
  canPublish,
  data,
  docPermissions,
  heading,
  inspectorItems,
  inspectorPanel,
  mediaPreviewUrl,
  previewSupported,
  previewURL,
  publicPreviewURL,
  setStateTarget,
}: {
  canPublish: boolean;
  data: JsonBodyObject | null | undefined;
  docPermissions: { read?: boolean; update?: boolean } | null | undefined;
  heading: string;
  inspectorItems: InspectorItem[];
  inspectorPanel?: ReactNode;
  mediaPreviewUrl: string | null;
  previewSupported: boolean;
  previewURL: string | undefined;
  publicPreviewURL: string | null;
  setStateTarget: (node: HTMLDivElement | null) => void;
}) {
  const detailsHeadingId = useId();

  const { previewHref, publishedHref } = resolvePreviewLinks({
    previewSupported,
    previewURL,
    publicPreviewURL,
  });

  const showPreview = Boolean(previewHref);
  const showPublished = Boolean(publishedHref);

  return (
    <aside
      aria-label="Inspector"
      className="hidden w-80 shrink-0 flex-col gap-6 xl:sticky xl:top-20 xl:flex"
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Document state</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div ref={setStateTarget} />
        </CardContent>
      </Card>
      {inspectorPanel}
      <section aria-labelledby={detailsHeadingId}>
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 id={detailsHeadingId}>Details</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {mediaPreviewUrl ? (
              <div className="overflow-hidden rounded-lg border bg-muted">
                <CollectionImage
                  key={mediaPreviewUrl}
                  alt={isString(data?.alt) ? data.alt : heading}
                  size="preview"
                  src={mediaPreviewUrl}
                />
              </div>
            ) : null}
            <NativeCollectionDetailsList
              canPublish={canPublish}
              docPermissions={docPermissions}
              inspectorItems={inspectorItems}
            />
          </CardContent>
          {showPreview || showPublished ? (
            <CardFooter className="flex-col gap-2">
              {showPreview && previewHref ? (
                <a
                  href={previewHref}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    "w-full",
                  )}
                >
                  <ExternalLink aria-hidden="true" />
                  Open preview
                </a>
              ) : null}
              {showPublished && publishedHref ? (
                <a
                  href={publishedHref}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(
                    buttonVariants({ variant: "ghost", size: "sm" }),
                    "w-full",
                  )}
                >
                  <ExternalLink aria-hidden="true" />
                  View live page
                </a>
              ) : null}
            </CardFooter>
          ) : null}
        </Card>
      </section>
    </aside>
  );
}

function NativeDocumentStateGrid({
  items,
}: {
  items: ReturnType<typeof buildNativeDocumentStateItems>;
}) {
  return (
    <dl className="hidden grid-cols-4 gap-x-4 gap-y-3 lg:grid">
      {items.map((item) => (
        <div key={item.id} className="flex min-w-0 flex-col gap-1">
          <dt className="text-xs text-muted-foreground">
            {STATE_LABELS[item.id]}
          </dt>
          <dd className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                STATE_DOT_CLASS[item.tone],
              )}
            />
            <span className="wrap-anywhere">{item.label}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function NativeDocumentStateCompact({
  items,
}: {
  items: ReturnType<typeof buildNativeDocumentStateItems>;
}) {
  const glance = glanceNativeDocumentStateItems(items);

  return (
    <>
      {glance.length > 0 ? (
        <dl className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 lg:hidden">
          {glance.map((item) => (
            <div key={item.id} className="flex min-w-0 items-center">
              <dt className="sr-only">{STATE_LABELS[item.id]}</dt>
              <dd className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    STATE_DOT_CLASS[item.tone],
                  )}
                />
                <span className="wrap-anywhere">{item.label}</span>
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm font-medium lg:hidden">Document state</p>
      )}
      <NativeDocumentStateGrid items={items} />
    </>
  );
}

function NativeDocumentStateSummary({
  items,
  onRetryPublicationState,
  onRetrySave,
}: {
  items: ReturnType<typeof buildNativeDocumentStateItems>;
  onRetryPublicationState?: () => void;
  onRetrySave?: () => void;
}) {
  return (
    <section aria-label="Document state">
      <dl className="flex flex-col gap-4">
        {items.map((item) => (
          <div key={item.id} className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">
              {STATE_LABELS[item.id]}
            </dt>
            <dd className="flex items-center gap-2 text-sm font-medium">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  STATE_DOT_CLASS[item.tone],
                )}
              />
              <span>{item.label}</span>
            </dd>
            <dd className="text-xs text-muted-foreground">
              {item.description}
            </dd>
            {item.id === "publication" && onRetryPublicationState ? (
              <dd className="pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRetryPublicationState}
                >
                  Retry
                </Button>
              </dd>
            ) : null}
            {item.id === "autosave" &&
            (item.label === "Not saved" || item.label === "Save unconfirmed") &&
            onRetrySave ? (
              <dd className="pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRetrySave}
                >
                  Try now
                </Button>
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Fills Payload's preview-button slot with nothing; see the edit view. */
function NoPayloadPreviewButton() {
  return null;
}

function NoPayloadPublishButton() {
  return null;
}

/**
 * Lives inside Payload's form (as `BeforeDocumentControls`) so it can read
 * form state, and portals the live status into the header and the document
 * state into the inspector (xl) and the state strip (below xl). It renders
 * nothing in Payload's bar.
 */
function NativeDocumentFormBridge({
  lockTarget,
  readOnly,
  setReadOnly,
  documentTextRef,
  model,
  previewSupported,
  publishTarget,
  adviceTarget,
  releaseHead,
  inspectorOpen,
  stateTarget,
  statusTarget,
  stripCompactTarget,
  stripStateTarget,
  studioConfig,
}: {
  lockTarget: HTMLDivElement | null;
  readOnly: boolean;
  setReadOnly: (value: boolean) => void;
  documentTextRef: RefObject<DocumentText>;
  model: NativeCollectionEditModel;
  previewSupported: boolean;
  publishTarget: HTMLSpanElement | null;
  adviceTarget: HTMLDivElement | null;
  releaseHead: ReturnType<typeof useDocumentReleaseHead>;
  inspectorOpen: boolean;
  stateTarget: HTMLDivElement | null;
  statusTarget: HTMLSpanElement | null;
  stripCompactTarget: HTMLDivElement | null;
  stripStateTarget: HTMLDivElement | null;
  studioConfig: WebStudioCollectionConfig;
}) {
  const {
    currentEditor,
    docConfig,
    data,
    documentIsLocked,
    hasPublishedDoc,
    id,
    initialData,
    isInitializing: documentIsInitializing,
    isTrashed,
    mostRecentVersionIsAutosaved,
    unpublishedVersionCount,
    uploadStatus,
  } = useDocumentInfo();

  const documentData = isJsonBodyRecord(data) ? data : null;
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const hasInvalidFields = useFormFields(([fields]) => hasInvalidField(fields));
  const backgroundProcessing = useFormBackgroundProcessing();
  const formInitializing = useFormInitializing();
  const modified = useFormModified();
  const processing = useFormProcessing();
  const submitted = useFormSubmitted();

  useEffect(() => registerUnsavedWork(() => modified), [modified]);

  const isPublishableCollection =
    studioConfig.slug === "pages" || studioConfig.slug === "navigation";

  const coreHead = isPublishableCollection
    ? (releaseHead.data?.head ?? null)
    : undefined;

  const coreHeadStatus = isPublishableCollection
    ? releaseHead.status
    : undefined;

  const onRetryPublicationState =
    isPublishableCollection && releaseHead.status === "unavailable"
      ? () => {
          runDetached(releaseHead.refetch());
        }
      : undefined;

  const documentUpdatedAt = isString(documentData?.updatedAt)
    ? documentData.updatedAt
    : null;

  const documentId = documentIdFromData(documentData);

  const openedAt =
    isJsonBodyRecord(initialData) && isString(initialData.updatedAt)
      ? initialData.updatedAt
      : null;

  const { disabled: formDisabled, setDisabled } = useForm();

  useLayoutEffect(() => {
    if (isCreateForm(id) && documentId && !processing) {
      setDisabled(true);

      return () => setDisabled(false);
    }

    return () => undefined;
  }, [documentId, id, processing, setDisabled]);

  const saveCheckedSlug = isSaveCheckedCollection(studioConfig.slug)
    ? studioConfig.slug
    : null;

  const saveKey =
    saveCheckedSlug && documentId
      ? loadedSaveKey(saveCheckedSlug, documentId)
      : null;

  useDocumentFields(saveKey);
  const saveStatus = useOpenSaveStatus(saveKey);

  const loadedSave = useLoadedSave(
    saveCheckedSlug,
    documentId,
    documentUpdatedAt,
    isPublishableCollection ? documentData : null,
  );

  const updatedAt = loadedSave?.loadedAt ?? documentUpdatedAt;

  const isLockedByAnother = isLockedByAnotherEditor({
    currentEditor,
    documentIsLocked: documentId !== null && Boolean(documentIsLocked),
    userId: user?.id,
  });

  const outcome = saveStatus?.outcome;

  const locked =
    isLockedByAnother ||
    (docConfig?.lockDocuments !== false &&
      outcome?.kind === "stopped" &&
      outcome.reason === "locked");

  const editorName =
    isLockedByAnother && !isString(currentEditor) && !isNumber(currentEditor)
      ? (currentEditor?.email ?? null)
      : null;

  useEffect(() => {
    if (
      !modified ||
      !locked ||
      !documentId ||
      (saveCheckedSlug !== "pages" && saveCheckedSlug !== "navigation")
    ) {
      return;
    }

    const { stored } = documentTextRef.current;
    holdLockedDraft(
      {
        code: "locked",
        collection: saveCheckedSlug,
        id: documentId,
        editor: editorName,
      },
      stored ? getDataFromFormState(stored.fields, true) : null,
      stored?.savedAt ?? null,
    );
  }, [
    modified,
    locked,
    documentId,
    saveCheckedSlug,
    documentTextRef,
    editorName,
  ]);

  const heldByAnother = loadedSave?.conflict?.code === "locked";

  useLayoutEffect(() => {
    if (!heldByAnother) {
      return () => undefined;
    }

    setDisabled(true);

    return () => setDisabled(false);
  }, [heldByAnother, setDisabled]);

  useDocumentLockRelease({
    apiRoute: releaseHead.apiRoute,
    collection: studioConfig.slug,
    documentId,
    holder:
      (documentIsLocked || modified) && !isLockedByAnother && user
        ? user.id
        : null,
  });

  const openVersionId = useOpenVersionId(releaseHead, updatedAt);

  const saveState = {
    isValid: !hasInvalidFields,
    saveOutcome: heldByAnother
      ? ({ kind: "stopped", reason: "locked", noticed: true } as const)
      : outcome,
    submitted,
  };

  const createProblem = useCreateProblem(`/${studioConfig.slug}`, id);

  const stateItems = buildNativeDocumentStateItems({
    createProblem,
    ...saveState,
    backgroundProcessing,
    coreHead,
    coreHeadStatus,
    currentUpdatedAt: updatedAt,
    currentVersionId: openVersionId,
    documentId,
    documentIsLocked: documentId !== null && isLockedByAnother,
    hasDrafts: studioConfig.hasDrafts,
    hasPublishedDoc,
    isTrashed: Boolean(isTrashed),
    modified,
    mostRecentVersionIsAutosaved,
    previewSupported,
    previewURL: model.authenticatedPreviewURL,
    processing: processing || documentIsInitializing || formInitializing,
    saveOutcomeUnknown: saveStatus?.isOutcomeUnknown,
    saveRefused: loadedSave?.conflict?.code === "stale_document",
    status: documentData?._status,
    unpublishedVersionCount,
    uploadStatus,
  });

  const primary = stateItems[0];
  const publishDocKind = releaseHead.docKind;
  const publishDocId = releaseHead.documentId;
  const publishSiteId = releaseHead.siteId;
  const publishHeadData = releaseHead.data;

  const addresses =
    inspectorOpen &&
    publishDocKind === "page" &&
    publishDocId &&
    publishSiteId &&
    publishHeadData?.canPublish &&
    releaseHead.locale === "en" ? (
      <OldAddresses
        key={`${publishHeadData.confirmationScope}-${publishSiteId}-${publishDocId}`}
        apiRoute={releaseHead.apiRoute}
        docId={publishDocId}
        siteId={publishSiteId}
        automatic={
          !isString(documentData?.family) ||
          documentData.family === "standard" ||
          documentData.family === "article"
        }
      />
    ) : null;

  const onRetrySave =
    studioConfig.hasDrafts && saveKey && saveStatus?.outcome.kind !== "paused"
      ? () => askForRetry(saveKey)
      : undefined;

  const summary = (
    <div className="flex flex-col gap-3">
      <NativeDocumentStateSummary
        items={stateItems}
        onRetryPublicationState={onRetryPublicationState}
        onRetrySave={onRetrySave}
      />
      {addresses}
    </div>
  );

  return (
    <>
      {documentId &&
      ((isPublishableCollection && !isLockedByAnother) ||
        loadedSave?.takeoverFailed) &&
      !isCreateForm(id) &&
      lockTarget
        ? createPortal(
            <OtherEditingTab
              setReadOnly={setReadOnly}
              failed={loadedSave?.takeoverFailed}
              displaced={loadedSave?.conflict?.code === "editing_moved"}
              key={`${documentId}/${openedAt ?? ""}`}
              openedAt={openedAt}
              id={documentId}
              collection={studioConfig.slug}
            />,
            lockTarget,
          )
        : null}
      <DocumentTextRecord
        isSending={
          processing ||
          backgroundProcessing ||
          (saveStatus?.inFlight.size ?? 0) > 0
        }
        savedAt={updatedAt}
        saveKey={saveKey}
        textRef={documentTextRef}
      />
      <DocumentLeaveGuard
        isUnsaved={modified}
        payloadAsksOnLinks={!studioConfig.hasDrafts}
      />
      {studioConfig.hasDrafts ? (
        <DocumentUndoneText status={saveStatus} />
      ) : null}
      {studioConfig.hasDrafts || saveCheckedSlug === "navigation" ? (
        <DocumentSaveAnnouncer
          adviceTarget={adviceTarget}
          isPaused={needsFixes(saveState)}
          status={saveStatus}
        />
      ) : null}
      {studioConfig.hasDrafts && documentId && saveKey && saveStatus ? (
        <AutosaveRetry
          address={`/${studioConfig.slug}/${documentId}`}
          saveKey={saveKey}
          status={saveStatus}
        />
      ) : null}
      {publishTarget &&
      documentId &&
      studioConfig.slug === "navigation" &&
      !isCreateForm(id)
        ? createPortal(
            <MenuHistory
              key={documentId}
              id={documentId}
              conflict={loadedSave?.conflict?.code === "stale_document"}
              otherTab={
                loadedSave?.conflict?.code === "editing_moved" ||
                (readOnly && !isLockedByAnother && !loadedSave?.takeoverFailed)
              }
              locked={
                isLockedByAnother ||
                formDisabled ||
                Boolean(loadedSave?.takeoverFailed)
              }
              modified={modified}
              saving={
                processing ||
                backgroundProcessing ||
                (saveStatus?.inFlight.size ?? 0) > 0
              }
            />,
            publishTarget,
          )
        : null}
      {publishTarget &&
      publishDocKind &&
      publishDocId &&
      publishSiteId &&
      publishHeadData?.canPublish
        ? createPortal(
            <DocumentPublishControls
              apiRoute={releaseHead.apiRoute}
              docKind={publishDocKind}
              docId={publishDocId}
              siteId={publishSiteId}
              locale={releaseHead.locale}
              onCheckAddress={releaseHead.refetch}
              onAccessDenied={releaseHead.forgetConfirmed}
              publishNotice={releaseHead.publishNotice}
              latestVersionId={publishHeadData.latestVersionId}
              navigationUpdatedAt={updatedAt}
              pageUpdatedAt={updatedAt}
              modified={modified}
              headState={publishHeadData}
              headAvailable={releaseHead.status === "ready"}
              onChanged={() => {
                if (publishDocKind === "page") {
                  runDetached(
                    queryClient.invalidateQueries({
                      queryKey: PAGE_PUBLICATION_QUERY_KEY,
                    }),
                  );
                  runDetached(
                    queryClient.invalidateQueries({
                      queryKey: MENU_PLACEMENTS_QUERY_KEY,
                    }),
                  );
                }

                runDetached(releaseHead.refetch());
              }}
            />,
            publishTarget,
          )
        : null}
      {statusTarget && primary
        ? createPortal(
            <Badge variant={STATE_BADGE_VARIANT[primary.tone]}>
              {primary.label}
            </Badge>,
            statusTarget,
          )
        : null}
      {stateTarget ? createPortal(summary, stateTarget) : null}
      {stripCompactTarget
        ? createPortal(
            <NativeDocumentStateCompact items={stateItems} />,
            stripCompactTarget,
          )
        : null}
      {stripStateTarget ? createPortal(summary, stripStateTarget) : null}
    </>
  );
}

function NativeCollectionEditor({
  documentPanel,
  documentActions,
  documentSummary,
  hideMediaPreview,
  inspectorPanel,
  studioCollection,
  ...props
}: NativeCollectionEditViewProps) {
  const studioConfig = getWebStudioCollectionConfig(studioCollection);
  const { title } = useDocumentTitle();
  const { user } = useAuth();

  const {
    collectionSlug,
    currentEditor,
    documentIsLocked,
    data,
    docPermissions,
    hasSavePermission,
    id,
    setData,
    versionCount,
  } = useDocumentInfo();

  const documentData = isJsonBodyRecord(data) ? data : null;

  const { previewURL, setPreviewURL } = useLivePreviewContext();

  const { getPreference } = usePreferences();

  const [statusTarget, setStatusTarget] = useState<HTMLSpanElement | null>(
    null,
  );

  const [stateTarget, setStateTarget] = useState<HTMLDivElement | null>(null);

  const [stripCompactTarget, setStripCompactTarget] =
    useState<HTMLDivElement | null>(null);

  const [stripStateTarget, setStripStateTarget] =
    useState<HTMLDivElement | null>(null);

  const [adviceTarget, setAdviceTarget] = useState<HTMLDivElement | null>(null);

  const [publishTarget, setPublishTarget] = useState<HTMLSpanElement | null>(
    null,
  );

  const [lockTarget, setLockTarget] = useState<HTMLDivElement | null>(null);
  const [otherTab, setReadOnly] = useState(false);
  const takeover = useDocumentTakeover();

  const [payloadEditRoot, setPayloadEditRoot] = useState<HTMLDivElement | null>(
    null,
  );

  usePopupTriggerRoles(payloadEditRoot);
  const documentTextRef = useRef(NO_DOCUMENT_TEXT);
  const conflict = useStaleDocument();
  const isStale = conflict !== null;
  const documentId = documentIdFromData(documentData);

  const readOnly =
    otherTab ||
    (conflict?.code === "locked" &&
      conflict.id === documentId &&
      conflict.collection === studioCollection) ||
    isLockedByAnotherEditor({
      currentEditor,
      documentIsLocked: documentId !== null && Boolean(documentIsLocked),
      userId: user?.id,
    });

  useLayoutEffect(() => {
    if (studioCollection !== "media" && isCreateForm(id) && documentId) {
      return () => setData({});
    }

    return () => undefined;
  }, [documentId, id, setData, studioCollection]);

  const opening = useFirstSave(
    studioCollection,
    id,
    documentId,
    payloadEditRoot,
  );

  const copying = useOpenCreate(`/${studioCollection}`, id);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    if (copying) {
      restoreFocus.current = Boolean(
        payloadEditRoot?.contains(document.activeElement),
      );

      return;
    }

    if (restoreFocus.current && document.activeElement === document.body) {
      payloadEditRoot
        ?.querySelector<HTMLButtonElement>(".doc-controls__popup-button")
        ?.focus({ preventScroll: true });
    }

    restoreFocus.current = false;
  }, [copying, payloadEditRoot]);

  const previewSupported = studioConfig.previewMode !== "none";
  const releaseHead = useDocumentReleaseHead(studioConfig);

  const fundUnavailable =
    releaseHead.confirmedHead?.status === "live"
      ? releaseHead.confirmedHead.hasUnavailableFund
      : false;

  const publicPreviewURL = usePublishedPageURL(
    studioConfig,
    releaseHead.confirmedHead,
    releaseHead.confirmedSiteHost,
  );

  const canPublish = canPublishDocument(
    studioCollection,
    releaseHead.data?.canPublish,
    user,
  );

  const model = resolveNativeCollectionEditModel({
    collectionSlug,
    data: documentData,
    documentId,
    hasSavePermission,
    previewSupported,
    publicPreviewURL,
    studioCollection,
    studioConfig,
    title,
    versionCount,
  });

  const { handleSettingsOpenChange, setSettingsOpen, settingsOpen, workspace } =
    useNativeCollectionWorkspace({
      getPreference,
      studioCollection,
      studioConfig,
    });

  const headerPreviewLinks = resolvePreviewLinks({
    previewSupported,
    previewURL: model.authenticatedPreviewURL ?? undefined,
    publicPreviewURL: model.publicPreviewURL,
  });

  useEffect(() => {
    if (!model.authenticatedPreviewURL) {
      return;
    }

    if (previewURL !== model.authenticatedPreviewURL) {
      setPreviewURL(model.authenticatedPreviewURL);
    }
  }, [model.authenticatedPreviewURL, previewURL, setPreviewURL]);

  const pinDocumentId =
    isString(documentData?.id) || isNumber(documentData?.id)
      ? documentData.id
      : null;

  return (
    <div
      data-web-studio-native-document="true"
      className="flex flex-1 flex-col"
    >
      <StudioLayout
        sectionLabel={studioConfig.sectionLabel}
        currentLabel={model.heading}
      >
        <div className={opening ? "px-4 pt-4 sm:px-6 lg:px-8" : "contents"}>
          <SavedDraftLink
            path={
              opening
                ? `${studioConfig.listPath}/${encodeURIComponent(opening)}`
                : null
            }
          />
        </div>
        <div
          inert={Boolean(opening)}
          className="flex flex-col gap-4 px-4 py-4 sm:px-6 md:gap-6 md:py-6 lg:px-8"
        >
          <NativeCollectionEditHeader
            actions={
              <>
                <span ref={setPublishTarget} className="contents" />
                {documentActions}
                <NativeCollectionEditActions
                  documentPath={model.documentPath}
                  onOpenSettings={() => setSettingsOpen(true)}
                  pinToggle={
                    collectionSlug && pinDocumentId !== null ? (
                      <DocumentPinToggle
                        collectionSlug={collectionSlug}
                        documentId={pinDocumentId}
                      />
                    ) : null
                  }
                  previewLinks={
                    <DocumentPreviewLinks
                      className={
                        workspace.inspectorOpen ? "xl:hidden" : undefined
                      }
                      previewURL={headerPreviewLinks.previewHref}
                      publishedURL={headerPreviewLinks.publishedHref}
                    />
                  }
                  previewMenu={
                    <DocumentPreviewMenu
                      previewURL={headerPreviewLinks.previewHref}
                      publishedURL={headerPreviewLinks.publishedHref}
                    />
                  }
                  versionCount={
                    studioCollection === "pages" ? undefined : versionCount
                  }
                  versionsHref={model.versionsHref}
                />
              </>
            }
            heading={model.heading}
            pageLocale={
              studioCollection === "pages" ? releaseHead.locale : null
            }
            readOnly={model.readOnly}
            reference={<DocumentReference data={documentData} />}
            setStatusTarget={setStatusTarget}
            showSlugChip={workspace.showSlugChip}
            slugOrIdentifier={model.slugOrIdentifier}
            studioConfig={studioConfig}
          />

          {fundUnavailable || fundUnavailable === null ? (
            <Alert variant="warning">
              <AlertDescription>
                {fundUnavailable
                  ? "A fund in the published version is closed or hidden. Visitors can’t give to it. Check the fund or update the link before publishing again."
                  : "We couldn’t check whether funds in the published version are available. Reload to try again."}
              </AlertDescription>
            </Alert>
          ) : null}

          {fundUnavailable === false &&
          releaseHead.confirmedHead?.isSubjectGivingOff ? (
            <Alert variant="warning">
              <AlertDescription>
                Visitors can’t give right now to a person or fund this page is
                about or links to. Finish setting up giving.
              </AlertDescription>
            </Alert>
          ) : null}

          {releaseHead.confirmedHead?.status === "live" &&
          releaseHead.confirmedHead.hasEmptyGivingList ? (
            <Alert variant="warning">
              <AlertDescription>{EMPTY_GIVING_LIST_MESSAGE}</AlertDescription>
            </Alert>
          ) : null}

          <div className="contents" ref={setLockTarget} />
          {documentSummary}
          <NativeDocumentWorkspaceSettingsDialog
            open={settingsOpen}
            onOpenChange={handleSettingsOpenChange}
            preferenceKey={studioConfig.preferences.workspace}
            sectionLabel={studioConfig.sectionLabel}
          />

          {workspace.inspectorOpen ? (
            <NativeCollectionStateStrip
              details={
                <NativeCollectionDetailsList
                  canPublish={canPublish}
                  docPermissions={docPermissions}
                  inspectorItems={model.inspectorItems}
                />
              }
              setCompactTarget={setStripCompactTarget}
              setStateTarget={setStripStateTarget}
            />
          ) : null}

          <div
            data-inspector={workspace.inspectorOpen ? "open" : undefined}
            className={cn(
              "flex flex-col gap-6",
              workspace.inspectorOpen && "xl:flex-row xl:items-start",
            )}
          >
            <div
              ref={setPayloadEditRoot}
              inert={copying}
              className={cn(
                "payload-native-edit min-w-0 flex-1 overflow-clip rounded-xl border bg-card shadow-sm",
                (copying || opening) && "opacity-50",
                isStale && "[&_.autosave]:hidden",
              )}
            >
              <LockedDocumentFields
                onClickCapture={takeover.capture}
                readOnly={readOnly}
                collection={studioCollection}
              >
                <DefaultEditView
                  key={takeover.taken}
                  {...props}
                  SaveButton={
                    !isCreateForm(id) && collectionSlug === "navigation" ? (
                      <DocumentSaveButton />
                    ) : (
                      props.SaveButton
                    )
                  }
                  SaveDraftButton={
                    !isCreateForm(id) && collectionSlug === "pages" ? (
                      <DocumentSaveButton />
                    ) : (
                      props.SaveDraftButton
                    )
                  }
                  BeforeDocumentMeta={
                    <>
                      {props.BeforeDocumentMeta}
                      <div className="contents" ref={setAdviceTarget} />
                    </>
                  }
                  BeforeDocumentControls={
                    <NativeDocumentFormBridge
                      lockTarget={lockTarget}
                      readOnly={readOnly}
                      setReadOnly={setReadOnly}
                      adviceTarget={adviceTarget}
                      documentTextRef={documentTextRef}
                      model={model}
                      previewSupported={previewSupported}
                      publishTarget={publishTarget}
                      releaseHead={releaseHead}
                      inspectorOpen={workspace.inspectorOpen}
                      stateTarget={stateTarget}
                      statusTarget={statusTarget}
                      stripCompactTarget={stripCompactTarget}
                      stripStateTarget={stripStateTarget}
                      studioConfig={studioConfig}
                    />
                  }
                  Status={<NativeRevertToPublished />}
                  // Preview is offered by the workspace (Details "Open preview"
                  // and the phone Preview menu). Payload's unnamed icon-only
                  // link button would duplicate it, so its slot stays empty
                  // (a null slot falls back to Payload's default button).
                  PreviewButton={<NoPayloadPreviewButton />}
                  PublishButton={<NoPayloadPublishButton />}
                  UnpublishButton={<NoPayloadPublishButton />}
                />
              </LockedDocumentFields>
              <DocumentPageData
                textRef={documentTextRef}
                takeover={takeover.taken}
              />
              {documentPanel}
            </div>
            {workspace.inspectorOpen ? (
              <NativeCollectionInspector
                canPublish={canPublish}
                data={documentData}
                docPermissions={docPermissions}
                heading={model.heading}
                inspectorItems={model.inspectorItems}
                inspectorPanel={inspectorPanel}
                mediaPreviewUrl={
                  hideMediaPreview ? null : model.mediaPreviewUrl
                }
                previewSupported={previewSupported}
                previewURL={model.authenticatedPreviewURL ?? undefined}
                publicPreviewURL={model.publicPreviewURL}
                setStateTarget={setStateTarget}
              />
            ) : null}
          </div>
          {workspace.inspectorOpen ? null : (
            <div ref={setStateTarget} className="sr-only" />
          )}
        </div>
      </StudioLayout>
    </div>
  );
}

export function NativeCollectionEditView(props: NativeCollectionEditViewProps) {
  return (
    <DocumentOpenOnce studioCollection={props.studioCollection}>
      <DocumentTypedText>
        <NativeCollectionEditor {...props} />
      </DocumentTypedText>
    </DocumentOpenOnce>
  );
}
