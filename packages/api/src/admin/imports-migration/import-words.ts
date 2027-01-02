import type {
  ColumnDoubt,
  DateFormat,
  FoundRows,
  IdentifierHeader,
  RefusedColumn,
} from "@asym/lib/import/cells";

import type { ColumnLabel, ColumnMode, LeftOutReason } from "./column-labels";
import { HELD_ROW_REFUSALS, SUSPENDED_IMPORT } from "./data-tools-words";
import type { DataToolsKey } from "./data-tools-levels";
import { NAME_LENGTH } from "./import-name";
import type {
  DuplicateKind,
  MatchReason,
  PeopleField,
  RowReason,
} from "./import-owners";
import type {
  ImportKind,
  ImportStatus,
  Problem,
  ProblemCode,
  RowOutcome,
  WaitsFor,
} from "./import-records";
import type { ReviewGroup, RowChoice } from "./plan-groups";

export const KIND_WORDS: Readonly<Record<ImportKind, string>> = {
  people_import: "People import",
};

export const STATUS_WORDS: Readonly<Record<ImportStatus, string>> = {
  draft: "Draft",
  checking_file: "Checking file",
  ready_to_review: "Ready to review",
  waiting_to_start: "Waiting to start",
  importing: "Importing",
  stopping: "Stopping",
  done: "Done",
  needs_attention: "Needs attention",
  stopped: "Stopped",
  failed: "Failed",
  discarded: "Discarded",
};

export { SIGNED_OUT } from "./data-tools-words";

export const IMPORT_WORDS = {
  writeAccessible: "Add or update people you can access",
  needsFixing: "Needs fixing",
  canLeave: "You can leave this page.",
  rowsDeleted: "The rows of this import are no longer stored. The counts stay.",
  closedByReversal:
    "The import reversal was confirmed. The rows that are left weren't brought in. Start a fresh import for them.",
  added: "Added",
  filledIn: "Filled in",
} as const;

export const LABEL_WORDS: Readonly<Record<ColumnLabel, string>> = {
  remembered: "Remembered",
  same_name: "Same name",
  suggested: "Suggested — review required",
  chosen: "Chosen by you",
};

export const MODE_NAMES: Readonly<Record<ColumnMode, string>> = {
  fill_empty: "Fill empty only",
  replace: "Replace",
  ignore: "Ignore",
};

export const MODE_WORDS = {
  heading: "What we do with each column",
  hint: "“Fill empty only” fills in what is missing in Asym. What is there already stays. A blank cell never changes anything.",
  replaceHint:
    "“Replace” also changes what is there already to what your file says.",
  saved: "Choice saved. Check the rows again when you finish.",
} as const;

export const MODE_NOTES = {
  required: "Every new person needs this field, so it's always used.",
  restriction: "A restriction in your file is always used.",
  still_finds:
    "We still use it to find people who are already in Asym, but don't save it.",
  replace_not_yours:
    "This column is set to Replace. You can change that, but you can't choose Replace yourself.",
  replace_set: "This column is set to Replace.",
  replace_unchecked: "We couldn't check if you may choose Replace.",
  another_column:
    "Two columns give values for this field. Ignore one of them to choose Replace for the other.",
} as const;

export const REPLACE_WORDS = {
  nextCheck: "The next check shows how many existing values will change.",
  notHeld: "You don't have permission to replace existing values.",
  chooseOrAsk:
    "Choose Fill empty only or Ignore for these columns, or ask a person who may replace values to start this import.",
  ask: "Ask a person who may replace values to start this import.",
  askToContinue:
    "Ask a person who may replace values to go on with this import.",
} as const;

export const CLEAR_NOTES = {
  confirmed: "This Clear is confirmed.",
  matchesChanged:
    "Your match choices changed after this Clear was confirmed. Confirm it again.",
  changed:
    "The number changed after this Clear was confirmed. Confirm it again.",
  not_yours: "You can take this Clear back, but you can't confirm it.",
  unchecked: "We couldn't check if you may clear values.",
  notSaved: "This choice wasn't saved. Choose it again.",
} as const;

export const CLEAR_WORDS = {
  name: "Clear",
  hint: "“Clear” empties a field for the people in your file who have a value there. It doesn't use the column of your file.",
  takeBack: "Don't clear",
  goBack: "Go back",
  saved: "Clear confirmed.",
  nextCheck: "The next check shows how many stored values will be cleared.",
  notHeld: "You don't have permission to clear stored values.",
  chooseOrAsk:
    "Choose “Don't clear” for these columns, or ask a person who may clear values to start this import.",
  ask: "Ask a person who may clear values to start this import.",
  askToContinue: "Ask a person who may clear values to go on with this import.",
  notConfirmed: "A Clear isn't confirmed yet.",
  confirmIt: "Confirm the Clear, or choose “Don't clear”.",
} as const;

export const clearNotUsed = (field: string): string =>
  `This Clear isn't used, because another column fills ${field}.`;

export const LEFT_OUT_WORDS: Readonly<
  Record<LeftOutReason | "empty" | "refused", string>
> = {
  not_needed: "We don't need it in Asym",
  no_field: "No field in Asym fits",
  not_sure: "We aren't sure what it holds",
  cannot_edit: "We can't edit the field it belongs to",
  empty: "This column is empty",
  refused: "Asym never takes a column like this",
};

const movedNextStep = (step: string) =>
  `${step}, or put text that holds a separator in quotation marks.`;

const MOVED_NEXT_STEP = movedNextStep(
  "Take the protected column out of your file",
);

export const PROBLEM_WORDS: Readonly<
  Record<ProblemCode, { readonly happened: string; readonly nextStep: string }>
