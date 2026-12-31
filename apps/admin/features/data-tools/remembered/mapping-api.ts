import { MAPPING_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import {
  refusalAnswer,
  SEARCH_HEADER,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  changedAnswer,
  mappingsAnswer,
} from "@asym/api/admin/imports-migration/mapping-answers";
import type { ChangedMapping } from "@asym/api/admin/imports-migration/mapping-answers";
import { ownApiFetch } from "@asym/database/own-api";

import { writeRouteWithRefusal } from "@/features/mission-control/route-answer";

const ADDRESS = "/api/admin/data-tools/remembered-mappings";
export const LOAD_ERROR = MAPPING_WORDS.loadError;
export const SAVE_ERROR = MAPPING_WORDS.saveError;

export const UNKNOWN = MAPPING_WORDS.unknown;

export const readMappings = async (
  page: number,
  size: number,
  search: string,
  signal: AbortSignal,
) =>
  await writeRouteWithRefusal(
    () =>
      ownApiFetch(`${ADDRESS}?page=${page}&size=${size}`, {
        signal,
        headers: search ? { [SEARCH_HEADER]: encodeURIComponent(search) } : {},
      }),
    mappingsAnswer,
    refusalAnswer,
    { refused: LOAD_ERROR, unknown: LOAD_ERROR },
  );

export const writeMapping = async (change: ChangedMapping) =>
  await writeRouteWithRefusal(
    () =>
      ownApiFetch(ADDRESS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(change),
      }),
    changedAnswer,
    refusalAnswer,
    { refused: SAVE_ERROR, unknown: UNKNOWN },
  );
