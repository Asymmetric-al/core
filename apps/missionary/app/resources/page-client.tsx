"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { PageHeader } from "@asym/ui/components/page-header";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { BookOpen, ChevronRight } from "lucide-react";
import { useSearchParams } from "next/navigation";

import { LibrarySection } from "./library-section";
import { NothingOffered, ReadProblem } from "./resource-states";

import {
  placeIn,
  useOfferedResources,
} from "@/components/resource-library-data";
import { useStartingGuideEntry } from "@/components/starting-guide-data";

export default function ResourcesPage() {
  const place = placeIn(useSearchParams());
  const guide = useStartingGuideEntry({ enabled: true });
  const library = useOfferedResources(place);

  const both = {
    data: library.isPlaceholderData ? undefined : guide.data && library.data,
    error: guide.error ?? library.error,
    isFetching: guide.isFetching || library.isFetching,
    refetch: async () => {
      const answers = await Promise.all([guide.refetch(), library.refetch()]);

      return { isError: answers.some(({ isError }) => isError) };
    },
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 pb-20">
      <PageHeader
        title="Resources"
        description="Guidance your organization offers you."
      />
      <ReadProblem load={both} />
      {guide.data?.state === "offered" ? (
        <div className="max-w-2xl wrap-anywhere">
          <Item
            variant="outline"
            render={<Link href="/resources/getting-started" />}
          >
            <ItemMedia variant="icon">
              <BookOpen aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Getting started</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {guide.data.title}
              </ItemDescription>
            </ItemContent>
            <ChevronRight
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
          </Item>
        </div>
      ) : null}
      {library.data?.offered ? (
        <LibrarySection
          place={place}
          found={library.data}
          readAt={library.dataUpdatedAt}
          loading={library.isPlaceholderData}
        />
      ) : null}
      {guide.data?.state === "not_offered" &&
      library.data?.offered === false ? (
        <NothingOffered />
      ) : null}
      {guide.isPending || library.isPending ? (
        <Skeleton aria-busy="true" className="h-20 max-w-2xl rounded-lg" />
      ) : null}
    </div>
  );
}