> = {
  conflicting_value: {
    happened: "Two columns give different values for the same field.",
    nextStep: "Keep one of the values in your file.",
  },
  date_not_read: {
    happened: "This isn't a date in the format of this column.",
    nextStep: "Correct the date in your file.",
  },
  extra_cell: {
    happened: "This row has more values than there are columns.",
    nextStep: "Remove the extra values from your file.",
  },
  lost_zeros: {
    happened: "This ID lost its leading zeros.",
    nextStep: "Put the zeros back in your file.",
  },
  date_with_zone: {
    happened: "The day of this date depends on its time zone.",
    nextStep: "Write only the date in your file.",
  },
  decimal_id: {
    happened:
      "A spreadsheet program saved these IDs as decimal numbers, like 1001.0.",
    nextStep:
      "Format this column as text in the original file before you save it.",
  },
  shifted_row: {
    happened: "This row has more or fewer cells than the row of names.",
    nextStep: MOVED_NEXT_STEP,
  },
  spreadsheet_error: {
    happened: "This cell holds a spreadsheet problem, like #N/A or #REF!.",
    nextStep: "Replace it with the real value in your file.",
  },
  number_for_word: {
    happened: "A number stands where words should be.",
    nextStep: MOVED_NEXT_STEP,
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
  partial_date: {
    happened: "This date has no day or no month.",
    nextStep: "Write the full date in your file.",
  },
  scientific_id: {
    happened: "A spreadsheet program shortened this ID, like 1.23E+05.",
    nextStep:
      "Format this column as text in the original file before you save it.",
  },
  scientific_number: {
    happened: "A spreadsheet program shortened this number, like 1.23E+05.",
    nextStep:
      "Format this column as text in the original file before you save it.",
  },
  totals_row: {
    happened: "This row looks like a total, not a person.",
    nextStep: "Remove this row from your file.",
  },
  unknown_option: {
    happened: "This value has no matching option.",
    nextStep: "Choose an existing option in Values or leave this value out.",
  },
  unusable_id: {
    happened:
      "This ID is longer than 200 characters or has a hidden character in it.",
    nextStep: "Correct the ID in your file.",
  },
  value_not_accepted: {
    happened: "This value can't be used in Asym.",
    nextStep: "Correct the value in your file.",
  },
};

export const GROUP_WORDS: Readonly<Record<ReviewGroup, string>> = {
  needs_fixing: "Needs fixing",
  needs_decision: "Needs your decision",
  new: "New",
  fill_in: "Will be filled in",
  no_change: "No change",
  kept: "Changed in Asym since: kept",
  left_out: "Left out",
  held: "Held for review",
};

export const HELD_ROW_WORDS =
  "Held for review: someone who can see the matching records will review these rows. Nothing has changed for them.";

export const EXPIRED_ROW_WORDS = "Left out: not reviewed in time";

export const HELD_REVIEW_WORDS = {
  title: "Held rows you can review",
  note: "Check that each row is about the person beside it. Choose each row to bring in under your name, or leave it out. You can't change a finished decision.",
  nothingLeft: "There are no more rows for you to review.",
  hidden: "Values are hidden. Switch Hide values off to review these rows.",
  notLoaded: "We couldn't load the rows you can review.",
  leftOut: "Left out by a reviewer",
  reviewed: "Reviewed",
  checking: "Checking rows…",
  other: "Somebody is bringing in this row.",
  leaving: "You can leave this page while rows are brought in.",
  stop: "Stop bringing in rows",
  stopping: "The current row may finish.",
  changes: "Changes and notes",
  limit: "Choose up to 100 rows at a time.",
} as const;

export const bringInChoice = (row: number) =>
  `Bring in row ${row} for this person`;

export const bringInCount = (rows: number) =>
  rows === 1 ? "Bring in 1 row" : `Bring in ${rows} rows`;

export const rowReplacements = (values: number) =>
  values === 1
    ? "Replaces 1 existing value."
    : `Replaces ${values} existing values.`;

export const replacesInReview = (values: number) =>
  values === 1
    ? "This will replace 1 existing value."
    : `This will replace ${values} existing values.`;

export const refusedInReview = (row: number) =>
  `Row ${row} is still held. Ask someone who may replace values to bring it in.`;

export const REVIEW_RETURNED = {
  authority_lost: "You no longer have permission.",
  person_unavailable: "You can't review this row now.",
  organization_suspended: "Your ministry's access was suspended.",
  not_switched_on: "This kind of import was switched off.",
  replace_not_held:
    "This row replaces a value. Ask a person who may replace values to bring it in.",
  repeated_failure: "We couldn't finish this row. Try again.",
  stopped_by_person:
    "You stopped this review. Check the remaining rows before trying again.",
  held_row_has_closed_column: [
    HELD_ROW_REFUSALS.held_row_has_closed_column.reason,
    HELD_ROW_REFUSALS.held_row_has_closed_column.nextStep,
  ].join(" "),
  held_row_cannot_be_used: [
    HELD_ROW_REFUSALS.held_row_cannot_be_used.reason,
    HELD_ROW_REFUSALS.held_row_cannot_be_used.nextStep,
  ].join(" "),
} as const;

export const reviewProgressWords = (row: number) => ({
  open: `Bringing in row ${row}…`,
  held: `Row ${row} is still held.`,
  saved: `Row ${row} is brought in.`,
  partlyKept: `Row ${row} is brought in. Newer values in Asym stayed.`,
  kept: `Row ${row} kept newer values in Asym.`,
  unchanged: `Row ${row} made no changes.`,
  incomplete: `Row ${row} isn't complete.`,
});

export const CLEARANCE_WORDS = {
  happened: "Nobody with Data Tools Manage access has clearance.",
  nextStep:
    "Rows held for review may have nobody who can review them. Give clearance to somebody with Data Tools Manage access.",
} as const;

export const reviewUntil = (deadline: string) =>
  `These rows can be reviewed until ${deadline}. Rows that are still held then are left out.`;

export const reviewEndedOn = (deadline: string) =>
  `These rows could be reviewed until ${deadline}. Rows that are still held will be left out.`;

export const WITHHELD_ROW_WORDS =
  "This row won't be written. Ask someone else to review it.";

export const SOURCE_CONFLICT_WORDS = {
  happened: "The same source ID is used for different people.",
  nextStep:
    "Check the IDs in your file and correct the rows before starting this import.",
} as const;

export const REASON_WORDS: Readonly<
  Record<MatchReason, { readonly happened: string; readonly nextStep: string }>
> = {
  first_name_differs: {
    happened: "A person in Asym has the same details with another first name.",
    nextStep: "Decide if this is the same person.",
  },
  shared_mailbox: {
    happened: "This email address is marked as shared.",
    nextStep: "Decide if this person is already in Asym.",
  },
  email_in_use: {
    happened: "Another person in Asym already uses this email address.",
    nextStep: "Decide if this is the same person.",
  },
  uncertain_match: {
    happened: "This person may already be in Asym.",
    nextStep: "Decide if this is the same person.",
  },
  address_from_service: {
    happened: "This address comes from a change-of-address service.",
    nextStep: "Decide if this person really moved there.",
  },
  archived_by_import: {
    happened: "An Import reversal archived this person.",
    nextStep: "Decide for all rows with this reason together.",
  },
};

export const CHOICE_WORDS: Readonly<Record<RowChoice, string>> = {
  add_as_new: "Add as a new person",
  use_match: "Use the person in Asym",
  leave_out: "Leave out",
};

export const RESTORE_WORDS = {
  choice: "Restore the person in Asym",
  notAllOpen: "Ask somebody who can open all of these people to decide.",
  restored: "Restored: an Import reversal had archived this person.",
} as const;

export const choiceLabel = (
  choice: RowChoice,
  reason?: MatchReason | null,
): string =>
  choice === "use_match" && reason === "archived_by_import"
    ? RESTORE_WORDS.choice
    : CHOICE_WORDS[choice];

export const KEPT_WORDS = "The value in Asym stays.";

export const ADDITION_WORDS = {
  beside: "Will be added beside what is in Asym now.",
  movedHere: "The address in Asym now gets an end date.",
  becomesMain: "Becomes the main one. What is in Asym now stays beside it.",
  householdAlone:
    "This import brings no second person with this household ID, so it makes no household.",
  doNotContact: "This person asked not to be contacted. That stays as it is.",
  replaces: "Replaces what is in Asym now.",
} as const;

export const cameFromRow = (row: number) =>
  `This person came in from row ${row}.`;

export const EMAIL_LEFT_OUT_WORDS = {
  shared:
    "Added without the email address, which another row in your file also has.",
  beforeChoice:
    "If you add this person as new, the email address stays with the person who has it now.",
  beforeGroupChoice:
    "If you add someone as new, any email address already in Asym stays with its current holder.",
  beforeConfirm:
    "The email address stays with the person who has it now. This person is added without it.",
  inResults:
    "Added without the email address, which belongs to somebody already in Asym.",
  inResultsAlone: "Added without the email address.",
} as const;

export const stepWithoutEmail = (nextStep: string) =>
  `${nextStep} ${EMAIL_LEFT_OUT_WORDS.beforeGroupChoice}`;

export const CORRECT_FOR_CHOICE =
  "To use this choice, correct the row in your file.";

export const MATCHED_BY_WORDS = {
  source_id: "Same source ID",
  owner_rule: "Same details",
} as const;

export const CHANGE_WORDS = {
  now: "Now",
  inYourFile: "In your file",
  notUsed: "Not used",
  result: "Result",
} as const;

export const CHECK_STOPPED_WORDS = {
  organization_suspended: {
    happened: SUSPENDED_IMPORT,
    nextStep: "Check the rows again.",
  },
  address_in_too_many_rows: {
    happened: "More than 500 rows have the same email address.",
    nextStep:
      "Remove it from those rows in your file, or ignore the Email column. Then check the rows again.",
  },
  authority_lost: {
    happened: "The person who started this check no longer has permission.",
    nextStep: "Check the rows again.",
  },
  changed_elsewhere: {
    happened: "The file changed while we checked it.",
    nextStep: "Check the rows again.",
  },
  check_out_of_date: {
    happened: "Something changed while we checked the rows.",
    nextStep: "Check the rows again.",
  },
} as const;

const CHECKED_AGAIN =
  "It starts by itself if its check is less than a day old. Otherwise a new import is needed.";

export const READING_CHANGED = {
  happened: "The row of names or the separator was changed after this check.",
  nextStep: "Finish the File step, or go back to what was checked.",
} as const;

export const READING_WORDS = {
  finish: "Finish the File step",
  back: "Go back to what was checked",
  ask: "Ask a person who prepares imports to finish it.",
} as const;

export const WAITING_WORDS = {
  kindOff: `This kind of import is switched off for your ministry. When it's switched on again, we check this import once more. ${CHECKED_AGAIN}`,
  kindUnreadable: `We can't check right now if this kind of import is switched on. When we can, we check this import once more. ${CHECKED_AGAIN}`,
  noCorrection: `Nobody could correct the results of this import yet. When this is ready, we check this import once more. ${CHECKED_AGAIN}`,
  switchPause: `Imports are paused while your ministry moves to Asym. When imports go on again, we check this import once more. ${CHECKED_AGAIN}`,
  afterAnother: "Waiting to start, after another import.",
  afterReversal: "Waiting to start, after an import reversal.",
  afterReview: "Waiting for another job to finish.",
  rightsUnreadable: `We can't check right now if the person who confirmed this import still has permission. When we can, we check this import once more. ${CHECKED_AGAIN}`,
  soon: "This import starts by itself when its turn comes.",
} as const;

export const NOT_STARTED_WORDS = {
  happened: {
    authority_lost:
      "This import could no longer be started with the permission it was confirmed with.",
    changed_elsewhere: "The file or its columns changed after Confirm.",
    check_out_of_date:
      "The check of these rows was out of date when this import could start.",
  },
  nothingAdded: "Nothing was added.",
  nextStep: "Start a new import with your file.",
  otherFile: "Start a new import with another file.",
  askForNew: "Ask a person who prepares imports to start a new one.",
} as const;

const SAVED_STAY = "Rows that are already saved stay.";

const TAKE_BACK = "Prepare reversal is the way to take them back.";

export const END_WORDS = {
  cancel: {
    label: "Cancel import",
    note: "Nothing has been saved yet, and nothing will be.",
  },
  stop: {
    label: "Stop after this batch",
    note: `${SAVED_STAY} ${TAKE_BACK}`,
  },
} as const;

export const CANCEL_TOO_LATE = {
  happened: "This import has started saving rows.",
  nextStep: "You can still stop it.",
} as const;

export const resumeNote = (remaining: number): string =>
  `${remaining === 1 ? "1 row" : `${whole(remaining)} rows`} left. You’ll import ${remaining === 1 ? "it" : "them"} under your name.`;

export const END_BUSY = {
  cancel: "Canceling…",
  stop: "Stopping…",
  resume: "Continuing…",
} as const;

export const ENDED_WORDS = {
  stopping:
    "This import is stopping. We finish the rows that had started, and start no others.",
  cancelled: "This import was canceled before it saved anything.",
  byPerson: "A person stopped this import.",
  kindOff:
    "This import stopped, because this kind of import was switched off for your ministry.",
  failure: "This import stopped because of a problem on our side.",
  notConfirmed:
    "We couldn't confirm whether some rows were saved. If this import goes on, no row is added twice.",
  partSaved: "A part of at least one row was saved.",
  savedStay: SAVED_STAY,
  takeBack: TAKE_BACK,
  nothingSaved: "Nothing was saved.",
} as const;

const NEEDS_OTHER_FILE: ReadonlySet<string> = new Set([
  "file_not_safe",
  "file_infected",
  "upload_out_of_date",
]);

export function nextAfterStop(
  code: string,
  next: string,
  mayPrepare: boolean,
): string {
  if (!mayPrepare) {
    return NOT_STARTED_WORDS.askForNew;
  }

  return NEEDS_OTHER_FILE.has(code) ? NOT_STARTED_WORDS.otherFile : next;
}

export function notStarted(
  code: string,
  { reason, nextStep }: { readonly reason: string; readonly nextStep: string },
  mayPrepare: boolean,
): string {
  const { happened, nothingAdded } = NOT_STARTED_WORDS;
  const own = new Map<string, string>(Object.entries(happened)).get(code);
  const next = own === undefined ? nextStep : NOT_STARTED_WORDS.nextStep;

  return [
    own ?? reason,
    nothingAdded,
    nextAfterStop(code, next, mayPrepare),
  ].join(" ");
}

export const REFUSAL_WORDS: Readonly<
  Record<RowReason, { readonly happened: string; readonly nextStep: string }>
> = {
  value_not_accepted: {
    happened: "A value in this row can't be used.",
    nextStep: "Correct the row in your file.",
  },
  changed_since_check: {
    happened: "Something changed after the check, so this row wasn't added.",
    nextStep: "Start a new import with the rows that weren't added.",
  },
  restriction_not_saved: {
    happened:
      "We didn't add this person, because we couldn't save that they don't want to be contacted.",
    nextStep: "Add them in the People list.",
  },
  restriction_partly_saved: {
    happened:
      "We could save only a part of how this person doesn't want to be contacted. We changed nothing else.",
    nextStep: "Save the rest on their record in the People list.",
  },
  owner_refused: {
    happened: "This person couldn't be added.",
    nextStep: "Add them in the People list.",
  },
  email_taken: {
    happened: "Another person in Asym now uses this email address.",
    nextStep: "Check both people in the People list.",
  },
  row_unfinished: {
    happened: "We couldn't write everything in this row.",
    nextStep: "Check this person in the People list.",
  },
  same_person_in_file: {
    happened: "This person came in from another row.",
    nextStep: "Check the other row in Results.",
  },
  fields_not_editable: {
    happened:
      "The person who confirmed this import can't edit the fields this row needs, so nothing was written.",
    nextStep: "Ask somebody who can edit these fields to import this row.",
  },
  nothing_written: {
    happened: "Nothing to fill in.",
    nextStep: "Check this person in the People list.",
  },
};

const NOT_SAVED_IN_FILE =
  "This row wasn't saved, or only a part of it was. Check it in a new import.";

export const FILE_REASONS: Readonly<Record<RowReason, string>> = {
  same_person_in_file:
    "This person came in from another row. Check the other row in Results.",
  value_not_accepted: "A value in this row can't be used.",
  fields_not_editable:
    "The person who confirmed this import can't edit the fields this row needs, so nothing was written.",
  restriction_not_saved:
    "This row wasn't saved, because we couldn't save that this person doesn't want to be contacted.",
  changed_since_check: NOT_SAVED_IN_FILE,
  restriction_partly_saved: NOT_SAVED_IN_FILE,
  owner_refused: NOT_SAVED_IN_FILE,
  email_taken: NOT_SAVED_IN_FILE,
  row_unfinished: NOT_SAVED_IN_FILE,
  nothing_written: NOT_SAVED_IN_FILE,
};

export const OPEN_ROW_REASONS = {
  unsure:
    "This row may have been saved, or a part of it. Check this person in the People list before you send the row again.",
  stopped: "The import stopped before this row.",
} as const;

export const NOT_WRITTEN_WORDS = REFUSAL_WORDS.row_unfinished;

export const NOT_RESTRICTED_WORDS = {
  happened:
    "We couldn't save that this person doesn't want to be contacted, so we changed nothing.",
  nextStep: "Save it on their record in the People list.",
} as const;

export const NEW_IMPORT_WORDS = {
  title: "New import",
  choose: "What do you want to import?",
  peopleImport:
    "Adds new people from a file and fills in what is missing for people in Asym. It sends no messages and gives nobody access.",
  start: "Start this import",
  chooseFirst: "Choose what you want to import.",
  noKinds: "No kind of import is switched on for you.",
  noKindsNextStep: "Ask Asym about switching one on.",
} as const;

export const STEP_WORDS = {
  steps: "Steps of this import",
  file: "File",
  values: "Values",
  columns: "Columns",
  review: "Review and import",
  toDo: "To do",
  finished: "Finished",
  needsFixing: "Needs fixing",
  notYet: "Not yet",
  fileFirst: "First we need to read your file.",
  lettersFirst: "First confirm the letters in your file.",
  rowFirst: "First confirm the row that names your columns.",
  columnsFirst: "First confirm your columns.",
  confirmed: "This import is confirmed.",
  noPrepare: "You don't have permission to change this.",
  fileUnsaved: "Your choices on the File step aren't saved yet.",
  columnsUnsaved: "Your choices on the Columns step aren't saved yet.",
  valuesUnsaved: "Your choices on the Values step aren't saved yet.",
  reviewUnsaved: "Your choices on the Review and import step aren't saved yet.",
  toFile: "Go to the File step",
  toColumns: "Go to the Columns step",
  toValues: "Go to the Values step",
  toReview: "Go to the Review and import step",
  showToSave: "Switch Hide values off to save them.",
} as const;

export const VALUE_WORDS = {
  heading: "Match your values",
  explain:
    "Match each value to an existing option or leave it out. One choice applies to every row with that value.",
  omitted:
    "Leaving a value out leaves that cell blank. If the field is required, the row will need fixing.",
  changed: "Check the rows again to see how your choices affect this import.",
  check: "Check the rows",
  first: "First check the rows.",
  review: "Review and import",
  source: "Value in your file",
  count: "Rows",
  choice: "Option in Asym",
  choose: "Choose an option",
  leave: "Leave out",
  search: "Search values",
  empty: "No values to match in this column.",
  noResults: "No values match your search.",
  previous: "Previous values",
  next: "Next values",
  loading: "Loading values…",
  failed: "We couldn't load these values.",
  hidden: "Values are hidden.",
  showToMatch: "Switch Hide values off to match them.",
  reload: "Reload the import to see the latest values.",
} as const;

export const matchValueLabel = (source: string, label: string) =>
  `Match ${source} in ${label}`;

export const columnValuesLabel = (label: string) => `Values in ${label}`;

export const rowsWithValue = (rows: number) =>
  rows === 1 ? "1 row" : `${rows} rows`;

export const FILE_WORDS = {
  choose: "Choose your file",
  drop: "Drop your file here",
  accepted: "CSV, TSV, text or Excel (.xlsx) files",
  chooseFile: "Choose a file",
  replace: "Choose another file",
  remove: "Remove",
  chosen: "File chosen",
  removed: "File removed",
  cancel: "Cancel",
  cancelled: "We stopped sending your file.",
  sending: "Sending your file",
  continue: "Continue sending",
  stayHere: "Stay on this step until your file has arrived.",
  connectionLost:
    "We lost the connection. Sending goes on by itself when it's back.",
  cantSendNow:
    "We can't send right now. Sending goes on by itself as soon as it can.",
  goesOn: "Sending goes on.",
  arrived: "Your file has arrived.",
  notSent: "We couldn't send your file for a while. Continue in a few minutes.",
  notSentOffline:
    "We lost the connection for too long. Continue when you're online again.",
  sendAgain: "Send it again from the start",
  notReadAnyMore: "We can't read this file any more. Choose it again.",
  oneFile: "We take one file at a time.",
  notReadable:
    "We can't read this type of file. Choose a CSV, TSV, text or Excel (.xlsx) file.",
  otherSpreadsheet:
    "We can't read this kind of spreadsheet file. Save it as .xlsx.",
  yourFile: "Your file",
  earlierChoice: "Your earlier file choice",
  takeBackChoice: "Use my file choice again",
  closeChoice: "Close my file choice",
  whichSheet: "Which sheet holds the rows to import?",
  sheetNote: "Another sheet means you confirm your columns again.",
  hiddenInFile: "Hidden in the file",
  chooseSheet: "Choose a sheet.",
  readSheet: "Read this sheet",
  formulasNextStep:
    "To import the results, copy the column in Excel and paste it as values.",
  hiddenName: "File name hidden",
  showFullName: "Show full file name",
  shortenName: "Shorten file name",
  checking: "We're checking your file. This page will show it soon.",
  nameRow: "Which row names your columns?",
  nameRowNote: "Rows above it are left out. Long numbers are hidden here.",
  chooseRow: "Choose the row that names your columns.",
  separator: "What separates the values?",
  separatorUnknown: "We couldn't tell what separates the values in this file.",
  separatorNote:
    "We read the whole file again when you choose another separator.",
  otherSeparator: "Read the file with this separator",
  separatorWrong: "We can't read this file with this separator.",
  separatorWrongNextStep: "Choose another separator.",
  withheld: "This file has a column you can't see.",
  withheldNextStep:
    "Choose the separator the file was read with before, or choose another file.",
  firstRows: "First rows",
  comma: "Comma",
  semicolon: "Semicolon",
  tab: "Tab",
  takeRow: "Use this row",
  noRows: "This file has no rows to add.",
  noRowsNextStep: "Choose another file.",
  readAgain: "Read the file again",
  wasRead: "We have read your file.",
  found: "What we found in your file",
  allRows: "All rows in the file",
  dataRows: "Data rows",
  columns: "Columns",
  sheet: "Sheet",
  text: "Letters",
  letters: "Do these letters look right?",
  lettersNote:
    "This file doesn't say how its letters are stored. These are some of the values we weren't sure about.",
  lettersWrong:
    "If they look wrong, save the file again as CSV UTF-8. Then choose it here.",
  lettersHidden:
    "You can't check letters while values are hidden. Switch Hide values off to see them.",
  lettersRight: "Yes, they look right",
  idsToRepair: "IDs that need fixing",
  workbookValues: "IDs and postal codes to check",
} as const;

export const SENDING_STOPPED = {
  happened: "This import changed, so we stopped sending your file.",
  nextStep: "Look at what is here now before you choose a file again.",
} as const;

export const ARRIVED_BEFORE_CANCEL = {
  happened: "Your file had already arrived when you stopped it.",
  nextStep: "Choose another file if you don't want to use this one.",
} as const;

export const SECOND_STOPPED = {
  happened:
    "Your first file had already arrived, so we stopped sending the second one.",
  nextStep: ARRIVED_BEFORE_CANCEL.nextStep,
} as const;

export const FILE_STATE_WORDS = {
  waiting: {
    happened: "This file is waiting for the File safety check.",
    nextStep: "You can leave this page.",
  },
  reading: {
    happened: "We're reading your file.",
    nextStep: "You can leave this page.",
  },
  asleep: {
    happened: "We stopped before we had read your whole file.",
    nextStep: "Read the file again.",
  },
  notChecked: {
    happened: "We stopped before the File safety check was finished.",
    nextStep: "Read the file again.",
  },
  hiddenSheet: {
    happened: "The only sheet in this file with rows is hidden.",
    nextStep: "Choose the sheet to import.",
  },
  emptySheet: {
    happened: "This sheet has no rows to add.",
    nextStep: "Choose another sheet.",
  },
  tooMuch: {
    happened:
      "This file has too many rows or columns, or one value or row is too long.",
    nextStep:
      "Choose another separator, or look for a quotation mark that never closes.",
  },
} as const;

export const FILE_STOPPED_WORDS = {
  organization_suspended: {
    happened: SUSPENDED_IMPORT,
    nextStep: "Read the file again.",
  },
  file_being_checked: {
    happened: "The File safety check looked at this file again.",
    nextStep: "Read the file again.",
  },
  authority_lost: {
    happened:
      "The person who asked us to read this file no longer has permission.",
    nextStep: "Read the file again.",
  },
  changed_elsewhere: {
    happened: "Something changed while we read your file.",
    nextStep: "Read the file again.",
  },
  not_switched_on: {
    happened: "People import was switched off before we had read your file.",
    nextStep: "Ask Asym about switching this on.",
  },
  unexpected_failure: {
    happened: "We couldn't read your file because of a problem on our side.",
    nextStep: "Read the file again.",
  },
} as const;

export const ENCODING_WORDS = {
  "utf-8": "Unicode (UTF-8)",
  "utf-16le": "Unicode (UTF-16)",
  "utf-16be": "Unicode (UTF-16)",
  "windows-1252": "Western European (Windows-1252)",
} as const;

export const sheetNumber = (ordinal: number) => `Sheet ${ordinal}`;

export const ONE_SHEET = "This type of file has one sheet.";

export const COLUMN_WORDS = {
  confirm: "Confirm your columns",
  confirmNote:
    "Confirm each match. You can leave out columns where you see that choice. We save each choice when you finish it.",
  confirmRestriction: "Confirm the restriction for",
  restrictionLocked: "Ask someone who can edit restrictions to confirm",
  repeatedRestriction:
    "hold the same restriction. Keep just one of these columns in the file and choose the file again.",
  keepRestriction: "A restriction must stay with its own field.",
  selectUndecided: "Select all undecided columns",
  leaveOut: "Leave out",
  leftOut: "Left out",
  required: "Your file needs a column for each of these:",
  confirmEach: "Confirm each column first.",
  examples: "Examples",
  chooseField: "Choose a field",
  chooseAnother: "Choose another field",
  field: "Field in Asym",
  searchField: "Search the fields",
  noFields: "There is no field in Asym that you can edit.",
  lostField: "You can't edit the field that was chosen for this column.",
  lostFieldShort: "a field you can't edit",
  whyLeaveOut: "Why do you leave it out?",
  whyLeaveThem: "Why do you leave them out?",
  leaveSeveral: "Leave out several columns",
  whichColumns: "Columns",
  leaveThem: "Leave these columns out",
  chooseBoth: "Choose the columns and one reason.",
  beforeNext: "Before you can go on",
  sayAddresses: "Say if the addresses come from a change-of-address service.",
  saySource: "Say which system the IDs come from.",
  addressSource: "Do these addresses come from a change-of-address service?",
  addressSourceNote: "If they do, you decide about each person yourself.",
  fromService: "Yes",
  notFromService: "No",
  answerFirst: "Answer this question first.",
  next: "Check the rows",
  checking: "Checking the rows…",
  inBackground: "We're checking your rows. You can leave this page.",
  notStarted:
    "This check hasn't started yet. You can leave this page, or ask for the check again.",
  finished: "Your rows are checked.",
  bySource: "Remember matches by source",
  fileSource: "Where did this file come from?",
  fileSourceNote:
    "Choose a system to see its saved matches or name a new one. You can skip this for a one-time file.",
  rememberedConfirm: "Confirm remembered matches",
  rememberedNote:
    "Use these matches and the saved value choices for this source. Check any remaining questions before continuing.",
  whichSource: "Which system do these IDs come from?",
  whichSourceNote:
    "The same ID can belong to different people in different systems.",
  anotherSource: "Another system",
  sourceName: "Name of the system",
  chooseSource: "Choose the system these IDs come from.",
  nameSource: "Enter the name of the system.",
  changedMeanwhile: "Somebody changed these choices meanwhile.",
  showSaved: "Show the saved choices",
  saveMine: "Save my choices",
  notSavedNextStep:
    "Your choices are still here, but they aren't saved. Save them now or show the saved choices.",
  notSavedYet: "Not saved yet.",
  noLongerFits: "A choice that wasn't saved doesn't fit this import any more.",
  signedOutBefore: "You were signed out before we saved this.",
  maybeLost: "Your last choice may not be saved.",
  lookAgain: "Look at the saved choices and choose again if yours is missing.",
  saving: "Saving your choices…",
  allSaved: "Your choices are saved.",
  startAgain: "The file or its row of names changed. Choose again.",
  keptApart:
    "Your earlier choices aren't saved. They stay here until you close them.",
  yourChoices: "Your choices",
  fitAgain: "These still fit:",
  fitNoMore: "This doesn't fit the columns there are now:",
  takeBack: "Use my choices again",
  closeKept: "Close my choices",
} as const;

export const REVIEW_WORDS = {
  choosePerson: "Choose a person",
  counts: "What this import will do",
  notWrittenFields: "Fields that aren't written",
  leftOutColumns: "Columns left out",
  rows: "Rows in your file",
  fixInFile: "Fix problem cells here or correct your file and choose it again.",
  notYet: "You can't start this import yet.",
  checkFirst:
    "Something changed since the last check. Check the rows again to see the new numbers.",
  noRun: "You don't have permission to start this import.",
  noRunNextStep: "Ask a person who may start imports.",
  endUnchecked: "We couldn't check if you may cancel or stop this import.",
  runUnchecked: "We couldn't check if you may start this import.",
  starting: "Starting this import…",
  checkAgain: "Check the rows again",
  showMore: "Show more rows",
  search: "Search these rows",
  searchHidden:
    "You can't search while values are hidden. Switch Hide values off to search.",
  problem: "Problem",
  everyProblem: "All problems",
  reason: "Reason",
  everyReason: "All reasons",
  byReason: "Decide all rows with the same reason",
  inAsym: "In Asym",
  noPerson: "There is no single person to compare with.",
  ifMatched: "If you use the person in Asym",
  field: "Field",
  empty: "Empty",
  removed: "Removed",
  noChange: "Nothing changes.",
  changes: "Changes",
  yourDecision: "Your decision",
  changeDecision: "Change this decision",
  keepDecision: "Keep this decision",
  decidedByOther:
    "Somebody else decided this row while you were looking at it.",
  decideAgain: "Decide again, or keep their decision.",
  decidedByYou: "You already decided this row.",
  decideAgainYours: "Decide again, or keep your decision.",
  checkedAgain: "Your file was checked again. Look at the new numbers first.",
  askToCheck: "Ask a person who prepares imports to check the rows again.",
  fewerValues: "Show fewer values",
  back: "Go back",
  whatChanged: "What changed since the last check",
  newCheck: "This import hasn't started. Your rows need a new check first.",
  saveFirst: "Save them there before you start this import.",
  closeFirst: "Close your earlier choices before you start this import.",
  changeLater: "You can change each decision until you start the import.",
} as const;

export const leftOutOfDownload = (heading: string) =>
  `${heading}: This value doesn't fit in a spreadsheet, so it isn't in this file. You can see it in Review.`;

export const CORRECTION_WORDS = {
  yourValue: "Your value",
  savedValue: "Saved value",
  copyYourValue:
    "A colleague changed this import. You can copy your value and review the checked rows.",
  saveYours: "Save my value",
  dismissYours: "Dismiss my edit",
  finishFirst: "Finish your unsaved edit first.",
  onlyThisGroup: "Only rows in this group.",
  everyDownloadGroup:
    "Includes rows that need fixing, were left out or are held for review.",
  rowsAfterEnd:
    "Includes rows that weren't saved, were left out or are held for review.",
  goOnFirst: "Go on with this import to bring in the rows it didn't reach.",
  sendAgain: "Send these rows in a new import.",
  downloadHolds:
    "The spreadsheet contains only file values and a reason for each row.",
  preparingDownload: "Preparing download…",
  notDownloaded: "The rows couldn't be downloaded.",
  downloadAgain: "Try the download again.",
  previousRows: "Previous rows",
  nextRows: "Next rows",
  accessChanged: "Your access to these rows changed.",
  checkAccess: "Refresh to check your access.",
  startFromFile:
    "Start again from the original file. I understand that saving these settings will set aside all saved fixes and put excluded rows back for review.",
  tickToSave:
    "To save your choices, tick the box to start again from the original file.",
  fixSaved: "Fix saved. Check the rows again when you finish.",
  fixUndone: "Last fix taken back.",
  putBack: "Row put back.",
  changeSaved: "Your change was saved.",
  seeLatest: "Refresh to see the latest rows.",
  checkLatest: "Check the latest rows before trying again.",
  undoLast: "Take back the last fix",
  findAndReplace: "Find and replace",
  findWhere: "Search all problem cells in one column, including other pages.",
  row: "Row",
  column: "Column",
  valueInFile: "Value in your file",
  leaveOut: "Leave out",
  find: "Find",
  replaceWith: "Replace with",
  wholeCell: "Whole cell",
  matchCase: "Match case",
  countChanges: "Count changes",
  noChanges: "No cells would change.",
  allLikeThis: "All like this",
  gridHelp:
    "Press Enter on a value to edit it. Press Enter to save or Escape to cancel. “All like this” leaves out every row with that problem in the same column. Open a row's details below the grid to check the other values and see how to fix it.",
  problemCells: "Problem cells",
} as const;

export const DUPLICATE_WORDS: Readonly<
  Record<
    DuplicateKind,
    { readonly happened: string; readonly nextStep: string }
  >
> = {
  possible_duplicate: {
    happened: "This may be a person who was already in Asym.",
    nextStep: "Look at both records",
  },
  likely_spouses: {
    happened: "This person and a person in Asym are likely spouses.",
    nextStep: "Look at both records",
  },
};

export const FILING_ACCESS_LOST =
  "The list of possible duplicates wasn't finished because the person who confirmed this import lost access. The people you added stay added.";

export const FILING_UNFINISHED =
  "The list of possible duplicates wasn't finished. The people you added stay added.";

export const DUPLICATE_UNFINISHED =
  "The check for a possible duplicate wasn't finished for this person.";

export const FILING_WORDS =
  "The list of possible duplicates isn't finished yet. The people you added stay added.";

export const reversalUntil = (deadline: string, hint?: string) =>
  hint === undefined
    ? `You can reverse this import until ${deadline}.`
    : `You can reverse this import until ${deadline} (${hint}).`;

export const RESULT_WORDS = {
  progress: "Progress",
  results: "Results",
  resume: "Go on with this import",
  added: "Added",
  notAdded: "Not added",
  filledIn: "Filled in",
  notFilledIn: "Not filled in",
  waiting: "Still to do",
  notReached: "Not reached",
  partlySaved: "Partly saved",
  noResult: "No result",
  others: "Rows this import didn't add",
  othersWithUpdates: "Rows this import didn't add or change",
  showEach: "Show each row",
  hideEach: "Hide the rows",
  nothingLeft: "Nothing needs your attention.",
  someRows: "Some rows weren't added or changed. See the results below.",
  seeResults: "See the results below.",
  lookAgain: "Look again",
  duplicatesListed: "The list of possible duplicates is finished.",
  viewPeople: "View these people",
} as const;

export const OUTCOME_TITLES = {
  added: RESULT_WORDS.added,
  not_added: RESULT_WORDS.notAdded,
  filled_in: RESULT_WORDS.filledIn,
  not_filled_in: RESULT_WORDS.notFilledIn,
  kept: GROUP_WORDS.kept,
} as const satisfies Readonly<Record<RowOutcome, string>>;

export const RESULTS_DOWNLOAD_WORDS = {
  title: "Download the results",
  about: "The file lists the results you can export.",
  which: "Which results?",
  all: "All results",
  excel: "Download for Excel",
  csv: "Download as CSV",
  preparing: "Preparing download…",
  notDownloaded: "The results couldn't be downloaded.",
  again: "Try the download again.",
} as const;

export const RESULTS_FILE_WORDS = {
  sheet: "Import results",
  row: "Row",
  result: "Result",
  details: "Details",
  person: "Person",
  link: "Link",
  notComplete:
    "We couldn't write everything in this row. Check this person in the People list.",
} as const;

export const ENDED_TITLES = {
  done: "This import is finished.",
  needs_attention: "This import needs attention.",
  stopped: "This import was stopped.",
  failed: "This import couldn't be finished.",
} as const satisfies Partial<Record<ImportStatus, string>>;

export const PAGE_WORDS = {
  followOnly:
    "You can follow this import. Preparing and confirming need Data Tools Manage access.",
  hiddenName: "Import name hidden",
  hiddenValues: "Values hidden",
  loading: "Loading this import…",
  notLoaded: "We couldn't load this import.",
  notRefreshed: "We can't refresh this import right now.",
  notRefreshedNote: "What you see here may be out of date.",
  tryAgain: "Try again",
  notKnown: "We didn't get an answer. Try again: nothing happens twice.",
  notDone: "We couldn't do this.",
  showsLatest:
    "This page now shows the latest version. Look at it before you go on.",
  saved: "Your change is saved. This page will show what comes next.",
  maybeLost: "A change you made may not be saved.",
  lookAgain: "Look at this import, and make the change again if it's missing.",
  askPreparer:
    "You can't prepare this import any more. If your change is missing, ask a person who prepares imports to make it.",
  afterStart:
    "This import has started. If your change is missing, make it on this page or on the saved record.",
  goOn: "Go on with what is saved",
  beingPrepared: "Someone in your ministry is preparing this import.",
} as const;

export const mappingGone = (name: string): string =>
  `We can't find “${name}” any more.`;

export const DISCARD_WORDS = {
  discard: "Discard draft",
  ask: "Discard this draft?",
  consequences:
    "You cannot reopen this draft or use its file again. Asym keeps a summary and the history of changes. Nothing will be imported.",
  keep: "Keep draft",
  changed: "This import changed while this question was open.",
  lookFirst: "Keep the draft to look at the change first.",
  notAnyMore: "You can't discard this draft any more.",
  closed: "Draft discarded",
  manual: "A staff member discarded this draft. Nothing was imported.",
  expired:
    "Asym discarded this draft after 14 days without changes. Nothing was imported.",
} as const;

export const NAME_WORDS = {
  rename: "Rename import",
  name: "Import name",
  save: "Save name",
  saving: "Saving the name…",
  cancel: "Cancel",
  saved: "The new name is saved.",
  needed: "A name is needed.",
  tooLong: `A name can have at most ${NAME_LENGTH} characters.`,
} as const;

export const DATE_FORMAT_WORDS: Readonly<Record<DateFormat, string>> = {
  year_first: "Year first",
  day_first: "Day first",
  month_first: "Month first",
  month_word: "Month as a word",
};

const IDENTIFIER_WORDS: Readonly<Record<IdentifierHeader, string>> = {
  ssn: "Social Security numbers",
  sin: "Social Insurance Numbers",
  card_number: "card numbers",
  card_security_code: "card security codes",
  bank_account: "bank account numbers",
  passport: "passport numbers",
};

export const REPAIR_WORDS = {
  scientific: PROBLEM_WORDS.scientific_id.nextStep,
  decimal: PROBLEM_WORDS.decimal_id.nextStep,
  lostZeros: PROBLEM_WORDS.lost_zeros.nextStep,
} as const;

export const RULE_WORDS = {
  dateFormat: "How to read these dates",
  dateBothWays: "These dates can be read in more than one way.",
  dateMixed: "This column holds more than one date format.",
  dateMixedNote: "Rows with another format than yours will need fixing.",
  dateNextStep: "Choose the way that fits your file.",
  noDates: "We found no full date in this column.",
  noDatesNextStep: "Leave this column out, or write full dates in your file.",
  country: "Country of these phone numbers",
  countryNote: "Used for numbers that don't start with +.",
  chooseCountry: "Choose a country",
  countryNeeded: "Choose the country of these phone numbers.",
  searchCountry: "Search countries",
  blankTokens: "Treat as blank",
  blankTokensNote: "Cells with this text import as blank.",
  otherToken: "Other text",
  addToken: "Add",
  tokenNotAdded: "Add this text or clear it.",
  uncheckRestriction:
    "Treating this text as blank could hide a restriction. Uncheck the marked values to continue.",
  somethingElse: "This is something else",
  reason: "Why it's something else",
  reasonNote: "Your name and the date are kept with this reason.",
  reasonNeeded: "Say why this is something else.",
  reasonHidden: "Reason hidden",
  newReason: "Write a new reason",
  overrides: "Columns somebody checked",
} as const;

const whole = (count: number) => count.toLocaleString("en-US");

export const fieldUse = (field: string): string => `Use as ${field}`;

const cellsIn = (count: number) =>
  `${whole(count)} ${count === 1 ? "cell" : "cells"}`;

const inWords = new Intl.ListFormat("en-US");

const namedRows = ({ count, rows }: FoundRows): string => {
  const more = count - rows.length;
  const named = rows.map(whole);

  return `${count === 1 ? "Row" : "Rows"} ${inWords.format(more > 0 ? [...named, `${whole(more)} more`] : named)}`;
};

export interface Advice {
  readonly happened: string;
  readonly nextStep: string;
}

const REFUSED_WORDS: Readonly<
  Record<RefusedColumn["because"], (numbers: string) => Advice>
> = {
  name: (numbers) => ({
    happened: `This column's name says it holds ${numbers}.`,
    nextStep: "Leave it out: Asym never takes these.",
  }),
  above: (numbers) => ({
    happened: `A row above says that this column holds ${numbers}.`,
    nextStep:
      "Choose that row if it names your columns, or take it out of your file.",
  }),
  around: (numbers) => ({
    happened: `Names near this column say that it holds ${numbers}.`,
    nextStep:
      "If it holds something else, give the column another name in your file.",
  }),
};

export const refusedColumn = ({ kind, because }: RefusedColumn): Advice =>
  REFUSED_WORDS[because](IDENTIFIER_WORDS[kind]);

export interface ProtectedColumn {
  readonly name: string;
  readonly because: RefusedColumn["because"];
}

function clearProtected(columns: readonly ProtectedColumn[]): string {
  const taken = columns.flatMap(({ name, because }) =>
    because === "name" ? [name] : [],
  );

  const renamed = columns.flatMap(({ name, because }) => {
    if (because === "name") {
      return [];
    }

    return because === "above" ? [`the heading above ${name}`] : [name];
  });

  if (taken.length === 0) {
    return `Rename ${inWords.format(renamed)} in your file`;
  }

  const takeOut = `Take ${inWords.format(taken)} out of your file`;

  return renamed.length === 0
    ? takeOut
    : `${takeOut} and rename ${inWords.format(renamed)}`;
}

export const isMovedRow = ({ code }: Pick<Problem, "code">): boolean =>
  code === "shifted_row" || code === "number_for_word";

export const problemWords = (
  problem: Pick<Problem, "cells" | "code">,
  label: string,
  protectedColumns: readonly ProtectedColumn[] = [],
): Advice => {
  const { code, cells } = problem;
  const { happened, nextStep: general } = PROBLEM_WORDS[code];

  const nextStep =
    isMovedRow(problem) && protectedColumns.length > 0
      ? movedNextStep(clearProtected(protectedColumns))
      : general;

  if (cells !== undefined) {
    return {
      happened: `This row has ${cellsIn(cells.found)} and the row of names has ${whole(cells.named)}.`,
      nextStep,
    };
  }

  return code === "number_for_word"
    ? { happened: `A number stands where ${label} should be.`, nextStep }
    : { happened, nextStep };
};

const doubtfulNumbers = (kinds: ColumnDoubt["kinds"]): string => {
  if (kinds.length > 1) {
    return "card or Social Security";
  }

  return kinds.includes("ssn") ? "Social Security" : "card";
};

const doubtfulValues = ({ kinds, ...found }: ColumnDoubt): string =>
  found.count === 1
    ? `${namedRows(found)} holds a value that looks like a ${doubtfulNumbers(kinds)} number.`
    : `${namedRows(found)} hold values that look like ${doubtfulNumbers(kinds)} numbers.`;

export const doubtfulColumn = (doubt: ColumnDoubt): Advice => ({
  happened: doubtfulValues(doubt),
  nextStep: "Leave this column out unless you know it's something else.",
});

export const shortenedIds = (found: FoundRows): string =>
  `${namedRows(found)} ${found.count === 1 ? "holds an ID" : "hold IDs"} that a spreadsheet program shortened, like 1.23E+05.`;

export const decimalIds = (found: FoundRows): string =>
  `${namedRows(found)} ${found.count === 1 ? "holds an ID" : "hold IDs"} saved with decimals, like 1001.0.`;

export const paddedNumbers = (found: FoundRows, postal: boolean): Advice => ({
  happened: `${namedRows(found)} ${found.count === 1 ? "has" : "have"} ${postal ? "a postal code" : "an ID"} with leading zeros that Excel shows but did not save.`,
  nextStep:
    "Format the column as text in Excel and put the zeros back before saving the file.",
});

export const idsWithoutZeros = ({
  length,
  ...found
}: FoundRows & { readonly length: number }): string =>
  `${namedRows(found)} ${found.count === 1 ? "holds an ID that lost its" : "hold IDs that lost their"} leading zeros: the full IDs have ${length} digits.`;

export const somebodySaid = ({
  yours,
  day,
}: {
  readonly yours: boolean;
  readonly day: string;
}): string =>
  `${yours ? "You" : "A colleague"} said on ${day} that this is something else.`;

export const savedChoiceIs = (saved: readonly string[]): string =>
  `Saved choice: ${saved.join(", ") || "none"}.`;

export const datesNotRead = (unread: number, readable: number): string =>
  `Can't read ${whole(unread)} of ${whole(readable)} dates.`;

export const blankTokensChosen = (count: number): string =>
  count === 0
    ? RULE_WORDS.blankTokens
    : `${RULE_WORDS.blankTokens}: ${whole(count)} chosen`;

export const tokenAdded = (token: string): string => `Added: ${token}`;

export const mostTokens = (count: number): string =>
  `You can choose up to ${whole(count)} texts.`;

export const dateReadAs = (cell: string, reads: string): string =>
  `${cell} is read as ${reads}`;

export const rowName = (row: number): string => `Row ${whole(row)}`;

export const valuesIn = (count: number): string =>
  count === 1 ? "1 value" : `${whole(count)} values`;

export const valuesShown = (count: number, page?: number): string => {
  const shown = `${valuesIn(count)} shown.`;

  return page === undefined ? shown : `${shown} Page ${whole(page)}.`;
};

export const columnName = (column: number): string => `Column ${whole(column)}`;

const SI_STEP = 1000;
const UNITS = ["KB", "MB", "GB"] as const;

const fileSize = (bytes: number): string => {
  let unit = SI_STEP;
  let name: (typeof UNITS)[number] = "KB";

  for (const next of UNITS.slice(1)) {
    if (bytes < unit * SI_STEP) {
      break;
    }

    unit *= SI_STEP;
    name = next;
  }

  return `${(bytes / unit).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${name}`;
};

export const sizeLimit = (bytes: number): string => `Up to ${fileSize(bytes)}`;

export const sizeLimits = (
  bytes: number,
  excelBytes: number,
  rows: number,
): string =>
  `${sizeLimit(bytes)}. Excel files up to ${fileSize(excelBytes)}. Up to ${whole(rows)} rows below the header row.`;

export const formulasFound = (count: number): string =>
  `${count === 1 ? "1 cell holds" : `${whole(count)} cells hold`} a formula. We import the formula, not its result.`;

export const sentOf = (received: number, total: number): string =>
  `${fileSize(received)} of ${fileSize(total)} sent.`;

export const rowsFinished = (done: number, rows: number): string =>
  `${whole(done)} of ${whole(rows)} ${rows === 1 ? "row" : "rows"} finished`;

export const notOpenRows = (group: ReviewGroup, count: number): string => {
  if (group === "needs_decision") {
    return count === 1
      ? "1 more row needs somebody who can open this person."
      : `${whole(count)} more rows need somebody who can open these people.`;
  }

  return count === 1
    ? "1 more row is about a person you can't open."
    : `${whole(count)} more rows are about people you can't open.`;
};

const rowsIn = (count: number): string =>
  `${whole(count)} ${count === 1 ? "row" : "rows"}`;

export const savingRows = (done: number, rows: number): string =>
  `Saving ${whole(done)} of ${rowsIn(rows)}`;

const cellsCounted = (count: number): string =>
  `${whole(count)} ${count === 1 ? "cell" : "cells"}`;

export const rowsDownload = (count: number): string =>
  `Download ${rowsIn(count)}`;

export const unsavedEdit = (row: number, column: number): string =>
  `Your unsaved edit for row ${whole(row)}, column ${whole(column)}`;

export const putRowBack = (row: number): string => `Put row ${whole(row)} back`;

export const leaveOutRow = (row: number): string =>
  `Leave out row ${whole(row)}`;

export const heldRowLeftOut = (row: number): string =>
  `${rowName(row)} is left out. Nothing changed for this person.`;

export const leaveOutAlike = (label: string, column: number): string =>
  `All like this. Leave out all rows with this problem in ${label}, column ${whole(column)}`;

export const rowsNowLeftOut = (count: number): string =>
  count === 1 ? "One row left out." : `${rowsIn(count)} left out.`;

export const rowDetails = (row: number): string => `${rowName(row)} details`;

export const cellName = (label: string, row: number): string =>
  `${label}, row ${whole(row)}`;

export const columnChoice = (label: string, column: number): string =>
  `${label} (column ${whole(column)})`;

export const replaceIn = (count: number): string =>
  `Replace in ${cellsCounted(count)}`;

export const cellsWillChange = (count: number): string =>
  `${cellsCounted(count)} will change.`;

export const tooManyToReplace = (count: number): string =>
  `${cellsCounted(count)} ${count === 1 ? "matches" : "match"}. This change is too large to save at once. Narrow the search or split the file.`;

export const rowsToAdd = (count: number): string =>
  `${rowsIn(count)} to add below this row.`;

export const rowsShown = (count: number, more: boolean): string => {
  const shown = count === 0 ? "No rows shown." : `${rowsIn(count)} shown.`;

  return more ? `${shown} More rows are below.` : shown;
};

export const rowsToFix = (count: number): string =>
  `${rowsIn(count)} ${count === 1 ? "needs" : "need"} fixing`;

export const rowsToDecide = (count: number): string =>
  `${rowsIn(count)} ${count === 1 ? "needs" : "need"} your decision`;

export const alsoFromService = (count: number): string =>
  count === 1
    ? "1 of these rows also has an address from a change-of-address service."
    : `${whole(count)} of these rows also have an address from a change-of-address service.`;

export const allValues = (count: number): string =>
  `Show all ${whole(count)} values`;

export const decisionMade = (choice: string): string => `Decision: ${choice}`;

export const rowsDecided = (count: number, choice: string): string =>
  `${rowsIn(count)} decided: ${choice}.`;

export const rowDecided = (row: number, choice: string): string =>
  `${rowName(row)} decided: ${choice}.`;

export const choiceForRows = (choice: string, count: number): string =>
  `${choice}: ${rowsIn(count)}`;

export const askForRows = (count: number): string =>
  count === 1 ? "Decide 1 row?" : `Decide ${whole(count)} rows?`;

export const reasonDecided = ({
  decided,
  others,
  notPossible,
}: {
  readonly decided: number;
  readonly others: number;
  readonly notPossible: number;
}): string => {
  const said = [
    decided > 0 ? `${rowsIn(decided)} decided.` : undefined,
    others > 0
      ? `Somebody else decided ${rowsIn(others)} meanwhile.`
      : undefined,
    notPossible > 0
      ? `This choice isn't possible for ${rowsIn(notPossible)}. Decide ${notPossible === 1 ? "it" : "them"} one by one.`
      : undefined,
  ].filter((sentence) => sentence !== undefined);

  return said.length === 0 ? "No row was left to decide." : said.join(" ");
};

export const choiceNotPossible = (fields: readonly string[]): string => {
  if (fields.length === 0) {
    return "The values in this row can't be used for this choice.";
  }

  return fields.length === 1
    ? `The value for ${fields[0]} can't be used for this choice.`
    : `The values for ${inWords.format(fields)} can't be used for this choice.`;
};

export const willNotBeWritten = (field: string): string =>
  `Won't be written: you can't edit ${field}`;

export const rowNotWritten = (fields: readonly string[]): string =>
  `This row won't be written: you can't edit ${inWords.format(fields)}.`;

export const rowsNotWritten = (count: number): string =>
  count === 1
    ? "1 row won't be written, because you can't edit a field it needs."
    : `${whole(count)} rows won't be written, because you can't edit a field they need.`;

export const wasNotWritten = (field: string): string =>
  `Not written: ${field}. The person who confirmed this import can't edit it.`;

function rowsBetween(firstRow: number, lastRow?: number | null): string {
  if (lastRow === firstRow) {
    return `in row ${whole(firstRow)}`;
  }

  return lastRow === null || lastRow === undefined
    ? `from row ${whole(firstRow)} on`
    : `from row ${whole(firstRow)} to row ${whole(lastRow)}`;
}

export const lostWhileWriting = (
  field: string,
  firstRow: number,
  lastRow?: number | null,
): string =>
  `Not written ${rowsBetween(firstRow, lastRow)}: ${field}. The person importing ${lastRow === firstRow ? "this row" : "these rows"} couldn't edit this field.`;

export const columnSentence = (
  names: readonly string[],
  before = "",
  after = ".",
) => ({
  before,
  names,
  after,
});

export const confirmFields = (columns: readonly string[]) =>
  columnSentence(columns, "Confirm the field, choose another or leave out: ");

export const chooseFields = (columns: readonly string[]) =>
  columnSentence(columns, "Choose a field or leave out: ");

export const sayWhyLeftOut = (columns: readonly string[]) =>
  columnSentence(columns, "Say why you leave out ");

export const answerUnder = (columns: readonly string[]) =>
  columnSentence(columns, "Answer the questions under ");

export const usedTwice = (columns: readonly string[], field: string) =>
  columnSentence(
    columns,
    "",
    ` ${columns.length === 2 ? "both" : "all"} use ${field}. Only one column can.`,
  );

export const columnParts = (names: readonly string[]) =>
  inWords.formatToParts(names);

export const moreColumns = (count: number) => `${whole(count)} more`;

export const alsoWrittenAs = (spellings: readonly string[], others: number) => {
  const more = others - spellings.length;
  const quoted = spellings.map((spelling) => `“${spelling}”`);

  return columnSentence(
    more > 0 ? [...quoted, moreColumns(more)] : quoted,
    "Also written as ",
    "",
  );
};

export const showMoreSpellings = (count: number) => `Show ${whole(count)} more`;

export const showMoreSpellingsFor = (source: string, count: number) =>
  `${showMoreSpellings(count)} for ${source}`;

export const showFewerSpellings = "Show fewer";

export const showFewerSpellingsFor = (source: string) =>
  `${showFewerSpellings} for ${source}`;

export const noColumnFor = (fields: readonly string[]): string =>
  `No column is used for ${inWords.format(fields)}.`;

export const lockedColumnLabel = ({
  kind,
  label,
}: Pick<PeopleField, "kind" | "label">): string =>
  kind === "restriction" ? "a restriction" : label;

export const lockedRequired = (fields: readonly string[]): string =>
  `You can't edit ${inWords.format(fields)}. Every person in the file needs it, so ask somebody who can edit it.`;

export const columnsLeftOut = (count: number): string =>
  `${whole(count)} ${count === 1 ? "column is" : "columns are"} left out.`;

export const aboutColumns = (columns: readonly string[]): string =>
  `Columns: ${inWords.format(columns)}`;

export const aboutFields = (fields: readonly string[]): string =>
  `Fields: ${inWords.format(fields)}`;

export const cannotResumeWithout = (fields: readonly string[]): Advice => ({
  happened: `You can't edit ${inWords.format(fields)}, so you can't go on with this import.`,
  nextStep: "Ask someone who can.",
});

export const cannotResumeReplacing = (fields: readonly string[]): Advice => ({
  happened: `You can't go on with this import, because we can no longer replace values in ${fields.length === 0 ? "one of its fields" : inWords.format(fields)}.`,
  nextStep: "Start a new import with the rows that are left.",
});

export const cannotConfirmWithout = (fields: readonly string[]): Advice => ({
  happened: `You can't edit ${inWords.format(fields)}, so you can't start this import.`,
  nextStep: "Ask somebody who can edit it to start this import.",
});

export const restrictionsNotSaved = (fields: readonly string[]): string =>
  `Your file says yes under ${inWords.format(fields)}. We didn't save that.`;

export const peopleFit = (count: number): string =>
  `${whole(count)} people in Asym fit this row.`;

export const addPeople = (count: number): string =>
  count === 1 ? "Add 1 person" : `Add ${count.toLocaleString("en-US")} people`;

export const valuesToClear = (field: string): string =>
  `Stored values that will be cleared in ${field}`;

export const valuesToChange = (field: string): string =>
  `Existing values that will change in ${field}`;

export const groupChanged = (
  label: string,
  before: number,
  now: number,
): string => `${label}: ${whole(before)} before, ${whole(now)} now`;

function zoneNamed(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()
      .timeZone;
  } catch {
    return "UTC";
  }
}

