import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export function RelationshipLoading() {
  return (
    <div
      role="status"
      aria-label="Loading relationships"
      aria-busy="true"
      className="space-y-3"
    >
      {[1, 2, 3, 4].map((key) => (
        <Skeleton key={key} className="h-20 w-full" />
      ))}
    </div>
  );
}
