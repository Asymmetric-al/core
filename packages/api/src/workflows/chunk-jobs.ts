import { createHeldReviewJob } from "../admin/imports-migration/held-review-job";
import { createImportFileJob } from "../admin/imports-migration/import-file-job";
import { createImportPlanJob } from "../admin/imports-migration/import-plan-job";
import { createLegalHoldJob } from "../admin/imports-migration/legal-hold-job";
import { createPeopleImportJob } from "../admin/imports-migration/people-import-job";
import { createRetentionSweepJob } from "../admin/imports-migration/retention-sweep-job";
import { createReversalJob } from "../admin/imports-migration/reversal-job";
import { createReversalNoticeJob } from "../admin/imports-migration/reversal-notice-job";
import { createSupportRouteResumeJob } from "../admin/support-hub/route-resume-job";
import type { ChunkJob } from "./chunk-job";

export const CHUNK_JOBS: readonly ChunkJob[] = [
  createImportFileJob(),
  createImportPlanJob(),
  createPeopleImportJob(),
  createHeldReviewJob(),
  createReversalJob(),
  createReversalNoticeJob(),
  createRetentionSweepJob(),
  createLegalHoldJob(),
  createSupportRouteResumeJob(),
];
