import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export function AddressLoading() {
  return (
    <div role="status" className="flex flex-col gap-2">
      <span className="sr-only">Loading the email addresses…</span>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}
