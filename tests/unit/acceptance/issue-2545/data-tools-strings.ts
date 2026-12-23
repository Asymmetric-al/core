import {
  checkImportFile,
  importFileTooLargeText,
  importProfiles,
} from "@asym/lib/import/profiles";

import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { DataToolsString } from "./copy-rules";

const refusedForSize = checkImportFile(
  importProfiles.current("staff-import"),
  { type: "csv", sizeBytes: 2_400_000_000 },
  [],
);

const profileStrings: readonly DataToolsString[] =
  !refusedForSize.ok && refusedForSize.code === "file_too_large"
    ? [{ text: importFileTooLargeText(refusedForSize) }]
    : [];

export const DATA_TOOLS_STRINGS: readonly DataToolsString[] = [
  ...Object.values(OUTCOMES).flatMap(({ reason, nextStep }) => [
    { text: reason },
    { text: nextStep },
  ]),
  ...profileStrings,
];
