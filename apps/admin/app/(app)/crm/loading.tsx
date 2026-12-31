import { DataTableSkeleton } from "@asym/ui/components/shadcn/data-table";

export default function Loading() {
  return (
    <div
      role="status"
      aria-label="Loading CRM"
      aria-busy="true"
      className="min-w-0 p-4"
    >
      <DataTableSkeleton columnCount={7} rowCount={8} />
    </div>
  );
}
