"use client";

import { motion } from "@asym/lib/motion";
import { PausedOverlays } from "@asym/missionary/components/paused-overlays";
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

export function DonorsPageContent() {
  const { status } = useDonorsPageViewFields();
  const [rendered, setRendered] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [inUse, setInUse] = React.useState(false);
  if (!rendered && !status.notSetUp) setRendered(true);
  if (!loaded && !status.notSetUp && !status.isLoading) setLoaded(true);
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
          <WorkerRecordNotSetUp
            focusOnMount={replacesPage}
            onRetry={status.retryNotSetUp}
          />
        </div>
      ) : null}
      {rendered ? (
        <div
          hidden={status.notSetUp}
          onFocusCapture={() => {
            if (!inUse) setInUse(true);
          }}
        >
          <PausedOverlays value={status.notSetUp}>
            <DonorsPageView />
          </PausedOverlays>
        </div>
      ) : null}
    </>
  );
}

function DonorsPageView() {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3 }}
      className="flex flex-col gap-6"
    >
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
    </motion.div>
  );
}
