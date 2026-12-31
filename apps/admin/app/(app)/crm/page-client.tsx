"use client";

import {
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import { useAdminCrmRecordDetail } from "@asym/database/hooks";
import type { PartyScope } from "@asym/database/types";
import { readErrorStatus, readRefusalKind } from "@asym/database/load-failure";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useSearchParams } from "next/navigation";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CrmSkipLink } from "./crm-display";
import { DetailDrawer } from "./detail-drawer";
import { PartyGrid, usePartyList } from "./party-grid";
import { RecordDrawerHost } from "./record-drawer-host";
import { toCrmRecordFromDetail } from "./types";
import type { CrmRecord } from "./types";
import { runDetached } from "../_lib/route-guards";
import { ContributionDetailOverlay } from "../contributions/contribution-detail-overlay";
import { isContributionGiftParam } from "../contributions/contribution-detail-query";
import {
  ContributionFreshnessIndicator,
  useContributionFreshness,
} from "../contributions/freshness-indicator";

const CRM_RECORDS_LIST_ID = "crm-records-list";

function readLiveSearchParams() {
  return new URLSearchParams(window.location.search);
}

type LinkedRecordFailure = "unavailable" | "forbidden" | "failed";

function linkedRecordFailureKind(error: Error | null): LinkedRecordFailure {
  return readErrorStatus(error) === 400
    ? "unavailable"
    : (readRefusalKind(error) ?? "failed");
}

const LINKED_RECORD_FAILURE_COPY: Record<LinkedRecordFailure, string> = {
  unavailable:
    "This link doesn't match a record in your organization's CRM. It may have been removed.",
  forbidden: "You don't have access to CRM records with this account.",
  failed: "The record didn't load. Check your connection and try again.",
};

