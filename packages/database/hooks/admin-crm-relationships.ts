"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import * as React from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import { readLoadFailure, useListLoadOptions } from "../load-failure";

import { useShownListKey } from "./use-shown-list-key";

import type {
  CrmRelationshipRow,
  CrmRelationshipReport,
  CrmRelationshipDomain,
  CrmRelationshipSortField,
} from "@asym/database/types";
import type { SortingState } from "@tanstack/react-table";

const domainSchema = z.enum([
  "people",
  "unknown",
  "churches",
  "organizations",
  "households",
  "pledges",
]);

const relationshipSchema = z.looseObject({
  id: z.string(),
  recordKind: z.enum([
    "person",
    "unknown",
    "missionary",
    "church",
    "organization",
    "household",
    "commitment",
  ]),
  recordId: z.string(),
  donorId: z.string().nullable(),
  domain: domainSchema,
  displayName: z.string(),
  secondaryLabel: z.string().nullable(),
  relationshipKind: z.string(),
  status: z.string().nullable(),
  location: z.string().nullable(),
  sourceSystem: z.enum(["Asym CRM", "Asym finance summary"]),
  authorityScope: z.enum(["crm_relationship", "finance_summary"]),
  authorityLabel: z.string(),
  memberCount: z.number().nullable(),
  commitmentAmountCents: z.number().nullable(),
  commitmentCurrency: z.string().nullable(),
  commitmentFrequency: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  primaryContactName: z.string().nullable(),
  tenantId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  dedupeKey: z.string().nullable(),
}) satisfies z.ZodType<CrmRelationshipRow>;

const summarySchema = z.looseObject({
  generatedAt: z.string().optional(),
  sourceSystems: z.looseObject({
    auth: z.string(),
    crm: z.string(),
    finance: z.string(),
    care: z.string(),
  }),
  totalRows: z.number(),
  domainCounts: z.looseObject({
    people: z.number(),
    unknown: z.number().optional(),
    churches: z.number(),
    organizations: z.number(),
    households: z.number(),
    pledges: z.number(),
  }),
  activeCommitments: z.looseObject({
    pledgeCount: z.number(),
    monthlyByCurrency: z.array(
      z.looseObject({
        currency: z.string(),
        monthlyCents: z.number(),
        pledgeCount: z.number(),
      }),
    ),
    unknownFrequencyCount: z.number(),
  }),
  householdCount: z.number(),
  duplicateCompanyCandidates: z.number(),
  duplicatePersonCandidates: z.number(),
}) satisfies z.ZodType<CrmRelationshipReport>;

const relationshipsSchema = z.array(relationshipSchema);

const pageSchema = z.looseObject({
  mode: z.enum(["local", "live"]),
  configured: z.boolean(),
  missing: z.array(z.string()),
  rows: z.array(relationshipSchema.partial().required({ id: true })),
  nextCursor: z.string().nullish(),
  hasMore: z.boolean().optional(),
  totalCount: z.number().optional(),
  limit: z.number().optional(),
  sort: z
    .looseObject({
      field: z.enum([
        "updatedAt",
        "createdAt",
        "displayName",
        "domain",
        "status",
        "lastActivityAt",
        "commitmentAmountCents",
      ]),
      direction: z.enum(["asc", "desc"]),
    })
    .optional(),
  filters: z
    .looseObject({
      search: z.string().nullable(),
      domains: z.array(domainSchema),
    })
    .optional(),
  report: summarySchema.partial().required({ totalRows: true }).nullable(),
  rollback: z.looseObject({ existingCrmPath: z.literal("/crm") }).optional(),
});

const CRM_RELATIONSHIPS_QUERY_KEY = ["admin", "crm", "relationships"] as const;

export const CRM_RELATIONSHIP_DOMAIN_OPTIONS = [
  { label: "People", value: "people" },
  { label: "Organizations", value: "organizations" },
  { label: "Churches", value: "churches" },
  { label: "Not known", value: "unknown" },
  { label: "Households", value: "households" },
  { label: "Commitments", value: "pledges" },
] as const satisfies readonly {
  label: string;
  value: CrmRelationshipDomain;
}[];

function useDebouncedValue<T>(value: T, delayMs: number) {
  const [debouncedValue, setDebouncedValue] = React.useState(value);

  React.useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedValue(value);
    }, delayMs);

    return () => window.clearTimeout(timeoutId);
  }, [delayMs, value]);

  return debouncedValue;
}

type CrmRelationshipSortOrder = {
  dir: "asc" | "desc";
  sort: CrmRelationshipSortField;
};

function mapSortField(sorting: SortingState): CrmRelationshipSortOrder {
  const primary = sorting[0];

  if (!primary) {
    return { dir: "desc", sort: "updatedAt" };
  }

  switch (primary.id) {
    case "displayName": {
      return { dir: primary.desc ? "desc" : "asc", sort: "displayName" };
    }

    case "domain": {
      return { dir: primary.desc ? "desc" : "asc", sort: "domain" };
    }

    case "status": {
      return { dir: primary.desc ? "desc" : "asc", sort: "status" };
    }

    case "lastActivityAt": {
      return { dir: primary.desc ? "desc" : "asc", sort: "lastActivityAt" };
    }

    case "commitmentAmountCents": {
      return {
        dir: primary.desc ? "desc" : "asc",
        sort: "commitmentAmountCents",
      };
    }

    default: {
      return { dir: primary.desc ? "desc" : "asc", sort: "updatedAt" };
    }
  }
}

