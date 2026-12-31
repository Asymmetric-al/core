import type { PartyScope } from "@asym/database/types";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { DataTableSkeleton } from "@asym/ui/components/shadcn/data-table";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Suspense } from "react";
import { CRM_PAGE_META } from "@/components/table-page-meta";
import { CRM_LISTS, HOUSEHOLD_SEARCH } from "./list-routes";
import PageClient from "./page-client";

export function ListPage({ scope }: { scope: PartyScope }) {
  const { title } = CRM_LISTS[scope];

  return (
    <PageShell
      title={title}
      density={CRM_PAGE_META.density}
      description={
        scope === "households" ? HOUSEHOLD_SEARCH : CRM_PAGE_META.description
      }
    >
      <Suspense
        fallback={
          <section aria-label="CRM records">
            <div role="status" aria-label={`Loading ${title}`} aria-busy="true">
              <div className="flex flex-col gap-3 md:hidden">
                {[1, 2, 3, 4].map((index) => (
                  <Skeleton key={index} className="h-24 w-full" />
                ))}
              </div>
              <div className="hidden md:block">
                <DataTableSkeleton columnCount={6} rowCount={8} />
              </div>
            </div>
          </section>
        }
      >
        <PageClient scope={scope} />
      </Suspense>
    </PageShell>
  );
}
