import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import {
  RELEASE_ARTICLE_ID,
  RELEASE_GIVING_ID,
  RELEASE_SECTION_ID,
  RELEASE_TRAIL_ID,
} from "./release-landmarks";

export default function PublicReleasePageLoading() {
  return (
    <div
      aria-owns={`${RELEASE_TRAIL_ID} ${RELEASE_ARTICLE_ID} ${RELEASE_SECTION_ID} ${RELEASE_GIVING_ID}`}
    >
      <div
        className="mx-auto w-full max-w-5xl px-4 pt-24 pb-16 sm:px-6 sm:pt-28 lg:px-8"
        aria-busy="true"
        role="status"
        aria-label="Loading page"
        data-release-loading=""
      >
        <Skeleton className="h-9 w-3/4" />
        <Skeleton className="mt-3 h-9 w-1/2" />
        <Skeleton className="mt-6 h-4 w-2/3" />
        <div className="mt-10 space-y-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/6" />
        </div>
      </div>
    </div>
  );
}
