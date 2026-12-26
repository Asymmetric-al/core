import type { FileAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";

export const readFile = (changes: Partial<FileAnswer> = {}): FileAnswer => ({
  id: "3f0e8c1a-6c8d-4a77-9d3c-52f0f3a9b7d1",
  name: "people.csv",
  state: "read",
  advice: null,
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