function buildRelationshipsSearchParams({
  after,
  domains,
  search,
  sorting,
}: {
  after: string | null;
  domains: CrmRelationshipDomain[];
  search: string;
  sorting: SortingState;
}) {
  const searchParams = new URLSearchParams();
  const sort = mapSortField(sorting);

  searchParams.set("limit", "50");

  if (after) {
    searchParams.set("after", after);
  }

  searchParams.set("sort", sort.sort);
  searchParams.set("dir", sort.dir);

  if (search.trim()) {
    searchParams.set("q", search.trim());
  }

  for (const domain of domains) {
    searchParams.append("domain", domain);
  }

  return searchParams;
}

async function fetchCrmRelationships({
  after,
  domains,
  search,
  signal,
  sorting,
}: {
  after: string | null;
  domains: CrmRelationshipDomain[];
  search: string;
  signal: AbortSignal;
  sorting: SortingState;
}) {
  const searchParams = buildRelationshipsSearchParams({
    after,
    domains,
    search,
    sorting,
  });

  const response = await ownApiFetch(
    `/api/admin/crm/relationships?${searchParams}`,
    {
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
      },
      signal,
    },
  );

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load CRM relationships (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return pageSchema.parse(await response.json());
}

const NO_RELATIONSHIPS: CrmRelationshipRow[] = [];

export function useAdminCrmRelationshipsGrid() {
  const [search, setSearch] = React.useState("");
  const [domains, setDomains] = React.useState<CrmRelationshipDomain[]>([]);

  // Newest activity first; Updated stays one click away in View.
  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "lastActivityAt", desc: true },
  ]);

  const debouncedSearch = useDebouncedValue(search, 250);

  // Toggling appends/removes domains, so the raw array's order depends on the
  // toggle sequence. Normalize the key to a sorted serialization so equivalent
  // selections (e.g. people+churches vs churches+people) share one cache entry.
  const selectedDomains = React.useMemo(() => [...domains].sort(), [domains]);

  const queryKey = [
    ...CRM_RELATIONSHIPS_QUERY_KEY,
    { domains: selectedDomains, search: debouncedSearch, sorting },
  ];

  // Pages follow the API's cursor so the grid can continue past the first
  // 50 relationships ("Load more"); the report covers all rows on every page.
  const relationshipsQuery = useInfiniteQuery({
    ...useListLoadOptions(CRM_RELATIONSHIPS_QUERY_KEY),
    queryKey,
    queryFn: ({
      signal,
      pageParam,
    }: QueryFunctionContext<QueryKey, string | null>) =>
      fetchCrmRelationships({
        domains: selectedDomains,
        after: pageParam,
        search: debouncedSearch,
        signal,
        sorting,
      }),
    initialPageParam: null,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    gcTime: 5 * 60 * 1000,
    placeholderData: (previousData) => previousData,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  const toggleDomain = React.useCallback((domain: CrmRelationshipDomain) => {
    setDomains((current) =>
      current.includes(domain)
        ? current.filter((value) => value !== domain)
        : [...current, domain],
    );
  }, []);

  const clearDomains = React.useCallback(() => setDomains([]), []);

  const listKey = useShownListKey(
    queryKey,
    relationshipsQuery.isPlaceholderData,
  );

  const firstPage = relationshipsQuery.data?.pages[0];

  const grid = React.useMemo(() => {
    const relationships = (relationshipsQuery.data?.pages ?? []).flatMap(
      (page) => page.rows,
    );

    const complete = relationshipsSchema.safeParse(relationships);

    return complete.success
      ? { relationships: complete.data, hasIncompleteRows: false as const }
      : { relationships, hasIncompleteRows: true as const };
  }, [relationshipsQuery.data]);

  const failure = readLoadFailure(relationshipsQuery.error, {
    hasRows: grid.relationships.length > 0,
  });

  const shownGrid = failure.blocking
    ? { relationships: NO_RELATIONSHIPS, hasIncompleteRows: false as const }
    : grid;

  const { fetchNextPage, hasNextPage, isFetchingNextPage } = relationshipsQuery;

  const isUpdating =
    relationshipsQuery.isPlaceholderData || search !== debouncedSearch;

  const loadMore = React.useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isUpdating) {
      runDetached(fetchNextPage());
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isUpdating]);

  return {
    clearDomains,
    configured: firstPage?.configured ?? true,
    domains,
    dataUpdatedAt: relationshipsQuery.dataUpdatedAt,
    hasMore: hasNextPage,
    isFetchingMore: isFetchingNextPage,
    isLoading: relationshipsQuery.isPending,
    isUpdating,
    listKey,
    loadMore,
    missing: firstPage?.missing ?? [],
    mode: firstPage?.mode ?? "local",
    onDomainToggle: toggleDomain,
    onRefresh: relationshipsQuery.refetch,
    onSearchChange: setSearch,
    onRetry: relationshipsQuery.isFetchNextPageError
      ? loadMore
      : () => runDetached(relationshipsQuery.refetch()),
    onSortingChange: setSorting,
    ...shownGrid,
    refreshError: failure.retained,
    report: failure.blocking ? null : (firstPage?.report ?? null),
    rollback: firstPage?.rollback,
    search,
    sorting,
    tableError: failure.blocking,
    totalCount: failure.blocking
      ? null
      : (relationshipsQuery.data?.pages.at(-1)?.totalCount ?? null),
  };
}
