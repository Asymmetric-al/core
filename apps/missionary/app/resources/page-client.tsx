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

import { NothingOffered, ReadProblem } from "./resource-states";

import { useStartingGuideEntry } from "@/components/starting-guide-data";

export default function ResourcesPage() {
  const entry = useStartingGuideEntry({ enabled: true });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 pb-20">
      <PageHeader
        title="Resources"
        description="Guidance your organization offers you."
      />
      <ReadProblem load={entry} />
      {entry.data?.state === "offered" ? (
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
                {entry.data.title}
              </ItemDescription>
            </ItemContent>
            <ChevronRight
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
          </Item>
        </div>
      ) : null}
      {entry.data?.state === "not_offered" ? <NothingOffered /> : null}
      {entry.isPending ? (
        <Skeleton aria-busy="true" className="h-20 max-w-2xl rounded-lg" />
      ) : null}
    </div>
  );
}
