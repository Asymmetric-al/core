import { importFileTooLargeText } from "@asym/lib/import/profiles";

import { DATA_TOOLS_LEVELS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { DATA_TOOLS_WORDS } from "../../../../packages/api/src/admin/imports-migration/data-tools-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { DATA_TOOLS_DESTINATION } from "../../../../packages/config/data-tools";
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

const { navigation, tile } = DATA_TOOLS_DESTINATION;

export const DATA_TOOLS_STRINGS: readonly DataToolsString[] = [
  ...Object.values(OUTCOMES).flatMap(({ reason, nextStep }) => [
    { text: reason },
    { text: nextStep },
  ]),
  { text: fileTooLarge },
  ...Object.values(DATA_TOOLS_LEVELS).map(({ description }) => ({
    text: description,
  })),
  ...Object.values(DATA_TOOLS_WORDS).map((text) => ({ text })),
  ...[
    navigation.title,
    ...(navigation.keywords ?? []),
    tile.title,
    tile.purpose,
    tile.inside,
  ].map((text) => ({ text })),
];
