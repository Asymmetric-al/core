import { createPeopleImportJob } from "../admin/imports-migration/people-import-job";
import type { ChunkJob } from "./chunk-job";

export const CHUNK_JOBS: readonly ChunkJob[] = [createPeopleImportJob()];
