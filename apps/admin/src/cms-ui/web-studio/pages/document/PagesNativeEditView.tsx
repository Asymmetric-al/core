"use client";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { useDocumentInfo } from "@payloadcms/ui";

import { useId, useMemo, useState } from "react";

import { isJsonBodyRecord, isString } from "../../../../../lib/value-guards";
import {
  pageAddressFromParts,
  resolvePageAddress,
} from "../../../../cms/page-address";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../../collections/config";
import {
  DocumentAddress,
  DocumentKind,
  DocumentParentBlocker,
} from "../../collections/shared/document-workspace/document-subtitle";
import {
  documentReferenceId,
  useDocumentReleaseHead,
} from "../../collections/shared/document-workspace/use-document-release-head";
import { usePagePublication } from "../../collections/shared/list-workspace/page-publication";
import { PageFolderCard } from "../folders/PageFolderCard";
import { PageAddressInspectorTarget } from "./PageAddressField";
import { PageMenus } from "./MenuPositions";
import { CopyDialog, CopyMenuItem } from "./PageCopyMenu";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";
import { useSitePages } from "../shared/use-site-pages";

import type { StudioEditViewProps } from "../../collections/shared/document-workspace/NativeCollectionEditView";

export function PagesNativeEditView(props: StudioEditViewProps) {
  const { id, data, hasSavePermission, isTrashed } = useDocumentInfo();
  const article = data?.family === "article";
  const ordinary = article || data?.family === "standard";
  const [copy, setCopy] = useState(false);

  const [addressPanelTarget, setAddressPanelTarget] =
    useState<HTMLDivElement | null>(null);

  const addressHeadingId = useId();
  const canCopy = ordinary && isString(id) && hasSavePermission && !isTrashed;

  const siteId = documentReferenceId.parse(data?.site);
  const parentId = documentReferenceId.parse(data?.parentPage);
  const sitePages = useSitePages(parentId ? siteId : null);

  const releaseHead = useDocumentReleaseHead(
    WEB_STUDIO_COLLECTION_CONFIGS.pages,
  );

  const parentDoc = useMemo(() => {
    if (!parentId) {
      return null;
    }

    const target = parentId.toLowerCase();

    return (
      sitePages.data?.find((page) => page.id.toLowerCase() === target) ?? null
    );
  }, [parentId, sitePages.data]);

  const parentPublication = usePagePublication(
    parentId ? [{ id: parentId, updatedAt: null }] : [],
  );

  const parentLivePath =
    parentId && parentPublication.status === "ready"
      ? (parentPublication.paths?.[parentId.toLowerCase()] ?? null)
      : null;

  const derivedAddress = useMemo(() => {
    if (!isJsonBodyRecord(data)) {
      return null;
    }

    if (!parentId) {
      return resolvePageAddress(data);
    }

    if (
      releaseHead.data?.head?.status === "live" &&
      releaseHead.data.head.path
    ) {
      return releaseHead.data.head.path;
    }

    if (releaseHead.data?.plannedPath) {
      return releaseHead.data.plannedPath;
    }

    if (parentLivePath && isString(data.slug)) {
      return pageAddressFromParts(data.slug, parentLivePath);
    }

    return null;
  }, [
    data,
    parentId,
    parentLivePath,
    releaseHead.data?.head?.path,
    releaseHead.data?.head?.status,
    releaseHead.data?.plannedPath,
  ]);

  const parentBlocker = useMemo(() => {
    if (
      !parentId ||
      releaseHead.data?.plannedPath ||
      parentPublication.status !== "ready" ||
      parentLivePath !== null
    ) {
      return null;
    }

    const title = parentDoc?.title.trim() || parentDoc?.slug || null;

    return title
      ? `Publish “${title}” first.`
      : "Publish the parent page first.";
  }, [
    parentDoc,
    parentId,
    parentLivePath,
    parentPublication.status,
    releaseHead.data?.plannedPath,
  ]);

  return (
    <DocumentKind value={article ? "Article" : null}>
      <DocumentAddress value={derivedAddress}>
        <DocumentParentBlocker value={parentBlocker}>
          <PageAddressInspectorTarget value={addressPanelTarget}>
            <NativeCollectionEditView
              {...props}
              studioCollection="pages"
              documentSummary={
                siteId && isString(id) && hasSavePermission && !isTrashed ? (
                  <PageMenus siteId={siteId} pageId={id} />
                ) : null
              }
              documentPanel={<PageFolderCard isBelowText />}
              inspectorPanel={
                <>
                  <section aria-labelledby={addressHeadingId}>
                    <Card>
                      <CardHeader>
                        <CardTitle>
                          <h2 id={addressHeadingId}>Page address</h2>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div ref={setAddressPanelTarget} />
                      </CardContent>
                    </Card>
                  </section>
                  <PageFolderCard />
                </>
              }
              EditMenuItems={
                canCopy ? (
                  <>
                    {props.EditMenuItems}
                    <CopyMenuItem
                      article={!article}
                      open={() => setCopy(true)}
                    />
                  </>
                ) : (
                  props.EditMenuItems
                )
              }
            />
          </PageAddressInspectorTarget>
          {canCopy && copy ? (
            <CopyDialog
              id={id}
              article={!article}
              close={() => setCopy(false)}
            />
          ) : null}
        </DocumentParentBlocker>
      </DocumentAddress>
    </DocumentKind>
  );
}
