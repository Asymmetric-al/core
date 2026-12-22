"use client";

import { PausedOverlays } from "@asym/missionary/components/paused-overlays";
import { useSessionReadFailure } from "@asym/missionary/components/session-read-failure";
import {
  WorkerRecordNotSetUp,
  WorkerRecordStatus,
} from "@asym/missionary/components/worker-record-not-set-up";
import { PageHeader } from "@asym/ui/components/page-header";
import * as React from "react";

import { DonorsPageDetail } from "./donors-page-detail";
import { DonorsPageActivityDialogs } from "./donors-page-dialogs";
import { DonorsPageHeader } from "./donors-page-header";
import { DonorsPageRoster } from "./donors-page-roster";
import { DonorsPageStats } from "./donors-page-stats";
import { OpenPartnerFromLink } from "./open-partner-from-link";
import { useDonorsPageViewFields } from "./use-donors-page-view";

function DonorsPageView() {
  return (
    <div className="flex flex-col gap-6">
      <DonorsPageHeader />
      <DonorsPageStats />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <DonorsPageRoster />
        <DonorsPageDetail />
      </div>
      <DonorsPageActivityDialogs />
      <React.Suspense fallback={null}>
        <OpenPartnerFromLink />
      </React.Suspense>
    </div>
  );
}

export function DonorsPageContent() {
  const { status } = useDonorsPageViewFields();
  const [rendered, setRendered] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [inUse, setInUse] = React.useState(false);

  const sessionFailure = useSessionReadFailure(
    status.sessionReadFailed,
    "your partners",
  );

  const unavailable = !status.notSetUp && status.unavailable;
  const hidesPage = status.notSetUp || unavailable;

  if (!rendered && !hidesPage) {
    setRendered(true);
  }

  if (!loaded && !status.notSetUp && !status.isLoading) {
    setLoaded(true);
  }

  const replacesPage = status.notSetUp && (loaded || inUse);

  return (
    <>
      <WorkerRecordStatus notSetUp={status.notSetUp} quiet={replacesPage} />
      {status.notSetUp ? (
        <div className="flex flex-col gap-6">
          <PageHeader
            title="Partners"
            description="The people and churches who support your ministry."
          />
          <WorkerRecordNotSetUp focusOnMount={replacesPage} />
        </div>
      ) : null}
      {unavailable ? (
        <div className="flex flex-col gap-6">
          <PageHeader title="Partners" />
          {sessionFailure ?? (
            <p role="status">Your partners are unavailable in this account.</p>
          )}
        </div>
      ) : null}
      {rendered ? (
        <div
          hidden={hidesPage}
          onFocusCapture={() => {
            if (!inUse) {
              setInUse(true);
            }
          }}
        >
          <PausedOverlays value={hidesPage}>
            <DonorsPageView />
          </PausedOverlays>
        </div>
      ) : null}
    </>
  );
}
