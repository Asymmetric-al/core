"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import { useCrmRelationshipEdges } from "@asym/database/hooks";
import { relationshipFilterLabels } from "@asym/database/types";
import type { RelationshipPage } from "@asym/database/types";
import { DataGridSearch } from "@asym/ui/components/data-grid-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { ArrowLeft, ArrowRight, Network } from "lucide-react";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { runDetached } from "../../_lib/route-guards";
import { organizationType, partyKind } from "../columns";
import {
  crmPanelError,
  formatCrmDate,
  isCrmPermissionError,
  toCrmLabel,
} from "../crm-display";
import { limitSearch } from "../list-address";
import { crmRecordHref, rememberRecordLinkProps } from "../record-destination";
import { RelationshipsSkeleton } from "./relationship-loading";
import { RelationshipTable } from "./relationship-table";

export const relationshipAddress = {
  party: parseAsString,
  q: parseAsString,
  type: parseAsString,
  state: parseAsStringLiteral(["current", "all"]).withDefault("current"),
  sort: parseAsStringLiteral(["startedAt", "type"]).withDefault("startedAt"),
  dir: parseAsStringLiteral(["asc", "desc"]).withDefault("asc"),
  after: parseAsString,
};

const sortOptions = {
  "startedAt:asc": "Since, oldest first",
  "startedAt:desc": "Since, newest first",
  "type:asc": "By type",
  "type:desc": "By type, reversed",
};

function roleBadgeText(
  role: NonNullable<RelationshipPage["party"]>["roles"][number],
) {
  const label = toCrmLabel(role.role_key);

  if (role.until) {
    const until = formatCrmDate(role.until);

    return until ? `${label} until ${until}` : label;
  }

  if (role.since) {
    const since = formatCrmDate(role.since);

    return since ? `${label} since ${since}` : label;
  }

  return label;
}

function emptyCopy({
  hasFilter,
  onlyAfter,
  state,
  party,
  giving,
}: {
  hasFilter: boolean;
  onlyAfter: boolean;
  state: "current" | "all";
  party: string | null;
  giving: boolean;
}) {
  if (hasFilter) {
    return {
      title: "No relationships match",
      description: "Try another name or relationship type.",
      canClear: true,
    };
  }

  if (onlyAfter) {
    return {
      title: "No more relationships",
      description: "This page of the list is empty now.",
      canClear: false,
    };
  }

  if (state === "current") {
    return {
      title: "No current relationships",
      description: party
        ? 'Turn on "Show ended" to include past relationships.'
        : "Relationships come from staff records, household memberships and organization contacts.",
      canClear: false,
    };
  }

  return {
    title: "No relationships yet",
    description: giving
      ? "Relationships come from staff records, household memberships, organization contacts and giving."
      : "Relationships come from staff records, household memberships and organization contacts.",
    canClear: false,
  };
}

