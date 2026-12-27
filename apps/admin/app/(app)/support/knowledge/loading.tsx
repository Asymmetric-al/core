import {
  Empty,
  EmptyContent,
  EmptyHeader,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <Empty role="status" aria-label="Loading knowledge">
      <span className="sr-only">Loading knowledge…</span>
      <div className="@container flex w-full justify-center">
        <EmptyHeader className="w-full">
          <Skeleton className="h-14 w-4/5 @2xs:h-7" />
          <Skeleton className="h-11.5 w-full @sm:h-6" />
        </EmptyHeader>
      </div>
      <EmptyContent>
        <Skeleton className="h-9 w-56 max-w-full" />
      </EmptyContent>
    </Empty>
  );
}
