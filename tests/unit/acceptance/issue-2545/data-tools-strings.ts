import { importFileTooLargeText } from "@asym/lib/import/profiles";

import { DATA_TOOLS_LEVELS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { DATA_TOOLS_WORDS } from "../../../../packages/api/src/admin/imports-migration/data-tools-words";
import {
  addPeople,
  COLUMN_WORDS,
  columnName,
  fieldUse,
  FILE_WORDS,
  IMPORT_WORDS,
  KIND_WORDS,
  NEW_IMPORT_WORDS,
  PAGE_WORDS,
  PROBLEM_WORDS,
  REFUSAL_WORDS,
  RESULT_WORDS,
  REVIEW_WORDS,
  rowName,
  rowsFinished,
  sizeLimit,
  STATUS_WORDS,
  STEP_WORDS,
  valuesIn,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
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
    KIND_WORDS,
    STATUS_WORDS,
    IMPORT_WORDS,
    NEW_IMPORT_WORDS,
    STEP_WORDS,
    FILE_WORDS,
    COLUMN_WORDS,
    REVIEW_WORDS,
    RESULT_WORDS,
    PAGE_WORDS,
  ].flatMap((words) => Object.values(words).map((text) => ({ text }))),
  ...[PROBLEM_WORDS, REFUSAL_WORDS]
    .flatMap((words) => Object.values(words))
    .flatMap(({ happened, nextStep }) => [
      { text: happened },
      { text: nextStep },
    ]),
  ...[
    fieldUse("Email"),
    rowName(1200),
    valuesIn(1),
    valuesIn(5),
    columnName(3),
    sizeLimit(4_000_000),
    rowsFinished(100, 1200),
  ].map((text) => ({ text })),
  { text: addPeople(1) },
  { text: addPeople(1200) },
  ...[
    navigation.title,
    ...(navigation.keywords ?? []),
    tile.title,
    tile.purpose,
    tile.inside,
  ].map((text) => ({ text })),
];
