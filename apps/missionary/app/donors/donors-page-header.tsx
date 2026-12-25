"use client";

import {
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import { AddPartnerDialog } from "@asym/missionary/components/add-partner-dialog";
import { PageHeader } from "@asym/ui/components/page-header";
import { Button } from "@asym/ui/components/shadcn/button";
import { Download, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import * as React from "react";

import {
  downloadPartnersCsv,
  partnersHaveExportValues,
} from "./partners-export";
import { useDonorsPageViewFields } from "./use-donors-page-view";

export const PARTNERS_DESCRIPTION =
  "People, churches and organizations on your list.";

/**
 * Links such as Home's "Add partner" open the dialog with `?add=1`. The
 * request is cleared once honoured so a refresh doesn't reopen it. Reading the
 * URL suspends, so it sits in its own boundary and the header stays instant.
 */
function OpenAddPartnerFromLink({
  onOpen,
  paused,
}: {
  onOpen: () => void;
  paused: boolean;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const wantsAdd = searchParams.has("add");
  React.useEffect(() => {
    if (!wantsAdd || paused) {
      return;
    }

    onOpen();
    const rest = new URLSearchParams(searchParams.toString());
    rest.delete("add");
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [wantsAdd, onOpen, pathname, paused, router, searchParams]);

  return null;
}

export function DonorsPageHeader() {
  const [addOpen, setAddOpen] = React.useState(false);
  const openAdd = React.useCallback(() => setAddOpen(true), []);
  const view = useDonorsPageViewFields();
  const { profile } = view;
  const { refreshDonors } = view.actions;
  const { filtered, hasMore } = view.donors;

  // Exports the partners shown (search and filters apply). When more pages
  // exist, the label says only the loaded ones are included.
  const exportLabel = hasMore
    ? `Export avatar URLs of the ${filtered.length} loaded`
    : "Export avatar URLs";

  const addPartnerTrigger = (
    <Button size="sm" disabled={!profile?.id}>
      <Plus data-icon="inline-start" aria-hidden />
      Add partner
    </Button>
  );

  return (
    <PageHeader title="Partners" description={PARTNERS_DESCRIPTION}>
      <Button
        variant="outline"
        size="sm"
        disabled={!partnersHaveExportValues(filtered)}
        onClick={() => downloadPartnersCsv(filtered)}
      >
        <Download data-icon="inline-start" aria-hidden />
        {exportLabel}
      </Button>
      {profile?.id ? (
        <AddPartnerDialog
          onSuccess={() => {
            refreshDonors().catch(() => undefined);
          }}
          onNotSetUp={view.status.refusedNotSetUp}
          open={addOpen && !view.status.notSetUp}
          onOpenChange={setAddOpen}
          trigger={addPartnerTrigger}
        />
      ) : (
        <span className="invisible inline-flex">{addPartnerTrigger}</span>
      )}
      <React.Suspense fallback={null}>
        <OpenAddPartnerFromLink
          onOpen={openAdd}
          paused={view.status.notSetUp || view.status.isLoading}
        />
      </React.Suspense>
    </PageHeader>
  );
}
