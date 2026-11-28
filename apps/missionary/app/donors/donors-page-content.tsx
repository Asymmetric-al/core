"use client";

import { motion } from "@asym/lib/motion";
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
  return (
    <>
      <WorkerRecordStatus notSetUp={status.notSetUp} />
      {status.notSetUp ? (
        <div className="flex flex-col gap-6">
          <PageHeader
            title="Partners"
            description="The people and churches who support your ministry."
          />
          <WorkerRecordNotSetUp />
        </div>
      ) : (
        <DonorsPageView />
      )}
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
