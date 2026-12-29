"use client";

import { useDocumentInfo } from "@payloadcms/ui";

import { useState } from "react";

import { isString } from "../../../../../lib/value-guards";
import { PageMenus } from "./MenuPositions";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import { DocumentKind } from "../../collections/shared/document-workspace/document-subtitle";
import { CopyDialog, CopyMenuItem } from "./PageCopyMenu";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";

import type { DocumentViewClientProps } from "payload";

export function PagesNativeEditView(props: DocumentViewClientProps) {
  const { id, data, hasSavePermission, isTrashed } = useDocumentInfo();
  const siteId = documentReferenceId.parse(data?.site);
  const article = data?.family === "article";
  const ordinary = article || data?.family === "standard";
  const [copy, setCopy] = useState(false);
  const canCopy = ordinary && isString(id) && hasSavePermission && !isTrashed;

  return (
    <DocumentKind value={article ? "Article" : null}>
      <NativeCollectionEditView
        {...props}
        studioCollection="pages"
        documentSummary={
          siteId && isString(id) && hasSavePermission && !isTrashed ? (
            <PageMenus siteId={siteId} pageId={id} />
          ) : null
        }
        EditMenuItems={
          canCopy ? (
            <>
              {props.EditMenuItems}
              <CopyMenuItem article={!article} open={() => setCopy(true)} />
            </>
          ) : (
            props.EditMenuItems
          )
        }
      />
      {canCopy && copy ? (
        <CopyDialog id={id} article={!article} close={() => setCopy(false)} />
      ) : null}
    </DocumentKind>
  );
}
