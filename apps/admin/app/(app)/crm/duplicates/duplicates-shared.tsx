import type {
  DuplicateAddress,
  DuplicateConfidence,
  DuplicateOrigin,
} from "@asym/database/types";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { parseAsStringLiteral } from "nuqs";
import type { ComponentProps } from "react";

export const CONFIDENCE_PARAM_VALUES = [
  "all",
  "high",
  "possible",
  "low",
] as const;

export const KIND_PARAM_VALUES = ["all", "person", "org", "unknown"] as const;

export type ConfidenceOption = (typeof CONFIDENCE_PARAM_VALUES)[number];

export type KindOption = (typeof KIND_PARAM_VALUES)[number];

export const duplicateFilterParsers = {
  confidence: parseAsStringLiteral(CONFIDENCE_PARAM_VALUES),
  kind: parseAsStringLiteral(KIND_PARAM_VALUES),
};

export interface DuplicateListFilters {
  confidence?: ConfidenceOption | null;
  kind?: KindOption | null;
}

function buildFilterQueryString(filters: DuplicateListFilters): string {
  const params = new URLSearchParams();

  if (
    filters.confidence &&
    CONFIDENCE_PARAM_VALUES.includes(filters.confidence)
  ) {
    params.set("confidence", filters.confidence);
  }

  if (
    filters.kind &&
    filters.kind !== "all" &&
    KIND_PARAM_VALUES.includes(filters.kind)
  ) {
    params.set("kind", filters.kind);
  }

  return params.toString();
}

export function buildDuplicatesListHref(filters: DuplicateListFilters): string {
  const query = buildFilterQueryString(filters);

  return query ? `/crm/duplicates?${query}` : "/crm/duplicates";
}

export function buildDuplicatePairHref(
  pairId: string,
  filters: DuplicateListFilters,
): string {
  const base = `/crm/duplicates/${encodeURIComponent(pairId)}`;
  const query = buildFilterQueryString(filters);

  return query ? `${base}?${query}` : base;
}

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

const CONFIDENCE_META: Record<
  DuplicateConfidence,
  { label: string; variant: BadgeVariant }
> = {
  high: { label: "High", variant: "destructive-subtle" },
  possible: { label: "Possible", variant: "warning" },
  low: { label: "Low", variant: "outline" },
};

const ORIGIN_LABELS: Record<Exclude<DuplicateOrigin, null>, string> = {
  import: "Import",
  gift: "Gift",
  staff: "Staff",
  missionary: "Missionary",
};

export function DuplicateConfidenceBadge({
  confidence,
}: {
  confidence: DuplicateConfidence;
}) {
  const meta = CONFIDENCE_META[confidence];

  return <Badge variant={meta.variant}>{meta.label}</Badge>;
}

export function formatDuplicateOrigin(origin: DuplicateOrigin): string | null {
  if (!origin) {
    return null;
  }

  return ORIGIN_LABELS[origin];
}

export function formatDuplicateAddressLines(
  address: DuplicateAddress,
): string[] {
  if (!address) {
    return [];
  }

  const lines: string[] = [];

  if (address.street) {
    lines.push(address.street);
  }

  if (address.street2) {
    lines.push(address.street2);
  }

  const locality = [
    address.city,
    [address.state, address.zip].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");

  if (locality) {
    lines.push(locality);
  }

  if (address.country) {
    lines.push(address.country);
  }

  return lines;
}

export function DuplicatesListSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading possible duplicates"
      aria-busy="true"
      className="flex flex-col gap-3"
    >
      {[1, 2, 3, 4].map((index) => (
        <div
          key={index}
          className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-44" />
              <Skeleton className="h-5 w-40" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-5 w-24 rounded-full" />
              <Skeleton className="h-5 w-28 rounded-full" />
              <Skeleton className="h-4 w-28" />
            </div>
          </div>
          <Skeleton className="h-9 w-24 shrink-0 rounded-md" />
        </div>
      ))}
    </div>
  );
}

export function DuplicateComparisonSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading duplicate comparison"
      aria-busy="true"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-5 w-28 rounded-full" />
          <Skeleton className="h-4 w-32" />
        </div>
        <Skeleton className="h-6 w-36" />
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="grid grid-cols-2 gap-3 border-b p-4 md:grid-cols-11 lg:grid-cols-5">
          <div className="hidden md:col-span-3 md:block lg:col-span-1">
            <Skeleton className="h-5 w-16" />
          </div>
          <Skeleton className="h-6 w-40 md:col-span-4 lg:col-span-2" />
          <Skeleton className="h-6 w-40 md:col-span-4 lg:col-span-2" />
        </div>
        {[1, 2, 3, 4, 5, 6].map((index) => (
          <div
            key={index}
            className="grid grid-cols-1 gap-3 border-b p-4 last:border-b-0 md:grid-cols-11 lg:grid-cols-5"
          >
            <Skeleton className="h-4 w-28 md:col-span-3 lg:col-span-1" />
            <Skeleton className="h-5 w-48 md:col-span-4 lg:col-span-2" />
            <Skeleton className="h-5 w-44 md:col-span-4 lg:col-span-2" />
          </div>
        ))}
      </div>
    </div>
  );
}
