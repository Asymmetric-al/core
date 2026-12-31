import { bankStatement } from "./bank-statement";
import { openingLines } from "./opening-lines";
import { createImportProfiles } from "./profiles";
import { staffImport } from "./staff-import";
import { switchImport } from "./switch-import";

export {
  checkImportArchiveEntry,
  checkImportFile,
  checkSwitchTotals,
  importFileTooLargeText,
  switchTotalsExceededText,
} from "./check";

export { createImportProfiles } from "./profiles";

export const importProfiles = createImportProfiles([
  ...staffImport,
  ...switchImport,
  ...bankStatement,
  ...openingLines,
]);

export type {
  ImportArchiveEntryAccepted,
  ImportArchiveEntryCheck,
  ImportArchiveEntryFacts,
  ImportArchiveEntryNotReadable,
  ImportArchiveEntryRatioExceeded,
  ImportArchiveEntryTooLarge,
  ImportArchiveEntryType,
  ImportArchiveEntryTypeNotAllowed,
  ImportArchiveLimits,
  ImportFileAccepted,
  ImportFileCheck,
  ImportFileFacts,
  ImportFileTooLarge,
  ImportFileType,
  ImportFileTypeNotAllowed,
  ImportFormatNotReadable,
  ImportLimitOperator,
  ImportProfile,
  ImportProfileChange,
  ImportProfileChangedValue,
  ImportProfiles,
  ImportSwitchTotals,
  ImportValueWithReason,
  ImportWorkbookLimits,
  QueuedImportProfile,
  SelfImportProfile,
  SwitchBytesLimitExceeded,
  SwitchRowsLimitExceeded,
  SwitchRunningTotals,
  SwitchTotalsAccepted,
  SwitchTotalsCheck,
  SwitchTotalsIncrement,
  SwitchTotalsRefusal,
} from "./types";
