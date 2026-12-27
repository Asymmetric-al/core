"use client";

import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { ResourceSummary } from "@asym/missionary/components/resource-content";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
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
import { ChevronRight, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { addressOf, takeOpened } from "@/components/resource-library-data";
import type { LibraryPlace } from "@/components/resource-library-data";

import type { OfferedResourcesAnswer } from "@asym/api/resource-library/answer";

const PAGE = "/resources";

function Finder({
  place,
  categories,
}: {
  place: LibraryPlace;
  categories: readonly string[];
}) {
  const router = useTenantRouter();
  const { q, category } = place;
  const [address, setAddress] = useState(q);
  const [words, setWords] = useState(q);

  if (address !== q) {
    setAddress(q);
    setWords(q);
  }

  return (
    <div className="flex flex-col gap-4">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          router.push(addressOf(PAGE, { q: words.trim(), category }));
        }}
      >
        <Input
          type="search"
          aria-label="Search resources"
          placeholder="Search resources"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          maxLength={120}
        />
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          Search
        </Button>
      </form>
      {categories.length > 0 ? (
        <nav aria-label="Categories" className="flex flex-wrap gap-2">
          {["", ...categories].map((name) => {
            const chosen = name.toLowerCase() === category.toLowerCase();

            return (
              <ButtonLink
                key={name}
                size="multiline"
                variant={chosen ? "secondary" : "ghost"}
                aria-current={chosen ? "true" : undefined}
                render={<Link href={addressOf(PAGE, { q, category: name })} />}
              >
                {name || "All"}
              </ButtonLink>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}

function countOf(total: number, narrowed: boolean) {
  const noun = total === 1 ? "resource" : "resources";

  return narrowed ? `${total} ${noun} found` : `${total} ${noun}`;
}

function NothingToList({ total }: { total: number }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          {total > 0 ? "Nothing more on this page" : "Nothing found"}
        </EmptyTitle>
        <EmptyDescription>
          {total > 0
            ? "What your organization offers has changed since you opened it."
            : "No resource matches what you chose. Try another word."}
        </EmptyDescription>
      </EmptyHeader>
      {total > 0 ? null : (
        <EmptyContent>
          <ButtonLink
            variant="outline"
            size="multiline"
            render={<Link href={PAGE} />}
          >
            Show everything
          </ButtonLink>
        </EmptyContent>
      )}
    </Empty>
  );
}

function Results({
  place,
  found,
  readAt,
}: {
  place: LibraryPlace;
  found: OfferedResourcesAnswer;
  readAt: number;
}) {
  const list = useRef<HTMLUListElement>(null);
  const { resources, total, next } = found;

  useEffect(() => {
    const opened = takeOpened(readAt);

    const links =
      list.current?.querySelectorAll<HTMLElement>("[data-resource]") ?? [];

    [...links].find((link) => link.dataset.resource === opened)?.focus();
  }, [readAt]);

  return (
    <>
      {resources.length > 0 ? (
        <ul ref={list} className="flex flex-col gap-3">
          {resources.map((resource) => (
            <li key={resource.id} className="wrap-anywhere">
              <Item
                variant="outline"
                render={
                  <Link
                    data-resource={resource.id}
                    href={addressOf(`${PAGE}/library/${resource.id}`, place)}
                  />
                }
              >
                <ItemContent>
                  <ItemTitle>{resource.title}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    <ResourceSummary resource={resource} />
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
        <NothingToList total={total} />
      )}
      {place.after || next ? (
        <nav aria-label="Pages" className="flex flex-wrap gap-2">
          {place.after ? (
            <ButtonLink
              variant="outline"
              size="multiline"
              render={<Link href={addressOf(PAGE, { ...place, after: "" })} />}
            >
              Back to the first page
            </ButtonLink>
          ) : null}
          {next ? (
            <ButtonLink
              variant="outline"
              size="multiline"
              render={
                <Link href={addressOf(PAGE, { ...place, after: next })} />
              }
            >
              Next page
            </ButtonLink>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

export function LibrarySection({
  place,
  found,
  readAt,
  loading,
}: {
  place: LibraryPlace;
  found: OfferedResourcesAnswer;
  readAt: number;
  loading: boolean;
}) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex max-w-2xl flex-col gap-4"
    >
      <h2 id={headingId} className="text-lg font-semibold tracking-tight">
        Library
      </h2>
      <Finder place={place} categories={found.categories} />
      <p role="status" className="min-h-5 text-sm text-muted-foreground">
        {loading
          ? null
          : countOf(found.total, Boolean(place.q || place.category))}
      </p>
      {loading ? (
        <Skeleton aria-busy="true" className="h-40 rounded-lg" />
      ) : (
        <Results
          key={JSON.stringify(place)}
          place={place}
          found={found}
          readAt={readAt}
        />
      )}
    </section>
  );
}
