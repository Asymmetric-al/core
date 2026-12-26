import { bankStatement } from "./bank-statement";
import { createImportProfiles } from "./profiles";
import { staffImport } from "./staff-import";

export { checkImportFile, importFileTooLargeText } from "./check";

export { createImportProfiles } from "./profiles";

export const importProfiles = createImportProfiles([
  ...staffImport,
  ...bankStatement,
]);

export type {
  ImportFileAccepted,
  ImportFileCheck,
  ImportFileFacts,
  ImportFileTooLarge,
  ImportFileType,
  ImportFormatNotReadable,
  ImportLimitOperator,
  ImportProfile,
  ImportProfileChange,
  ImportProfileChangedValue,
  ImportProfiles,
  ImportValueWithReason,
  ImportWorkbookLimits,
  QueuedImportProfile,
  SelfImportProfile,
} from "./types";
