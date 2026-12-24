import type { ImportPlanProblem } from "@asym/lib/import/text";

import type { PersonRefusal } from "./import-owners";
import type { ImportKind, ImportStatus } from "./import-records";

export const KIND_WORDS: Readonly<Record<ImportKind, string>> = {
  people_import: "People import",
};

export const STATUS_WORDS: Readonly<Record<ImportStatus, string>> = {
  draft: "Draft",
  checking_file: "Checking file",
  ready_to_review: "Ready to review",
  importing: "Importing",
  done: "Done",
  needs_attention: "Needs attention",
};

export const IMPORT_WORDS = {
  sameName: "Same name",
  needsFixing: "Needs fixing",
  canLeave: "You can leave this page.",
  added: "Added",
} as const;

export const PROBLEM_WORDS: Readonly<
  Record<
    ImportPlanProblem["code"],
    { readonly happened: string; readonly nextStep: string }
  >
> = {
  conflicting_value: {
    happened: "Two columns give different values for the same field.",
    nextStep: "Keep one of the values in your file.",
  },
  extra_cell: {
    happened: "This row has more values than there are columns.",
    nextStep: "Remove the extra values from your file.",
  },
  malformed_quote: {
    happened: "A quotation mark in this row is out of place.",
    nextStep: "Correct the quotation marks in your file.",
  },
  merged_cell: {
    happened: "One cell holds more than one email or phone number.",
    nextStep: "Put each one in its own column.",
  },
  missing_value: {
    happened: "A required value is missing.",
    nextStep: "Add the value to your file.",
  },
};

export const REFUSAL_WORDS: Readonly<
  Record<
    PersonRefusal,
    { readonly happened: string; readonly nextStep: string }
  >
> = {
  value_not_accepted: {
    happened: "A value in this row can't be used.",
    nextStep: "Correct the row in your file.",
  },
  person_exists: {
    happened: "This person is already in Asym.",
    nextStep: "Check their record in the People list.",
  },
  owner_refused: {
    happened: "This person couldn't be added.",
    nextStep: "Add them in the People list.",
  },
};

export const addPeople = (count: number): string =>
  count === 1 ? "Add 1 person" : `Add ${count.toLocaleString("en-US")} people`;
