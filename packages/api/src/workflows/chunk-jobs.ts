import { createImportPlanJob } from "../admin/imports-migration/import-plan-job";
import { createLegalHoldJob } from "../admin/imports-migration/legal-hold-job";
import { createPeopleImportJob } from "../admin/imports-migration/people-import-job";
import { createRetentionSweepJob } from "../admin/imports-migration/retention-sweep-job";
import type { ChunkJob } from "./chunk-job";

export const CHUNK_JOBS: readonly ChunkJob[] = [
  createImportPlanJob(),
  createPeopleImportJob(),
  createRetentionSweepJob(),
  createLegalHoldJob(),
];