export const dayIn = (moment: string, timeZone: string): string =>
  new Date(moment).toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: zoneNamed(timeZone),
  });

function zoneName(
  moment: Date,
  timeZone: string,
  timeZoneName: "long" | "longGeneric" = "long",
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName,
  }).formatToParts(moment);

  return parts.find(({ type }) => type === "timeZoneName")?.value ?? timeZone;
}

function momentIn(
  moment: Date,
  timeZone: string,
  zone = zoneName(moment, timeZone),
): string {
  const date = moment.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  });

  const time = moment
    .toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    })
    .replaceAll(/\s/gu, " ");

  return `${date}, ${time} ${zone}`;
}

export function reversalMoment(deadline: string, timeZone: string): string {
  const moment = new Date(deadline);
  const zone = zoneNamed(timeZone);
  const generic = zoneName(moment, zone, "longGeneric");

  return momentIn(
    moment,
    zone,
    generic.startsWith("GMT") ? undefined : generic,
  );
}

const ACCESS_TO: Readonly<Partial<Record<DataToolsKey, string>>> = {
  "imports.replace_values": "replace existing values",
  "imports.clear_values": "clear stored values",
};

export const accessEnds = (
  moment: Date,
  timeZone: string,
  key: DataToolsKey = "imports.run",
): string =>
  `Your access to ${ACCESS_TO[key] ?? "start imports"} ends on ${momentIn(moment, zoneNamed(timeZone))}.`;

