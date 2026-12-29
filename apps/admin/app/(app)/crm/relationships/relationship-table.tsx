"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import type { RelationshipEdge, RelationshipPage } from "@asym/database/types";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverTitle,
} from "@asym/ui/components/shadcn/popover";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { CircleHelp, Network } from "lucide-react";
import { organizationType, partyKind } from "../columns";
import { CrmEmptyValue, formatCrmDate, toCrmLabel } from "../crm-display";
import {
  crmRecordDestination,
  crmRecordHref,
  rememberRecordLinkProps,
} from "../record-destination";

const sources = {
  derived_household: [
    "Household",
    "The person is a current member of this household.",
  ],
  derived_org_contact: [
    "Contact",
    "The organization lists this person as a current contact.",
  ],
  derived_supports: [
    "From giving",
    "The giver made a gift in the last 365 days that still counts toward support, or has an active monthly gift with a scheduled next payment.",
  ],
} as const;

const policyLabels = {
  supports_policy_v1: "Support policy, version 1",
} as const;

function Source({ row }: { row: RelationshipEdge }) {
  if (row.provenance === "stored") {
    return (
      <span className="text-sm whitespace-normal text-muted-foreground">
        Recorded by staff
      </span>
    );
  }

  const [label, explanation] = sources[row.provenance];

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="sm" className="max-w-full @3xl:-ms-2.5">
            {label}
            <CircleHelp aria-hidden="true" />
            <span className="sr-only">Why this relationship?</span>
          </Button>
        }
      />
      <PopoverContent align="end">
        <PopoverTitle>Why this relationship?</PopoverTitle>
        <p className="text-sm">{explanation}</p>
        {row.policy_id ? (
          <p className="text-xs text-muted-foreground">
            {policyLabels[row.policy_id]}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function RecordName({
  record,
  donorLinks,
  workerLinks,
}: {
  record: {
    name: string;
    id: string;
    kind: RelationshipEdge["from_kind"];
    orgType: string | null;
  };
  donorLinks: RelationshipPage["donorLinks"];
  workerLinks: RelationshipPage["workerLinks"];
}) {
  const { name, id, kind, orgType } = record;

  const destination = crmRecordDestination({
    id,
    donorId: donorLinks[id] ?? null,
    workerId: workerLinks?.[id] ?? null,
  });

  const focus = crmRecordHref({ id });
  const remember = rememberRecordLinkProps(id);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0">
        <TenantLink
          className="font-medium wrap-anywhere whitespace-normal underline-offset-4 hover:underline"
          href={destination.href}
          {...remember}
        >
          {name}
        </TenantLink>
        <p className="text-xs text-muted-foreground">
          {orgType ? organizationType(orgType) : partyKind(kind)}
        </p>
      </div>
      {destination.kind === "relationships" ? null : (
        <TenantLink
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          href={focus}
          aria-label={`Show relationships for ${name}`}
          title={`Show relationships for ${name}`}
          {...remember}
        >
          <Network className="size-4" aria-hidden="true" />
        </TenantLink>
      )}
    </div>
  );
}

function roleLabel(row: RelationshipEdge, inverse: boolean) {
  const role = row.relationship_role;

  if (!role) {
    return null;
  }

  if (
    inverse &&
    row.type_key === "family" &&
    (role === "child" || role === "parent")
  ) {
    return role === "child" ? "Parent" : "Child";
  }

  return toCrmLabel(role);
}

function Line({
  row,
  page,
  chosen,
}: {
  row: RelationshipEdge;
  page: RelationshipPage;
  chosen: boolean;
}) {
  const from = {
    id: row.from_party_id,
    name: row.from_name,
    kind: row.from_kind,
    orgType: row.from_org_type,
  };

  const to = {
    id: row.to_party_id,
    name: row.to_name,
    kind: row.to_kind,
    orgType: row.to_org_type,
  };

  const inverse = page.party?.id === to.id;
  const role = roleLabel(row, inverse);
  const started = formatCrmDate(row.started_at);

  return (
    <TableRow className="@max-3xl:grid @max-3xl:grid-cols-2 @max-3xl:gap-x-2 @max-3xl:gap-y-1 @max-3xl:px-4 @max-3xl:py-3 @max-3xl:[&>td]:p-0">
      {chosen ? null : (
        <TableCell className="ps-4 @max-3xl:col-span-2">
          <RecordName
            record={from}
            donorLinks={page.donorLinks}
            workerLinks={page.workerLinks}
          />
        </TableCell>
      )}
      <TableCell
        className={chosen ? "ps-4 @max-3xl:col-span-2" : "@max-3xl:col-span-2"}
      >
        <span className="font-medium wrap-anywhere whitespace-normal">
          {inverse ? row.inverse_label : row.type_label}
        </span>
        {row.is_primary ? (
          <Badge className="ms-1" variant="secondary">
            Primary
          </Badge>
        ) : null}
        {role ? (
          <span className="block text-xs wrap-anywhere whitespace-normal text-muted-foreground">
            {role}
          </span>
        ) : null}
      </TableCell>
      <TableCell className="@max-3xl:col-span-2">
        <RecordName
          record={inverse ? from : to}
          donorLinks={page.donorLinks}
          workerLinks={page.workerLinks}
        />
      </TableCell>
      <TableCell className={started ? "@max-3xl:mt-2" : "@max-3xl:hidden"}>
        {started ? (
          <>
            <span
              aria-hidden="true"
              className="text-muted-foreground @3xl:hidden"
            >
              Since{" "}
            </span>
            {started}
          </>
        ) : (
          <CrmEmptyValue />
        )}
      </TableCell>
      <TableCell className="@max-3xl:mt-2">
        {row.ended_at ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">Ended</Badge>
            <span>{formatCrmDate(row.ended_at)}</span>
          </div>
        ) : (
          <span className="text-muted-foreground">Current</span>
        )}
      </TableCell>
      <TableCell className="pe-4 @max-3xl:col-span-2">
        <div className="flex flex-wrap items-center gap-x-1">
          <span
            aria-hidden="true"
            className="text-sm text-muted-foreground @3xl:hidden"
          >
            Source
          </span>
          <Source row={row} />
        </div>
      </TableCell>
    </TableRow>
  );
}

export function RelationshipTable({
  page,
  label,
  sort,
  dir,
}: {
  page: RelationshipPage;
  label: string;
  sort: "startedAt" | "type";
  dir: "asc" | "desc";
}) {
  const chosen = page.party !== null;
  let sinceSort: "ascending" | "descending" | undefined;

  if (sort === "startedAt") {
    sinceSort = dir === "asc" ? "ascending" : "descending";
  }

  return (
    <div className="@container overflow-hidden rounded-xl border bg-card dark:bg-background">
      <Table aria-label={label} className="@max-3xl:grid">
        <TableHeader className="@max-3xl:sr-only">
          <TableRow>
            {chosen ? null : (
              <TableHead className="w-1/5 ps-4">Record</TableHead>
            )}
            <TableHead
              className={chosen ? "ps-4" : undefined}
              aria-sort={sort === "type" ? "other" : undefined}
            >
              Relationship
            </TableHead>
            <TableHead className="w-1/5">Related record</TableHead>
            <TableHead className="w-1/8" aria-sort={sinceSort}>
              Since
            </TableHead>
            <TableHead>Until</TableHead>
            <TableHead>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-3xl:grid">
          {page.rows.map((row) => (
            <Line key={row.edge_key} row={row} page={page} chosen={chosen} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
