import { importFileTooLargeText } from "@asym/lib/import/profiles";

import { DATA_TOOLS_LEVELS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { DataToolsString } from "./copy-rules";

const fileTooLarge = importFileTooLargeText({
  ok: false,
  code: "file_too_large",
  profileId: "staff-import",
  profileVersion: "1",
  type: "csv",
  sizeBytes: 2_400_000_000,
  limitBytes: 2_000_000_000,
});

export const DATA_TOOLS_STRINGS: readonly DataToolsString[] = [
  ...Object.values(OUTCOMES).flatMap(({ reason, nextStep }) => [
    { text: reason },
    { text: nextStep },
  ]),
  { text: fileTooLarge },
  ...Object.values(DATA_TOOLS_LEVELS).map(({ description }) => ({
    text: description,
  })),
];