const waitingBehind = (
  work: string,
  startedAt: Date,
  timeZone: string,
): string =>
  `Waiting to start, after ${work} (started ${momentIn(startedAt, zoneNamed(timeZone))}).`;

export const waitingAfter = (
  {
    person,
    kind,
    startedAt,
  }: {
    readonly person: string | null;
    readonly kind: ImportKind;
    readonly startedAt: Date;
  },
  timeZone: string,
): string =>
  waitingBehind(
    `${person ?? "another person"}'s ${KIND_WORDS[kind]}`,
    startedAt,
    timeZone,
  );

export function waitingFor(
  {
    in_front: inFront,
    kind,
    started_at: started,
    started_by: person,
  }: WaitsFor,
  timeZone: string,
): string {
  const startedAt = started === null ? undefined : new Date(started);

  if (inFront === "review") {
    return WAITING_WORDS.afterReview;
  }

  if (inFront === "import_reversal") {
    return person === null || startedAt === undefined
      ? WAITING_WORDS.afterReversal
      : waitingBehind(`${person}'s import reversal`, startedAt, timeZone);
  }

  return kind === null || startedAt === undefined
    ? WAITING_WORDS.afterAnother
    : waitingAfter({ person, kind, startedAt }, timeZone);
}

export const permissionLost = (
  person: string | null,
  endedAt: Date | undefined,
  timeZone: string,
): string => {
  const said = `This import stopped because ${person ?? "the person running it"} no longer had permission`;

  return endedAt === undefined
    ? `${said}.`
    : `${said} (${momentIn(endedAt, zoneNamed(timeZone))}).`;
};

