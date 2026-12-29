import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export function RelationshipsSkeleton({
  decorative = false,
}: {
  decorative?: boolean;
}) {
  return (
    <div
      role={decorative ? undefined : "status"}
      aria-label={decorative ? undefined : "Loading relationships"}
      aria-busy={decorative ? undefined : true}
      aria-hidden={decorative || undefined}
      className="space-y-3"
    >
      {[1, 2, 3, 4].map((key) => (
        <Skeleton key={key} className="h-20 w-full" />
      ))}
    </div>
  );
}
