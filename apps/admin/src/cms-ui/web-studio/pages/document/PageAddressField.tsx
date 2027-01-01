"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import {
  useDocumentInfo,
  useField,
  useFormModified,
  WatchCondition,
} from "@payloadcms/ui";
import {
  createContext,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { runDetached } from "../../../../../lib/detached";
import { isString } from "../../../../../lib/value-guards";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../../collections/config";
import {
  documentRecordId,
  documentReferenceId,
  useDocumentReleaseHead,
} from "../../collections/shared/document-workspace/use-document-release-head";
import { usePagePublication } from "../../collections/shared/list-workspace/page-publication";
import { ParentPagePicker } from "../shared/ParentPagePicker";
import { describePageAddressChange } from "../shared/page-tree-model";
import { recheckParentAddress, useSitePages } from "../shared/use-site-pages";

import type { SitePageSummary } from "../shared/page-tree-model";
import type { TextFieldClientProps } from "payload";
import type { ReactNode } from "react";

export const PageAddressInspectorTarget = createContext<HTMLElement | null>(
  null,
);

const DESKTOP_INSPECTOR_QUERY = "(min-width: 80rem)";

function desktopInspectorMedia(): MediaQueryList | null {
  return globalThis.matchMedia?.(DESKTOP_INSPECTOR_QUERY) ?? null;
}

function subscribeDesktopInspector(onChange: () => void): () => void {
  const media = desktopInspectorMedia();
  media?.addEventListener("change", onChange);

  return () => {
    media?.removeEventListener("change", onChange);
  };
}

function getDesktopInspectorSnapshot(): boolean {
  return desktopInspectorMedia()?.matches ?? false;
}

export function PageAddressSlot({
  renderControl,
}: {
  renderControl: (inInspector: boolean) => ReactNode;
}) {
  const inspectorTarget = useContext(PageAddressInspectorTarget);

  const isDesktop = useSyncExternalStore(
    subscribeDesktopInspector,
    getDesktopInspectorSnapshot,
    () => false,
  );

  if (isDesktop && inspectorTarget) {
    return createPortal(renderControl(true), inspectorTarget);
  }

  return <>{renderControl(false)}</>;
}

export type PageAddressControlProps = {
  className?: string;
  family: string;
  slug: string;
  slugId: string;
  slugName: string;
  parentPage: string | null;
  savedParentPage?: string | null;
  pages: readonly SitePageSummary[];
  subjectId?: string | null;
  livePath?: string | null;
  plannedPath?: string | null;
  parentPublicationStatus?: "idle" | "loading" | "ready" | "unavailable";
  parentLivePath?: string | null;
  modified?: boolean;
  disabled?: boolean;
  pagesLoading?: boolean;
  pagesError?: string | null;
  onRetryPages?: () => void;
  onRetryAddress?: Parameters<typeof useLoadRetry>[0]["onRetry"];
  slugError?: string;
  parentError?: string;
  onParentPickerOpenChange?: (open: boolean) => void;
  onSlugChange: (nextSlug: string) => void;
  onParentChange: (nextParent: string | null) => void;
};

export function PageAddressControl({
  className,
  family,
  slug,
  slugId,
  slugName,
  parentPage,
  savedParentPage,
  pages,
  subjectId,
  livePath,
  plannedPath,
  parentPublicationStatus,
  parentLivePath,
  modified = false,
  disabled = false,
  pagesLoading = false,
  pagesError = null,
  onRetryPages,
  onRetryAddress,
  slugError,
  parentError,
  onParentPickerOpenChange,
  onSlugChange,
  onParentChange,
}: PageAddressControlProps) {
  const parentId = useId();
  const parentLabelId = `${parentId}-label`;
  const parentErrorId = `${parentId}-error`;
  const slugNoteId = `${slugId}-note`;
  const slugErrorId = `${slugId}-error`;

  const supportsParent = family === "standard" || family === "article";
  const isHomeAtRoot = !parentPage && slug.trim() === "home";

  const summary = useMemo(
    () =>
      describePageAddressChange({
        slug,
        parentPage: supportsParent ? parentPage : null,
        savedParentPage: supportsParent ? savedParentPage : null,
        pages,
        livePath,
        plannedPath,
        parentPublicationStatus,
        parentLivePath,
        pagesLoading,
        pagesError: Boolean(pagesError),
        modified,
      }),
    [
      livePath,
      modified,
      pages,
      pagesError,
      pagesLoading,
      parentLivePath,
      parentPage,
      parentPublicationStatus,
      plannedPath,
      savedParentPage,
      slug,
      supportsParent,
    ],
  );

  const slugInput = useRef<HTMLInputElement>(null);

  const { failureView, ...addressCheck } = useLoadRetry({
    error: summary.unavailable,
    loading: summary.loading,
    onRetry: onRetryAddress,
    landing: () => slugInput.current,
    resetKey: parentPage,
  });

  const slugDescribedBy = slugError
    ? `${slugNoteId} ${slugErrorId}`
    : slugNoteId;

  return (
    <div className={cn("mb-4 flex flex-col gap-4", className)}>
      {supportsParent && !isHomeAtRoot ? (
        <Field data-invalid={Boolean(parentError) || undefined}>
          <FieldLabel id={parentLabelId} htmlFor={parentId}>
            Parent page
          </FieldLabel>
          <ParentPagePicker
            id={parentId}
            value={parentPage}
            pages={pages}
            subjectId={subjectId}
            loading={pagesLoading}
            loadError={pagesError}
            onRetryLoad={onRetryPages}
            disabled={disabled}
            invalid={Boolean(parentError)}
            aria-labelledby={parentLabelId}
            aria-describedby={parentError ? parentErrorId : undefined}
            onOpenChange={onParentPickerOpenChange}
            onChange={onParentChange}
          />
          <FieldError id={parentErrorId}>{parentError}</FieldError>
        </Field>
      ) : (
        <p className="text-xs text-muted-foreground">
          {isHomeAtRoot
            ? "The home page stays at the top level."
            : "This page stays at the top level."}
        </p>
      )}
      <Field data-invalid={Boolean(slugError) || undefined}>
        <FieldLabel htmlFor={slugId}>Address part</FieldLabel>
        <Input
          ref={slugInput}
          id={slugId}
          name={slugName}
          value={slug}
          disabled={disabled}
          autoComplete="off"
          aria-invalid={Boolean(slugError) || undefined}
          aria-describedby={slugDescribedBy}
          onChange={(event) => onSlugChange(event.target.value)}
        />
        <FieldDescription id={slugNoteId}>
          <span className="wrap-anywhere">{summary.summaryText}</span>
        </FieldDescription>
        {addressCheck.error && onRetryAddress ? (
          <div ref={failureView}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={addressCheck.retrying}
              focusableWhenDisabled
              onClick={addressCheck.retry}
            >
              {addressCheck.retrying ? "Checking…" : "Try again"}
            </Button>
          </div>
        ) : null}
        <FieldError id={slugErrorId}>{slugError}</FieldError>
      </Field>
    </div>
  );
}

export function PageAddressField({
  path: fieldPath,
  readOnly,
}: Pick<TextFieldClientProps, "path" | "readOnly">) {
  const slugField = useField<string>({ potentiallyStalePath: fieldPath });
  const parentField = useField<string | null>({ path: "parentPage" });
  const { id, data } = useDocumentInfo();
  const modified = useFormModified();
  const [pickerOpened, setPickerOpened] = useState(false);

  const releaseHead = useDocumentReleaseHead(
    WEB_STUDIO_COLLECTION_CONFIGS.pages,
  );

  const documentId = documentRecordId.parse(id);
  const siteId = documentReferenceId.parse(data?.site);
  const family = isString(data?.family) ? data.family : "standard";
  const parentPage = documentReferenceId.parse(parentField.value);
  const savedParentPage = documentReferenceId.parse(data?.parentPage);
  const supportsParent = family === "standard" || family === "article";

  const sitePages = useSitePages(
    supportsParent && (Boolean(parentPage) || pickerOpened) ? siteId : null,
  );

  const parentDoc = useMemo(() => {
    if (!parentPage) {
      return null;
    }

    const target = parentPage.toLowerCase();

    return (
      sitePages.data?.find((page) => page.id.toLowerCase() === target) ?? null
    );
  }, [parentPage, sitePages.data]);

  const parentPublicationRows = useMemo(
    () =>
      supportsParent && parentPage
        ? [{ id: parentPage, updatedAt: parentDoc?.updatedAt ?? null }]
        : [],
    [parentDoc?.updatedAt, parentPage, supportsParent],
  );

  const parentPublication = usePagePublication(parentPublicationRows);

  const parentLivePath =
    parentPage && parentPublication.status === "ready"
      ? (parentPublication.paths?.[parentPage.toLowerCase()] ?? null)
      : undefined;

  const livePath =
    releaseHead.data?.head?.status === "live"
      ? releaseHead.data.head.path
      : null;

  return (
    <WatchCondition path={slugField.path}>
      <PageAddressSlot
        renderControl={(inInspector) => (
          <PageAddressControl
            className={inInspector ? "mb-0" : undefined}
            family={family}
            slug={slugField.value ?? ""}
            slugId={`field-${slugField.path}`}
            slugName={slugField.path}
            parentPage={parentPage}
            savedParentPage={savedParentPage}
            pages={sitePages.data ?? []}
            subjectId={documentId}
            livePath={livePath}
            plannedPath={releaseHead.data?.plannedPath}
            parentPublicationStatus={
              supportsParent && parentPage ? parentPublication.status : "idle"
            }
            parentLivePath={parentLivePath}
            modified={modified}
            disabled={readOnly || slugField.disabled || parentField.disabled}
            pagesLoading={sitePages.isFetching}
            pagesError={
              sitePages.isError ? "Couldn’t load the website’s pages." : null
            }
            onRetryPages={() => runDetached(sitePages.refetch())}
            onRetryAddress={() =>
              recheckParentAddress(sitePages, parentPublication)
            }
            slugError={slugField.showError ? slugField.errorMessage : undefined}
            parentError={
              parentField.showError ? parentField.errorMessage : undefined
            }
            onParentPickerOpenChange={(open) => {
              if (open) {
                setPickerOpened(true);
              }
            }}
            onSlugChange={(nextSlug) => slugField.setValue(nextSlug)}
            onParentChange={(nextParent) => parentField.setValue(nextParent)}
          />
        )}
      />
    </WatchCondition>
  );
}