export const updatePeople = (count: number): string =>
  count === 1 ? "Update 1 person" : `Update ${whole(count)} people`;

export const peopleRestored = (count: number): string =>
  `${whole(count)} archived ${count === 1 ? "person" : "people"} will be restored.`;

export const startWords = (added: number, updated: number): string => {
  if (updated === 0) {
    return addPeople(added);
  }

  return added === 0
    ? updatePeople(updated)
    : `${addPeople(added)} and update ${whole(updated)}`;
};

export const valuesWillChange = (count: number): string =>
  `${whole(count)} existing ${count === 1 ? "value" : "values"} will change`;

const storedValues = (count: number) =>
  `${whole(count)} stored ${count === 1 ? "value" : "values"}`;

export const valuesWillBeCleared = (count: number): string =>
  `${storedValues(count)} will be cleared`;

export const startReplacing = (
  start: string,
  count: number,
  isUpTo: boolean,
): string =>
  `${start}: ${isUpTo && count > 0 ? "up to " : ""}${valuesWillChange(count)}`;

export const emailLeftOut = (firstRow: number, lastRow: number | null) =>
  `Email was left out ${rowsBetween(firstRow, lastRow)}.`;

export const holderWithoutEmail = (holder: number) =>
  `Comes in without the email address. It belongs to row ${holder}, where Email was left out.`;

