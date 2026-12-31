"use client";

import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Link } from "../../routing";
import { NativeCollectionListView } from "../../collections/shared/list-workspace/NativeCollectionListView";

import type { NativeCollectionListViewProps } from "../../collections/shared/list-workspace/NativeCollectionListView";

type PagesNativeListViewProps = Omit<
  NativeCollectionListViewProps,
  "collectionSlug"
>;

export function PagesNativeListView(props: PagesNativeListViewProps) {
  return (
    <NativeCollectionListView
      {...props}
      collectionSlug="pages"
      studioActions={
        props.hasCreatePermission ? (
          <Link
            href="/web-studio/pages/new-from-template?template=article"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            New article
          </Link>
        ) : null
      }
    />
  );
}
