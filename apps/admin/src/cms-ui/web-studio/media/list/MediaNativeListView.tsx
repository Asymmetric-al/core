"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  ListDrawerContextProvider,
  useAuth,
  useFormFields,
  useListDrawerContext,
} from "@payloadcms/ui";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { isString } from "../../../../../lib/value-guards";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import { PicturePanel } from "../PicturePanel";

import { NativeCollectionListView } from "../../collections/shared/list-workspace/NativeCollectionListView";
import { useRouter } from "../../routing";
import { canUpdateCollection } from "../../shell/admin-collections";
import { MediaUploadButton, mediaThumbnail } from "../media-library-controls";

import type { NativeCollectionListViewProps } from "../../collections/shared/list-workspace/NativeCollectionListView";

type MediaNativeListViewProps = Omit<
  NativeCollectionListViewProps,
  "collectionSlug"
>;

type Drawer = ReturnType<typeof useListDrawerContext>;

type Choice = Parameters<NonNullable<Drawer["onSelect"]>>[0];

function focusChoice(node: HTMLDivElement | null) {
  node?.focus();
}

function PictureDrawer({
  drawer,
  children,
}: {
  drawer: Drawer;
  children: ReactNode;
}) {
  const site = useFormFields(([state]) =>
    documentReferenceId.parse(state.site?.value),
  );

  const [choice, setChoice] = useState<Choice | null>(null);
  const announce = useStatusAnnouncer();
  const opener = useRef<HTMLElement | null>(null);
  const id = documentReferenceId.parse(choice?.doc.id);
  const alt: unknown = choice?.doc.alt;

  function review(next: Choice) {
    announce("");
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setChoice(next);
  }

  function cancel() {
    setChoice(null);
    announce("Choice cancelled.");
    requestAnimationFrame(() => opener.current?.focus());
  }

  return (
    <ListDrawerContextProvider {...drawer} onSelect={review}>
      <div hidden={Boolean(choice)}>{children}</div>
      {choice && (
        <div className="grid min-w-0 gap-4 p-4" ref={focusChoice} tabIndex={-1}>
          <h3 className="font-medium wrap-anywhere">
            {isString(alt) ? alt : "Check this picture"}
          </h3>
          <p>Not on the page yet.</p>
          {id && site ? (
            <PicturePanel
              assetId={id}
              siteId={site}
              choose={() => {
                drawer.onSelect?.(choice);
                announce("Picture added.");
              }}
            />
          ) : (
            <p role="alert">Choose a website first.</p>
          )}
          <Button
            className="justify-self-start"
            type="button"
            variant="outline"
            onClick={cancel}
          >
            Cancel choice
          </Button>
        </div>
      )}
    </ListDrawerContextProvider>
  );
}

export function MediaNativeListView(props: MediaNativeListViewProps) {
  const drawer = useListDrawerContext();
  const router = useRouter();
  const { permissions } = useAuth();
  const canEdit = canUpdateCollection(permissions, "media");

  const list = (
    <NativeCollectionListView
      {...props}
      collectionSlug="media"
      thumbnail={mediaThumbnail}
      studioActions={
        canEdit ? (
          <MediaUploadButton onUploaded={() => router.refresh()} />
        ) : null
      }
    />
  );

  return drawer.isInDrawer &&
    drawer.onSelect &&
    drawer.enabledCollections?.length === 1 &&
    drawer.enabledCollections[0] === "media" ? (
    <PictureDrawer drawer={drawer}>{list}</PictureDrawer>
  ) : (
    list
  );
}