export const holderChosen = (row: number) =>
  `Row ${row} keeps the email address.`;

export const SHARED_ADDRESS_WORDS = {
  changed: "Somebody changed this in the meantime.",

  happened: "Several people in this file have the same email address.",
  nextStep: "Choose who keeps it. The others come in without it.",
  choose: "This person keeps the address",
  change: "Give the address to this person",
  explain: "The other people come in without it.",
  hidden:
    "This row shares an address with other rows. Ask a person who may edit Email.",
  omitted: "Email was left out of this import.",
  source: "The source names this person for the address.",
  legacy_payer: "This person pays an active recurring gift.",
  source_primary: "This is the source's main person.",
  in_asym: "The email address stays with the person who has it now.",
  related: "Show these rows",
};

export const separateRows = (row: number, relation: string) =>
  relation === "same_source_id"
    ? `Same source ID as row ${row}.`
    : `This row goes with row ${row}.`;

export const relatedWords = (row: number, relation: string) =>
  ({
    repeat: `This person comes in from row ${row}. Asym adds this person once.`,
    same_source_id: `Same source ID as row ${row}. Asym adds or updates this person once.`,
    same_person: `Same email address and first name as row ${row}. Asym adds this person once.`,
    possible_duplicate: `May be the same person as row ${row}. Both come in, and staff can compare them afterwards.`,
  })[relation] ?? "";

