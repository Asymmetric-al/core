"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import { useCrmRelationshipEdges } from "@asym/database/hooks";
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
import { workersHref } from "@/features/mission-control/workers/worker-view";
import { runDetached } from "../../_lib/route-guards";
import { organizationType, partyKind } from "../columns";
import {
  formatCrmDate,
  toCrmLabel,
  isCrmPermissionError,
} from "../crm-display";
import { limitSearch } from "../list-address";
import { RelationshipLoading } from "./relationship-loading";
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

const typeOptions = {
  all: "All types",
  board_member: "Board membership",
  church_membership: "Church membership",
  org_contact: "Organization contact",
  family: "Family",
  household_member: "Household membership",
  reports_to: "Reporting line",
  sending_church: "Sending church",
  staff_assignment: "Staff assignment",
  volunteer: "Volunteer",
};

const sortOptions = {
  "startedAt:asc": "Since, oldest first",
  "startedAt:desc": "Since, newest first",
  "type:asc": "Type, A to Z",
  "type:desc": "Type, Z to A",
};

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
      <SelectContent>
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
              key={role.role_key}
              variant="outline"
              className="whitespace-normal"
            >
              {toCrmLabel(role.role_key)}
              {role.since ? ` since ${formatCrmDate(role.since)}` : ""}
              {role.until ? ` until ${formatCrmDate(role.until)}` : ""}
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
            href={`/crm?donor=${party.donorId}`}
          >
            Donor record
          </TenantLink>
        ) : null}
        {party.workerId ? (
          <TenantLink
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={workersHref("all", party.workerId)}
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
  retry,
  status,
  reset,
}: Pick<ReturnType<typeof useCrmRelationshipEdges>, "retry" | "status"> & {
  error: Error;
  reset: () => void;
}) {
  const denied = isCrmPermissionError(error);
  const missing = status === 404;
  const invalid = status === 400;
  const failure = denied ? "Access required" : "Couldn’t load relationships";

  return (
    <Alert role="alert">
      <AlertTitle>{missing ? "Record not found" : failure}</AlertTitle>
      <AlertDescription>
        {denied ? "Sign in with CRM access to view relationships." : null}
        {invalid ? (
          <Button variant="outline" onClick={reset}>
            Reset list
          </Button>
        ) : null}
        {missing || denied || invalid ? null : (
          <Button variant="outline" onClick={() => runDetached(retry())}>
            Retry
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export default function Graph() {
  const [filters, write] = useQueryStates(relationshipAddress, {
    history: "push",
  });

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

  const giving = !!party && page?.supportsIncluded;
  const filtered = !!(q || type || after);

  const rows =
    page?.rows.filter(
      (row) => giving || row.provenance !== "derived_supports",
    ) ?? [];

  const options = Object.fromEntries(Object.entries(typeOptions));

  if (giving) {
    options.supports = "Giving support";
  }

  for (const row of rows) {
    if (!Object.hasOwn(options, row.type_key)) {
      options[row.type_key] = row.type_label;
    }
  }

  if (type && !Object.hasOwn(options, type)) {
    options[type] = toCrmLabel(type);
  }

  function clear() {
    runDetached(write({ q: null, type: null, after: null }));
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
              write({ q: value || null, after: null }, { history: "replace" }),
            )
          }
        />
        <Choice
          label="Relationship type"
          value={type ?? "all"}
          options={options}
          change={(value) =>
            runDetached(
              write({ type: value === "all" ? null : value, after: null }),
            )
          }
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
              runDetached(write({ state: checked ? "all" : null, after: null }))
            }
          />
          Show ended
        </label>
      </div>
      {error ? (
        <GraphError
          error={error}
          status={status}
          retry={retry}
          reset={() => runDetached(write(null))}
        />
      ) : null}
      {page || error ? null : <RelationshipLoading />}
      {page && rows.length > 0 ? (
        <RelationshipTable page={{ ...page, rows }} />
      ) : null}
      {page && rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Network aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              {filtered ? "No relationships match" : "No relationships yet"}
            </EmptyTitle>
            <EmptyDescription>
              {filtered
                ? "Try another name or relationship type."
                : "Relationships come from staff records, household memberships and organization contacts."}
            </EmptyDescription>
          </EmptyHeader>
          {filtered ? (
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
              onClick={() => runDetached(write({ after: null }))}
            >
              First page
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button
              variant="outline"
              onClick={() => runDetached(write({ after: page.nextCursor }))}
            >
              Next page
              <ArrowRight aria-hidden="true" />
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
