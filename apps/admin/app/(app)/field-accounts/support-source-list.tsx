"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";
import { tellApart } from "../accounting/fund-mapping-words";
import { isNoAccess } from "./field-accounts-api";
import { kindInWords } from "./support-source-words";

import type { SupportSourcesReading } from "./use-support-sources";
import type { SupportSource } from "@asym/api/field-accounts/support-source-answer";

function ReadProblem({
  title,
  description,
  warning = false,
}: {
  title: string;
  description: string;
  warning?: boolean;
}) {
  return (
    <Alert variant={warning ? "warning" : "destructive"}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}

export function SourcesReading({
  reading: { query, sources, showMore, ended },
  none,
  children,
}: {
  reading: SupportSourcesReading;
  none: string;
  children: ReactNode;
}) {
  return (
    <>
      {query.isPending ? (
        <div role="status">
          <span className="sr-only">Loading missionaries and funds</span>
          <Skeleton className="h-16 rounded-lg" />
        </div>
      ) : null}
      {query.isLoadingError ? (
        <ReadProblem
          title="This list couldn’t load"
          description={
            isNoAccess(query.error)
              ? "You can’t see this list any more. Ask an administrator of this organization."
              : "Check your connection, then use Refresh to try again."
          }
        />
      ) : null}
      {query.isRefetchError ? (
        <ReadProblem
          warning
          title="Couldn’t refresh this list"
          description="This is the last reading. It may be out of date."
        />
      ) : null}
      {query.data && sources.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {none}
        </p>
      ) : null}
      {sources.length > 0 ? children : null}
      {query.isFetchNextPageError ? (
        <ReadProblem
          title="More couldn’t load"
          description="Check your connection, then use Show more to try again."
        />
      ) : null}
      <p
        role="status"
        className={ended ? "text-sm text-muted-foreground" : "sr-only"}
      >
        {ended ? "That is everything." : null}
      </p>
      {query.hasNextPage ? (
        <>
          <p className="text-sm text-muted-foreground">There are more.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={query.isFetching}
            focusableWhenDisabled
            onClick={() => runDetached(showMore())}
          >
            Show more
          </Button>
        </>
      ) : null}
    </>
  );
}

export function SourceList({
  reading,
  none,
  labelledBy,
  onStop,
}: {
  reading: SupportSourcesReading;
  none: string;
  labelledBy: string;
  onStop?: (
    source: SupportSource,
    name: string,
    button: HTMLButtonElement,
  ) => void;
}) {
  const names = tellApart(reading.sources);

  return (
    <SourcesReading reading={reading} none={none}>
      <ItemGroup
        ref={reading.items}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className="gap-2"
      >
        {reading.sources.map((source) => {
          const name = names.get(source.id) ?? source.name;

          return (
            <Item key={source.id} variant="muted" size="sm" tabIndex={-1}>
              <ItemContent className="min-w-0">
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>{kindInWords(source)}</ItemDescription>
              </ItemContent>
              {onStop ? (
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Stop counting ${name}`}
                    onClick={(event) =>
                      onStop(source, name, event.currentTarget)
                    }
                  >
                    Stop counting
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
          );
        })}
      </ItemGroup>
    </SourcesReading>
  );
}