function Choice({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: Record<string, string>;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <Select
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next) {
          change(next);
        }
      }}
    >
      <SelectTrigger aria-label={label} className="max-w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent key={value}>
        {Object.entries(options).map(([key, title]) => (
          <SelectItem key={key} value={key}>
            {title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RecordHeader({
  party,
  supportsIncluded,
}: Pick<RelationshipPage, "party" | "supportsIncluded">) {
  if (!party) {
    return (
      <p className="text-sm text-muted-foreground">
        Giving support is shown for one record at a time. Choose a person,
        household or organization.
      </p>
    );
  }

  return (
    <section
      aria-label="Selected record"
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xl font-semibold wrap-anywhere">
            {party.displayName}
          </h2>
          <span className="text-sm text-muted-foreground">
            {partyKind(party.kind)}
            {party.orgType ? ` · ${organizationType(party.orgType)}` : null}
          </span>
          {party.lifecycleStatus === "active" ? null : (
            <Badge variant="secondary">
              {toCrmLabel(party.lifecycleStatus)}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 empty:hidden">
          {party.roles.map((role) => (
            <Badge
              key={`${role.role_key}:${role.provenance}`}
              variant="outline"
              className="max-w-full"
            >
              <span className="whitespace-normal">{roleBadgeText(role)}</span>
            </Badge>
          ))}
        </div>
        {supportsIncluded ? null : (
          <p className="text-sm text-muted-foreground">
            Giving support is not shown with your current access.
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {party.donorId ? (
          <TenantLink
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={crmRecordHref({ id: party.id, donorId: party.donorId })}
            {...rememberRecordLinkProps(party.id)}
          >
            Donor record
          </TenantLink>
        ) : null}
        {party.workerId ? (
          <TenantLink
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={crmRecordHref({ id: party.id, workerId: party.workerId })}
            {...rememberRecordLinkProps(party.id)}
          >
            Worker page
          </TenantLink>
        ) : null}
      </div>
    </section>
  );
}

function GraphError({
  error,
  status,
  onRetry,
  onReset,
}: {
  error: Error;
  status: number | undefined;
  onRetry: () => void;
  onReset: () => void;
}) {
  if (status === 404) {
    return (
      <Alert role="alert">
        <AlertTitle>Record not found</AlertTitle>
        <AlertDescription>
          This record doesn&apos;t exist or isn&apos;t available to you.
        </AlertDescription>
      </Alert>
    );
  }

  if (status === 400) {
    return (
      <Alert role="alert">
        <AlertTitle>Couldn&apos;t load relationships</AlertTitle>
        <AlertDescription>
          The link to this list is out of date or incomplete.
        </AlertDescription>
        <div className="col-start-2 mt-2">
          <Button variant="outline" size="sm" onClick={onReset}>
            Reset list
          </Button>
        </div>
      </Alert>
    );
  }

  const panel = crmPanelError(error, { resource: "relationships", onRetry });

  if (!panel) {
    return null;
  }

  return (
    <Alert role="alert">
      <AlertTitle>{panel.title}</AlertTitle>
      <AlertDescription>{panel.message}</AlertDescription>
      {panel.onRetry ? (
        <div className="col-start-2 mt-2">
          <Button variant="outline" size="sm" onClick={panel.onRetry}>
            Retry
          </Button>
        </div>
      ) : null}
    </Alert>
  );
}

export default function Graph() {
  const [filters, write] = useQueryStates(relationshipAddress, {
    history: "push",
  });

  const [pickedTypes, setPickedTypes] = useState(
    () => new Map<string, string>(),
  );

  const { party, q, type, state, sort, dir, after } = filters;
  const params = new URLSearchParams({ state, sort, dir });

  for (const [name, value] of Object.entries({ party, q, type, after })) {
    if (value !== null) {
      params.set(name, value);
    }
  }

  const { page, error, status, retry } = useCrmRelationshipEdges(
    params.toString(),
  );

  const regionRef = useRef<HTMLDivElement>(null);
  const previousParty = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (previousParty.current === undefined) {
      previousParty.current = party;

      return;
    }

    if (previousParty.current !== party) {
      previousParty.current = party;
      regionRef.current?.focus();
    }
  }, [party]);

  function focusRegion(scrollToTop = false) {
    regionRef.current?.focus({ preventScroll: scrollToTop });

    if (scrollToTop) {
      regionRef.current?.scrollIntoView?.({ block: "start" });
    }
  }

  const loading = !page && !error;
  const giving = Boolean(party && page?.supportsIncluded);
  const hasFilter = Boolean(q || type);
  const onlyAfter = !hasFilter && Boolean(after);
  const hideToolbar = status === 404 || isCrmPermissionError(error);

  const rows =
    page?.rows.filter(
      (row) => giving || row.provenance !== "derived_supports",
    ) ?? [];

  const options = new Map(
    Object.entries({ all: "All types", ...relationshipFilterLabels }),
  );

  if (giving || type === "supports") {
    options.set("supports", "Giving support");
  }

  for (const row of rows) {
    if (!options.has(row.type_key)) {
      options.set(row.type_key, row.type_label);
    }
  }

  if (type && !options.has(type)) {
    options.set(
      type,
      loading ? (pickedTypes.get(type) ?? "Loading type…") : "Unknown type",
    );
  }

  const empty = emptyCopy({ hasFilter, onlyAfter, state, party, giving });

  const regionLabel = page?.party
    ? `Relationships of ${page.party.displayName}`
    : "Relationships";

  let statusText = "";

  if (loading) {
    statusText = "Loading relationships…";
  } else if (page) {
    if (rows.length === 0) {
      statusText = empty.title;
    } else {
      const noun = rows.length === 1 ? "relationship" : "relationships";
      statusText =
        after || page.nextCursor
          ? `${rows.length} ${noun} on this page`
          : `${rows.length} ${noun}`;
    }
  }

  function clear() {
    focusRegion();
    runDetached(write({ q: null, type: null, after: null }));
  }

  function reset() {
    focusRegion();

    const keptParty =
      party !== null && z.guid().safeParse(party).success ? party : null;

    runDetached(
      write({
        party: keptParty,
        q: null,
        type: null,
        state: null,
        sort: null,
        dir: null,
        after: null,
      }),
    );
  }

  function retryLoad() {
    focusRegion();
    runDetached(retry());
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {party === null ? null : (
        <TenantLink
          href="/crm/relationships"
          className="inline-flex w-fit items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          All relationships
        </TenantLink>
      )}
      {page ? (
        <RecordHeader
          party={page.party}
          supportsIncluded={page.supportsIncluded}
        />
      ) : null}
      {hideToolbar ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <DataGridSearch
            key={party}
            value={q ?? ""}
            label="Search relationship names"
            placeholder="Search names…"
            className="w-full sm:w-64"
            normalizeInput={limitSearch}
            debounceMs={250}
            onValueChange={(value) =>
              runDetached(
                write(
                  { q: value || null, after: null },
                  { history: "replace" },
                ),
              )
            }
          />
          <Choice
            label="Relationship type"
            value={type ?? "all"}
            options={Object.fromEntries(options)}
            change={(value) => {
              const label = options.get(value);

              if (label) {
                setPickedTypes((previous) =>
                  new Map(previous).set(value, label),
                );
              }

              runDetached(
                write({ type: value === "all" ? null : value, after: null }),
              );
            }}
          />
          <Choice
            label="Sort relationships"
            value={`${sort}:${dir}`}
            options={sortOptions}
            change={(value) =>
              runDetached(
                write({
                  sort: value.startsWith("type:") ? "type" : "startedAt",
                  dir: value.endsWith(":desc") ? "desc" : "asc",
                  after: null,
                }),
              )
            }
          />
          <label
            htmlFor="show-ended"
            className="inline-flex min-h-10 cursor-pointer items-center gap-2 px-1 text-sm font-medium"
          >
            <Switch
              id="show-ended"
              checked={state === "all"}
              onCheckedChange={(checked) =>
                runDetached(
                  write({ state: checked ? "all" : null, after: null }),
                )
              }
            />
            Show ended
          </label>
        </div>
      )}
      <p role="status" className="sr-only">
        {statusText}
      </p>
      <div
        ref={regionRef}
        role="region"
        aria-label={regionLabel}
        aria-busy={loading || undefined}
        tabIndex={-1}
        className="flex min-w-0 scroll-mt-12 flex-col gap-4 outline-none"
      >
        {error ? (
          <GraphError
            error={error}
            status={status}
            onRetry={retryLoad}
            onReset={reset}
          />
        ) : null}
        {loading ? <RelationshipsSkeleton decorative /> : null}
        {page && rows.length > 0 ? (
          <RelationshipTable
            page={{ ...page, rows }}
            label={regionLabel}
            sort={sort}
            dir={dir}
          />
        ) : null}
        {page && rows.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Network aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{empty.title}</EmptyTitle>
              <EmptyDescription>{empty.description}</EmptyDescription>
            </EmptyHeader>
            {empty.canClear ? (
              <Button variant="outline" onClick={clear}>
                Clear filters
              </Button>
            ) : null}
          </Empty>
        ) : null}
        {page && (after || page.nextCursor) ? (
          <nav
            aria-label="Relationship pages"
            className="flex flex-wrap justify-end gap-2"
          >
            {after ? (
              <Button
                variant="outline"
                onClick={() => {
                  focusRegion(true);
                  runDetached(write({ after: null }));
                }}
              >
                First page
              </Button>
            ) : null}
            {page.nextCursor ? (
              <Button
                variant="outline"
                onClick={() => {
                  focusRegion(true);
                  runDetached(write({ after: page.nextCursor }));
                }}
              >
                Next page
                <ArrowRight aria-hidden="true" />
              </Button>
            ) : null}
          </nav>
        ) : null}
      </div>
    </div>
  );
}