export const householdWords = (row: number) =>
  `Same household ID as row ${row}: likely spouses.`;

export const relatedCount = (rows: number) =>
  rows === 1
    ? "1 row goes with another row of this file."
    : `${rows} rows go with another row of this file.`;

export function sharingWords(
  row: number,
  state: string,
  first: number[],
  rows: number,
  holder: number | null,
) {
  if (state === "shares") {
    return holder === null
      ? SHARED_ADDRESS_WORDS.in_asym
      : `Comes in without the email address. Row ${holder} keeps it.`;
  }

  const other = first.find((n) => n !== row);

  if (state === "holds") {
    return `Keeps the email address shared with row ${other}.`;
  }

  if (rows > first.length) {
    return `${rows} rows have the same email address, including rows ${first.join(", ")}.`;
  }

  return `Rows ${first.slice(0, -1).join(", ")} and ${first.at(-1)} have the same email address.`;
}

export const startClearing = (
  start: string,
  count: number,
  isUpTo: boolean,
  alsoReplaces: boolean,
): string =>
  `${start}${alsoReplaces ? "," : ":"} ${isUpTo && count > 0 ? "up to " : ""}${valuesWillBeCleared(count)}`;

export const clearValues = (count: number): string =>
  `Clear ${storedValues(count)}`;

export const clearQuestion = (count: number): string =>
  `${clearValues(count)}?`;

export const clearExplained = (field: string, count: number): string =>
  `When this import starts, ${field} is emptied for ${count === 1 ? "1 person" : `${whole(count)} people`}. A value that changed in Asym since the check stays.`;
