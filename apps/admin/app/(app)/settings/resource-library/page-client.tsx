"use client";

import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { isNoAccess } from "../starting-guide/guide-api";
import { RESOURCES_QUERY_KEY, listAddress, loadResources } from "./library-api";
import { LoadProblem, NoAccess, StandingBadges } from "./library-parts";

import type { StaffResourcesAnswer } from "@asym/api/resource-library/answer";

const PAGE = "/settings/resource-library";

function SearchForm({ q }: { q: string }) {
  const router = useTenantRouter();
  const [address, setAddress] = useState(q);
  const [words, setWords] = useState(q);

  if (address !== q) {
    setAddress(q);
    setWords(q);
  }

  return (
    <form
      role="search"
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        router.push(listAddress(PAGE, words.trim(), ""));
      }}
    >
      <Input
        type="search"
        aria-label="Search the library"
        placeholder="Search by title or category"
        value={words}
        maxLength={120}
        onChange={(event) => setWords(event.target.value)}
      />
      <Button type="submit" variant="outline">
        <Search aria-hidden="true" />
        Search
      </Button>
    </form>
  );
}

function emptyWords(total: number, q: string) {
  if (total > 0) {
    return {
      title: "Nothing more on this page",
      meaning: "The library changed since you opened it.",
    };
  }

  return q
    ? { title: "Nothing found", meaning: "No resource matches your search." }
    : {
        title: "No resources yet",
        meaning:
          "Add a link to a page, video or file that helps your missionaries.",
      };
}

function Resources({
  found,
  q,
  after,
}: {
  found: StaffResourcesAnswer;
  q: string;
  after: string;
}) {
  const { resources, total, next } = found;
  const empty = emptyWords(total, q);

  return (
    <>
      {resources.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {resources.map(({ id, title, standing }) => (
            <li key={id} className="wrap-anywhere">
              <Item variant="outline" render={<Link href={`${PAGE}/${id}`} />}>
                <ItemContent>
                  <ItemTitle>{title.trim() || "No title yet"}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    <StandingBadges standing={standing} />
                  </ItemDescription>
                </ItemContent>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 text-muted-foreground"
                />
              </Item>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{empty.title}</EmptyTitle>
            <EmptyDescription>{empty.meaning}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {after || next ? (
        <nav aria-label="Pages" className="flex flex-wrap gap-2">
          {after ? (
            <ButtonLink
              variant="outline"
              size="multiline"
              render={<Link href={listAddress(PAGE, q, "")} />}
            >
              Back to the first page
            </ButtonLink>
          ) : null}
          {next ? (
            <ButtonLink
              variant="outline"
              size="multiline"
              render={<Link href={listAddress(PAGE, q, next)} />}
            >
              Next page
            </ButtonLink>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

function ResourceLibrary() {
  const router = useTenantRouter();
  const address = useSearchParams();
  const q = address.get("q")?.trim() ?? "";
  const after = address.get("after") ?? "";

  const library = useQuery({
    queryKey: [...RESOURCES_QUERY_KEY, "list", q, after],
    queryFn: ({ signal }) => loadResources(q, after, signal),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

  if (isNoAccess(library.error)) {
    return <NoAccess />;
  }

  const found = library.isPlaceholderData ? undefined : library.data;
  const total = found?.total ?? 0;

  return (
    <PageShell
      title="Resource library"
      description="Offer links to pages, videos and files that help your missionaries. They find them under Resources."
      density="compact"
      actions={
        <Button
          size="multiline"
          onClick={() => router.push(`${PAGE}/${crypto.randomUUID()}`)}
        >
          <Plus aria-hidden="true" />
          Add resource
        </Button>
      }
    >
      <div className="flex max-w-3xl flex-col gap-4">
        <LoadProblem
          load={library}
          title="The resource library couldn’t load"
        />
        {library.data && (q || library.data.total > 0) ? (
          <SearchForm q={q} />
        ) : null}
        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {total > 0
            ? `${total} ${total === 1 ? "resource" : "resources"}`
            : null}
        </p>
        {found ? <Resources found={found} q={q} after={after} /> : null}
        {library.isFetching && !found ? (
          <Skeleton aria-busy="true" className="h-40 rounded-lg" />
        ) : null}
      </div>
    </PageShell>
  );
}

export default function ResourceLibraryPage() {
  const { capabilities } = useMC();

  return capabilities.includes("workspace_resources.manage") ? (
    <ResourceLibrary />
  ) : (
    <NoAccess />
  );
}
