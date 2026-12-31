"use client";

import { CLEARANCE_WORDS } from "@asym/api/admin/imports-migration/import-words";

import { Notice } from "../import-page/parts";

export function ClearanceNotice() {
  return (
    <div className="max-w-2xl">
      <Notice
        title={CLEARANCE_WORDS.happened}
        nextStep={CLEARANCE_WORDS.nextStep}
      />
    </div>
  );
}
