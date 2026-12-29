"use client";

import {
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { nextPartnerLinkStep } from "./donors-page-model";
import { useDonorsPageViewFields } from "./use-donors-page-view";

/**
 * Links such as Home's "View partner" open one partner with
 * `?partner=<id>`. Partners load a page at a time, so this keeps loading
 * until the partner turns up or the list runs out. The request is cleared
 * once honoured so a refresh doesn't reopen it. Reading the URL suspends, so
 * the page renders this inside its own boundary.
 */
export function PartnerLink({
  view,
}: {
  view: ReturnType<typeof useDonorsPageViewFields>;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const partnerId = searchParams.get("partner");
  const { donors } = view;
  const { all, hasMore, isLoadingMore, listChanged } = donors;
  const { isFetching, isLoading, error, outdatedAfter, notSetUp } = view.status;
  const failed = Boolean(error) || outdatedAfter !== null;
  const loadedIds = React.useMemo(() => all.map((donor) => donor.id), [all]);

  const step =
    partnerId && !notSetUp
      ? nextPartnerLinkStep(partnerId, loadedIds, {
          isLoading,
          hasError: failed,
          hasMore,
          isFetching: isFetching || isLoadingMore || listChanged,
        })
      : null;

  // One request per page: re-renders before the next page arrives must not
  // ask for it again. Likewise each link is honoured once, even if the page
  // re-renders before the cleared URL lands.
  const loadingPageRef = React.useRef<Promise<void> | null>(null);

  const linkRef = React.useRef<
    | { id: string; state: "pending"; selectionRevision: number }
    | { id: string; state: "handled" }
    | null
  >(null);

  React.useEffect(() => {
    if (notSetUp || failed) {
      loadingPageRef.current = null;
    }
  }, [notSetUp, failed]);

  React.useEffect(() => {
    if (!partnerId) {
      linkRef.current = null;

      return;
    }

    if (linkRef.current?.id !== partnerId) {
      linkRef.current = {
        id: partnerId,
        state: "pending",
        selectionRevision: donors.selectionRevision,
      };
    }

    const link = linkRef.current;

    if (link.state === "handled") {
      return;
    }

    const next =
      link.selectionRevision === donors.selectionRevision ? step : "cancel";

    if (!next || next === "wait") {
      return;
    }

    if (next === "load-more") {
      if (loadingPageRef.current) {
        return;
      }

      const request = donors.loadMore();
      loadingPageRef.current = request;
      request
        .finally(() => {
          if (loadingPageRef.current === request) {
            loadingPageRef.current = null;
          }
        })
        .catch(() => undefined);

      return;
    }

    linkRef.current = { id: partnerId, state: "handled" };

    if (next === "open") {
      donors.selectById(partnerId);
    } else if (next === "missing") {
      toast.error("That partner isn’t in your list any more.");
    }

    const rest = new URLSearchParams(searchParams.toString());
    rest.delete("partner");
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [donors, partnerId, pathname, router, searchParams, step]);

  return null;
}

export function OpenPartnerFromLink() {
  const view = useDonorsPageViewFields();

  return <PartnerLink view={view} />;
}
