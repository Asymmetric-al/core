import type { FileAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { renderDocumentScope } from "../../packages/database/scope-fixture";

export const openUploadScope = () =>
  renderDocumentScope({
    userId: "00000000-0000-4000-8000-0000000000a1",
    tenantId: "00000000-0000-0000-0000-000000000001",
    assignmentId: "00000000-0000-4000-8000-000000000101",
    addressPrefix: "/ministry",
  });

export const readFile = (changes: Partial<FileAnswer> = {}): FileAnswer => ({
  id: "3f0e8c1a-6c8d-4a77-9d3c-52f0f3a9b7d1",
  name: "people.csv",
  state: "read",
  advice: null,
  readRevision: 1,
  readAgain: false,
  otherSeparator: false,
  separator: ",",
  sheets: [],
  sheet: null,
  summary: {
    rows: 5,
    columns: 2,
    sheet: "This type of file has one sheet.",
    text: "Unicode (UTF-8)",
    formulas: null,
  },
  letters: null,
  ...changes,
});
