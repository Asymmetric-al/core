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
import { formatCrmDate, toCrmLabel } from "../crm-display";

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

function Source({ row }: { row: RelationshipEdge }) {
  if (row.provenance === "stored") {
    return (
      <span className="text-sm text-muted-foreground">Recorded by staff</span>
    );
  }

  const [label, explanation] = sources[row.provenance];

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="h-auto max-w-full justify-start px-1 py-2 whitespace-normal"
          />
        }
      >
        {label}
        <CircleHelp aria-hidden="true" />
        <span className="sr-only">Why this relationship?</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-w-[calc(100vw-2rem)]">
        <PopoverTitle>Why this relationship?</PopoverTitle>
        <p className="text-sm">{explanation}</p>
        {row.policy_id ? (
          <p className="text-xs text-muted-foreground">
            Policy {row.policy_id}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function RecordName({
  record,
  links,
  selected,
}: {
  record: {
    name: string;
    id: string;
    kind: RelationshipEdge["from_kind"];
    orgType: string | null;
  };
  links: RelationshipPage["donorLinks"];
  selected: boolean;
}) {
  const { name, id, kind, orgType } = record;
  const donorId = links[id];
  const focus = `/crm/relationships?party=${id}`;

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0">
        <TenantLink
          className="font-medium wrap-anywhere underline-offset-4 hover:underline"
          href={donorId ? `/crm?donor=${donorId}` : focus}
        >
          {name}
        </TenantLink>
        <p className="text-xs text-muted-foreground">
          {orgType ? organizationType(orgType) : partyKind(kind)}
        </p>
      </div>
      {donorId && !selected ? (
        <TenantLink
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          href={focus}
          aria-label={`Show relationships for ${name}`}
          title={`Show relationships for ${name}`}
        >
          <Network className="size-4" aria-hidden="true" />
        </TenantLink>
      ) : null}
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
}: {
  row: RelationshipEdge;
  page: RelationshipPage;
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

  return (
    <TableRow className="@max-3xl:grid @max-3xl:grid-cols-2 @max-3xl:gap-x-2 @max-3xl:gap-y-1 @max-3xl:px-4 @max-3xl:py-3 [&>td]:whitespace-normal @max-3xl:[&>td]:p-0">
      <TableCell className="ps-4 @max-3xl:col-span-2">
        <RecordName
          record={inverse ? to : from}
          links={page.donorLinks}
          selected={!!page.party}
        />
      </TableCell>
      <TableCell className="wrap-anywhere @max-3xl:col-span-2">
        <span className="font-medium">
          {inverse ? row.inverse_label : row.type_label}
        </span>
        {row.is_primary ? <Badge variant="secondary">Primary</Badge> : null}
        {role ? (
          <span className="block text-xs text-muted-foreground">{role}</span>
        ) : null}
      </TableCell>
      <TableCell className="@max-3xl:col-span-2">
        <RecordName
          record={inverse ? from : to}
          links={page.donorLinks}
          selected={false}
        />
      </TableCell>
      <TableCell className="tabular-nums @max-3xl:mt-2">
        <span className="text-muted-foreground @3xl:hidden">Since </span>
        {formatCrmDate(row.started_at) ?? "—"}
      </TableCell>
      <TableCell className="tabular-nums @max-3xl:mt-2">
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
        <Source row={row} />
      </TableCell>
    </TableRow>
  );
}

export function RelationshipTable({ page }: { page: RelationshipPage }) {
  return (
    <div className="@container overflow-hidden rounded-xl border bg-card">
      <Table aria-label="Relationships" className="table-fixed">
        <TableHeader className="bg-muted/50 @max-3xl:sr-only">
          <TableRow>
            <TableHead className="w-1/5 ps-4">Record</TableHead>
            <TableHead>Relationship</TableHead>
            <TableHead className="w-1/5">Related record</TableHead>
            <TableHead className="w-[13%]">Since</TableHead>
            <TableHead>Until</TableHead>
            <TableHead>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-3xl:block">
          {page.rows.map((row) => (
            <Line key={row.edge_key} row={row} page={page} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
