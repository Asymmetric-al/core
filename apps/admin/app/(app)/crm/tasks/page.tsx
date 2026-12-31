import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { DataTableSkeleton } from "@asym/ui/components/shadcn/data-table";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import type { Metadata } from "next";
import { Suspense } from "react";
import { CRM_TASKS_PAGE_META } from "@/components/table-page-meta";
import CrmTasksPageClient from "./page-client";

export const metadata: Metadata = { title: CRM_TASKS_PAGE_META.title };

export default function Page() {
  return (
    <PageShell
      title={CRM_TASKS_PAGE_META.title}
      description={CRM_TASKS_PAGE_META.description}
      density={CRM_TASKS_PAGE_META.density}
    >
      <Suspense
        fallback={
          <section aria-label="CRM tasks">
            <div
              role="status"
              aria-label={`Loading ${CRM_TASKS_PAGE_META.title}`}
              aria-busy="true"
            >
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
        <CrmTasksPageClient />
      </Suspense>
    </PageShell>
  );
}
