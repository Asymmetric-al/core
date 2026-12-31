"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import { Plus, Users } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { Moment } from "../_lib/moment";
import { CreateSupportAssignmentForm } from "./create-support-assignment-form";
import {
  SUPPORT_ASSIGNMENTS_QUERY_KEY,
  isNoAccess,
  loadSupportAssignments,
} from "./field-accounts-api";
import { ReadProblem } from "./read-problem";
import { useShowMore } from "./show-more";
import { SupportPeople } from "./support-people";
import { SupportSources, UncountedSources } from "./support-sources";
import { SupportResponsibilities } from "./support-updates/responsibilities";

import type { SupportAssignment } from "@asym/api/field-accounts/answer";

const FIRST_PAGE: string | null = null;

function SupportAssignmentItem({
  item,
  open,
  canManagePeople,
  onToggle,
  canChange,
}: {
  item: SupportAssignment;
  open: boolean;
  canManagePeople: boolean;
  onToggle: () => void;
  canChange: boolean;
}) {
  const panelId = useId();

  return (
    <Item variant="outline" size="sm" tabIndex={-1}>
      <ItemContent className="min-w-0 basis-full sm:basis-0">
        <ItemTitle>{item.label}</ItemTitle>
        <p className="text-muted-foreground">{item.legalEntity.name}</p>
        {item.fieldAccounts.map(({ fieldAccountId, currency }) => (
          <p key={fieldAccountId} className="text-muted-foreground">
            Field account in {currency.toUpperCase()}
          </p>
        ))}
        <p className="text-muted-foreground">
          Created <Moment at={item.createdAt} />
        </p>
      </ItemContent>
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
      >
        <Users aria-hidden="true" />
        People & access <span className="sr-only">for {item.label}</span>
      </Button>
      {open ? (
        <SupportPeople
          id={panelId}
          supportAssignmentId={item.supportAssignmentId}
          label={item.label}
          canManage={canManagePeople}
        />
      ) : null}
      {open ? <SupportResponsibilities assignment={item} /> : null}
      <SupportSources assignment={item} canChange={canChange} />
    </Item>
  );
}

function None() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h3>No support assignments yet</h3>
        </EmptyTitle>
        <EmptyDescription>
          A support assignment names the field support your organization sets
          money aside for. Each one has its own field account.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function useSupportAssignments(items: RefObject<HTMLDivElement | null>) {
  const query = useInfiniteQuery({
    queryKey: SUPPORT_ASSIGNMENTS_QUERY_KEY,
    initialPageParam: FIRST_PAGE,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, typeof FIRST_PAGE>) =>
      loadSupportAssignments(pageParam, signal),
    getNextPageParam: (page) =>
      page.hasMore
        ? page.supportAssignments.at(-1)?.supportAssignmentId
        : undefined,
    retry: false,
  });

  const assignments =
    query.data?.pages.flatMap((page) => page.supportAssignments) ?? [];

  const showMore = useShowMore(items, assignments.length, async () => {
    const { isFetchNextPageError } = await query.fetchNextPage();

    return !isFetchNextPageError;
  });

  return { query, assignments, showMore, latest: query.data?.pages[0] };
}

export function SupportAssignments({
  canCreate,
  canManagePeople,
}: {
  canCreate: boolean;
  canManagePeople: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const { query, assignments, showMore, latest } = useSupportAssignments(items);

  if (
    isNoAccess(query.error) ||
    (latest?.legalEntities.length === 0 && assignments.length === 0)
  ) {
    return null;
  }

  const mayCreate = canCreate && Boolean(latest?.legalEntities.length);

  const close = () => {
    setCreating(false);
    requestAnimationFrame(() => opener.current?.focus());
  };

  const created = () => {
    setCreating(false);
    setNotice("Support assignment created with its field account.");
    heading.current?.focus();
  };

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={query.isPending}
      className="flex flex-col gap-4 wrap-anywhere"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          ref={heading}
          id={headingId}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight"
        >
          Support Assignments
        </h2>
        {mayCreate && !creating ? (
          <Button
            ref={opener}
            size="sm"
            onClick={() => {
              setNotice("");
              setCreating(true);
            }}
          >
            <Plus aria-hidden="true" />
            Create support assignment
          </Button>
        ) : null}
        <p role="status" className="basis-full text-sm">
          {notice}
        </p>
      </div>
      {query.isPending ? (
        <div role="status">
          <span className="sr-only">Loading Support Assignments</span>
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : null}
      {query.isLoadingError ? (
        <ReadProblem
          title="The list couldn’t load"
          description="Check your connection, then use Refresh to try again."
        />
      ) : null}
      {query.isRefetchError ? (
        <ReadProblem
          warning
          title="Couldn’t refresh the list"
          description="This is the last reading. It may be out of date."
        />
      ) : null}
      {mayCreate && creating && latest ? (
        <CreateSupportAssignmentForm
          legalEntities={latest.legalEntities}
          onCreated={created}
          onCancel={close}
        />
      ) : null}
      {latest && assignments.length === 0 && !creating ? <None /> : null}
      {assignments.length > 0 ? (
        <ItemGroup ref={items} aria-labelledby={headingId} className="gap-2">
          {assignments.map((item) => (
            <SupportAssignmentItem
              key={item.supportAssignmentId}
              item={item}
              open={openId === item.supportAssignmentId}
              canManagePeople={canManagePeople}
              onToggle={() =>
                setOpenId((current) =>
                  current === item.supportAssignmentId
                    ? null
                    : item.supportAssignmentId,
                )
              }
              canChange={canCreate}
            />
          ))}
        </ItemGroup>
      ) : null}
      {query.isFetchNextPageError ? (
        <ReadProblem
          title="More couldn’t load"
          description="Check your connection, then use Show more to try again."
        />
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
      {latest && assignments.length > 0 ? (
        <UncountedSources legalEntities={latest.legalEntities} />
      ) : null}
      {latest ? (
        <p role="status" className="text-sm text-muted-foreground">
          Checked <Moment at={latest.observedAt} />
        </p>
      ) : null}
    </section>
  );
}