function LinkedRecordAlert({
  failure,
  retrying,
  onDismiss,
  onRetry,
}: {
  failure: LinkedRecordFailure;
  retrying: boolean;
  onDismiss: () => void;
  onRetry: () => void;
}) {
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Couldn&apos;t open that record</AlertTitle>
      <AlertDescription>
        <p>{LINKED_RECORD_FAILURE_COPY[failure]}</p>
        <div className="flex flex-wrap gap-2">
          {failure === "failed" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={retrying}
              onClick={onRetry}
            >
              Retry
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function useCrmSelection() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const donorParam = searchParams.get("donor");
  const giftParam = searchParams.get("gift");

  const selectedGiftParam = isContributionGiftParam(giftParam)
    ? giftParam
    : null;

  const hasInvalidGiftParam = giftParam !== null && selectedGiftParam === null;

  const [donorSelection, setDonorSelection] = useState({
    donorParam,
    donorId: donorParam,
  });

  const [giftSelection, setGiftSelection] = useState({
    giftParam,
    donationId: selectedGiftParam,
  });

  if (donorSelection.donorParam !== donorParam) {
    setDonorSelection({ donorParam, donorId: donorParam });
  }

  if (giftSelection.giftParam !== giftParam) {
    setGiftSelection({ giftParam, donationId: selectedGiftParam });
  }

  const selectedDonorId =
    donorSelection.donorParam === donorParam
      ? donorSelection.donorId
      : donorParam;

  const openGiftId =
    giftSelection.giftParam === giftParam
      ? giftSelection.donationId
      : selectedGiftParam;

  const { markFreshness, showFreshness } = useContributionFreshness();

  useEffect(() => {
    if (!hasInvalidGiftParam) {
      return;
    }

    const params = new URLSearchParams(searchParams.toString());
    params.delete("gift");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [hasInvalidGiftParam, pathname, router, searchParams]);

  return {
    router,
    pathname,
    donorParam,
    giftParam,
    selectedDonorId,
    openGiftId,
    setDonorSelection,
    setGiftSelection,
    markFreshness,
    showFreshness,
  };
}

export type CrmSelection = ReturnType<typeof useCrmSelection>;

export function CrmWorkspace({
  selection,
  listError = null,
  pendingName,
  children,
  detail: routeDonorDetailQuery,
  Drawer = DetailDrawer,
  Overlay = ContributionDetailOverlay,
}: {
  selection: CrmSelection;
  listError?: Error | null;
  pendingName?: string;
  children?: (onOpen: (id: string) => void) => React.ReactNode;
  detail: Pick<
    ReturnType<typeof useAdminCrmRecordDetail>,
    "data" | "dataUpdatedAt" | "isError" | "isFetching" | "error"
  > & { refetch: () => Promise<{ isError: boolean; error?: Error | null }> };
  Drawer?: React.ComponentType<React.ComponentProps<typeof DetailDrawer>>;
  Overlay?: React.ComponentType<
    React.ComponentProps<typeof ContributionDetailOverlay>
  >;
}) {
  const {
    router,
    pathname,
    donorParam,
    giftParam,
    selectedDonorId,
    openGiftId,
    setDonorSelection,
    setGiftSelection,
    markFreshness,
    showFreshness,
  } = selection;

  const listRefused = readRefusalKind(listError) !== null;

  const detailFailure = routeDonorDetailQuery.isError
    ? linkedRecordFailureKind(routeDonorDetailQuery.error)
    : null;

  const [withdrawn, setWithdrawn] = useState<{
    id: string;
    updatedAt: number;
  } | null>(null);

  const refused =
    listRefused ||
    detailFailure === "forbidden" ||
    detailFailure === "unavailable";

  const { dataUpdatedAt } = routeDonorDetailQuery;

  const restored =
    !detailFailure &&
    routeDonorDetailQuery.data?.donor.id === selectedDonorId &&
    dataUpdatedAt > (withdrawn?.updatedAt ?? 0);

  if (
    refused &&
    selectedDonorId &&
    (withdrawn?.id !== selectedDonorId || withdrawn.updatedAt !== dataUpdatedAt)
  ) {
    setWithdrawn({ id: selectedDonorId, updatedAt: dataUpdatedAt });
  } else if (
    withdrawn &&
    !refused &&
    (restored || withdrawn.id !== selectedDonorId)
  ) {
    setWithdrawn(null);
  }

  const recordRefused = refused || withdrawn?.id === selectedDonorId;
  const detail = routeDonorDetailQuery.data;

  const resolved = useMemo(
    () =>
      !recordRefused && detail && detail.donor.id === selectedDonorId
        ? toCrmRecordFromDetail(detail)
        : null,
    [recordRefused, detail, selectedDonorId],
  );

  const [closingRecord, setClosingRecord] = useState<CrmRecord | null>(null);
  const [previousSelected, setPreviousSelected] = useState(resolved);

  const retained =
    !recordRefused && previousSelected?.id === selectedDonorId
      ? previousSelected
      : null;

  const selectedRecord = resolved ?? retained;

  if (previousSelected !== selectedRecord || (recordRefused && closingRecord)) {
    setPreviousSelected(selectedRecord);
    setClosingRecord(
      selectedDonorId || recordRefused ? null : previousSelected,
    );
  }

  const drawerRecord = selectedRecord ?? closingRecord;

  const linkedRecordFailure =
    selectedDonorId && !selectedRecord && !listRefused ? detailFailure : null;

  const selectRecord = useCallback(
    (donorId: string | null) => {
      setDonorSelection({ donorParam, donorId });
      setGiftSelection({ giftParam, donationId: null });
      const params = readLiveSearchParams();
      params.delete("gift");

      if (donorId) {
        params.set("donor", donorId);
      } else {
        params.delete("donor");
      }

      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    },
    [
      donorParam,
      giftParam,
      pathname,
      router,
      setDonorSelection,
      setGiftSelection,
    ],
  );

  const giftOpenerRef = React.useRef<HTMLElement | null>(null);

  useEffect(() => {
    let cleanup: (() => void) | undefined;

    if (!openGiftId && giftOpenerRef.current) {
      const opener = giftOpenerRef.current;
      giftOpenerRef.current = null;
      const timeout = window.setTimeout(() => opener.focus(), 0);
      cleanup = () => window.clearTimeout(timeout);
    }

    return cleanup;
  }, [openGiftId]);

  const openGift = useCallback(
    (donationId: string) => {
      giftOpenerRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setGiftSelection({ giftParam, donationId });
      const params = readLiveSearchParams();

      if (selectedDonorId) {
        params.set("donor", selectedDonorId);
      } else {
        params.delete("donor");
      }

      params.set("gift", donationId);
      router.push(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [giftParam, pathname, router, selectedDonorId, setGiftSelection],
  );

  const closeGift = useCallback(() => {
    setGiftSelection({ giftParam, donationId: null });
    const params = readLiveSearchParams();
    params.delete("gift");

    if (selectedDonorId) {
      params.set("donor", selectedDonorId);
    } else {
      params.delete("donor");
    }

    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [giftParam, pathname, router, selectedDonorId, setGiftSelection]);

  return (
    <>
      {linkedRecordFailure ? (
        <LinkedRecordAlert
          failure={linkedRecordFailure}
          retrying={routeDonorDetailQuery.isFetching}
          onDismiss={() => selectRecord(null)}
          onRetry={() => {
            runDetached(routeDonorDetailQuery.refetch());
          }}
        />
      ) : null}
      <RecordDrawerHost
        Drawer={Drawer}
        record={drawerRecord}
        pending={
          selectedDonorId &&
          !recordRefused &&
          !linkedRecordFailure &&
          pendingName
            ? { donorId: selectedDonorId, name: pendingName }
            : undefined
        }
        refusedDonorId={
          recordRefused || linkedRecordFailure ? selectedDonorId : null
        }
        open={selectedRecord !== null}
        onClose={() => selectRecord(null)}
        onClosed={() => setClosingRecord(null)}
        onOpenGift={openGift}
        onRowRefresh={markFreshness}
      />

      {selectedDonorId &&
      !selectedRecord &&
      !linkedRecordFailure &&
      !recordRefused ? (
        <p role="status">Loading record…</p>
      ) : null}
      <div
        id={CRM_RECORDS_LIST_ID}
        tabIndex={-1}
        className="relative flex min-w-0 scroll-mt-4 flex-col outline-none"
      >
        <CrmSkipLink targetId={CRM_RECORDS_LIST_ID}>
          Skip to records
        </CrmSkipLink>
        <ContributionFreshnessIndicator show={showFreshness} />
        {children?.(selectRecord)}
      </div>
      <Overlay
        donationId={openGiftId}
        sourceSurface="donor_crm_record"
        onClose={closeGift}
        onActionSuccess={markFreshness}
      />
    </>
  );
}

function ConnectedRecords({
  selection,
  scope,
}: {
  selection: CrmSelection;
  scope: PartyScope;
}) {
  const list = usePartyList(scope);
  const detail = useAdminCrmRecordDetail(selection.selectedDonorId);

  return (
    <CrmWorkspace
      selection={selection}
      listError={list.grid.tableError}
      pendingName={
        list.grid.rows.find((row) => row.donorId === selection.selectedDonorId)
          ?.displayName
      }
      detail={detail}
    >
      {(open) => <PartyGrid list={list} onOpen={open} />}
    </CrmWorkspace>
  );
}

export const CrmRecordsSource = React.createContext(
  (selection: CrmSelection, scope: PartyScope) => (
    <ConnectedRecords selection={selection} scope={scope} />
  ),
);

export default function MissionControlCRM({
  scope = "all",
}: {
  scope?: PartyScope;
}) {
  const selection = useCrmSelection();
  const renderRecords = React.useContext(CrmRecordsSource);

  return renderRecords(selection, scope);
}
