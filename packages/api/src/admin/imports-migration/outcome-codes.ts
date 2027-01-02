import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";
import type { SafeOutcome } from "../../shared/api-http-error";
import type { StaffRefusal } from "../../identity/staff-refusal-codes";
import { isText } from "../../shared/json-coerce";
import {
  HELD_ROW_REFUSALS,
  SIGNED_OUT,
  SUSPENDED_IMPORT,
} from "./data-tools-words";

export interface Outcome {
  readonly status: number;
  readonly reason: string;
  readonly nextStep: string;
}

export const rowLimitReason = (limit: number): string =>
  `This file has more than ${limit.toLocaleString("en-US")} rows below the header row.`;

export const OUTCOMES = {
  request_refused: {
    status: 400,
    reason: "Some details are missing or can't be used.",
    nextStep: "Check the details you entered.",
  },
  sign_in_needed: {
    status: 401,
    reason: SIGNED_OUT.happened,
    nextStep: SIGNED_OUT.nextStep,
  },
  access_refused: {
    status: 403,
    reason: "You don't have permission to do this.",
    nextStep: "Ask the person who manages access for your ministry.",
  },
  identity_check_needed: {
    status: 403,
    reason: "We need to check that it's you.",
    nextStep: "Confirm your identity with your password.",
  },
  mapping_not_found: {
    status: 404,
    reason: "We couldn't find this mapping.",
    nextStep: "Refresh the list of remembered mappings.",
  },
  mapping_name_needed: {
    status: 400,
    reason: "Check the mapping name.",
    nextStep: "Enter the mapping name using up to 120 characters.",
  },
  import_not_found: {
    status: 404,
    reason: "We couldn't find this import.",
    nextStep: "Go back to the Imports list.",
  },
  import_already_deleted: {
    status: 409,
    reason: "This import is already gone, so there is nothing left to hold.",
    nextStep: "Go back to the Imports list.",
  },
  draft_must_be_kept: {
    status: 409,
    reason: "This draft has to be kept for now, so you can't discard it.",
    nextStep: "Ask the person who manages access for your ministry.",
  },
  hold_not_found: {
    status: 404,
    reason: "We couldn't find this legal hold.",
    nextStep: "Go back to the list of legal holds.",
  },
  hold_placed_by_others: {
    status: 409,
    reason: "Only the side that placed this legal hold can release it.",
    nextStep: "Ask the people who placed it to release it.",
  },
  review_date_passed: {
    status: 400,
    reason: "The review date has to be a later day than today.",
    nextStep: "Choose a day after today.",
  },
  name_needed: {
    status: 400,
    reason: "A name is needed.",
    nextStep: "Write a name for this import.",
  },
  changed_elsewhere: {
    status: 409,
    reason: "Something here changed after you opened this page.",
    nextStep: "Refresh the page to see the latest version.",
  },
  not_switched_on: {
    status: 409,
    reason: "This isn't switched on for your ministry.",
    nextStep: "Ask Asym about switching this on.",
  },
  switch_unknown: {
    status: 400,
    reason: "This isn't something we can switch on.",
    nextStep: "Go back to the Imports list.",
  },
  switch_unreadable: {
    status: 503,
    reason: "We couldn't check whether this is switched on.",
    nextStep: "Try again in a few minutes.",
  },
  import_reversal_off: {
    status: 409,
    reason: "Import reversal isn't available for your ministry right now.",
    nextStep: "Ask Asym when it will be available again.",
  },
  reversal_not_possible: {
    status: 409,
    reason: "Prepare reversal isn't available for this import.",
    nextStep: "Go back to the Imports list.",
  },
  reversal_window_closed: {
    status: 409,
    reason: "The Import reversal window of this import is closed.",
    nextStep: "Import a corrected file to correct these people.",
  },
  reversal_still_writing: {
    status: 409,
    reason: "This import is still saving rows.",
    nextStep: "Try again when it has finished.",
  },
  reversal_evidence_missing: {
    status: 409,
    reason: "We can't show everything that this import changed.",
    nextStep: "Ask Asym for help with this import.",
  },
  reversal_already_confirmed: {
    status: 409,
    reason: "Someone has already confirmed the Import reversal of this import.",
    nextStep: "Refresh the page to follow its progress.",
  },
  reversal_out_of_date: {
    status: 409,
    reason: "This import has more changes.",
    nextStep: "Check the new numbers before you continue.",
  },
  reversal_expired: {
    status: 409,
    reason: "This page expired.",
    nextStep: "Prepare again.",
  },
  nothing_to_reverse: {
    status: 409,
    reason: "There is nothing to reverse.",
    nextStep: "Go back to the Imports list.",
  },
  reversal_already_finished: {
    status: 409,
    reason: "This Import reversal has already finished.",
    nextStep: "Refresh the page to see its results.",
  },
  reversal_already_stopped: {
    status: 409,
    reason: "This Import reversal has already stopped.",
    nextStep: "Refresh the page to see its results.",
  },
  import_reversal_confirmed: {
    status: 409,
    reason: "Someone confirmed the Import reversal of this import.",
    nextStep: "Start a fresh import for rows that weren't brought in.",
  },
  gates_missing: {
    status: 409,
    reason: "Some gates have no recorded evidence.",
    nextStep: "Record the evidence for each gate named here.",
  },
  report_only_run_needed: {
    status: 409,
    reason:
      "No finished report-only sweep covers this class with the present rules.",
    nextStep: "Leave the class in report-only until a sweep has finished.",
  },
  correction_path_missing: {
    status: 409,
    reason: "Nobody could correct the results of this yet.",
    nextStep: "Ask Asym when this will be ready.",
  },
  import_reversal_needed: {
    status: 409,
    reason: "Import reversal is switched off for this ministry.",
    nextStep: "Switch import reversal on first.",
  },
  organization_suspended: {
    status: 403,
    reason: SUSPENDED_IMPORT,
    nextStep: "Check the import when your ministry has access again.",
  },
  authority_lost: {
    status: 403,
    reason:
      "The person who confirmed or resumed this no longer has permission.",
    nextStep: "Ask someone with permission to resume the import.",
  },
  job_request_refused: {
    status: 409,
    reason: "This import can't continue with this request.",
    nextStep: "Refresh the page to see the latest version.",
  },
  operator_needed: {
    status: 403,
    reason: "Only a named Asym operator can change this.",
    nextStep: "Sign in as an Asym operator with your second factor.",
  },
  organization_unknown: {
    status: 404,
    reason: "No organization has this ID.",
    nextStep: "Check the ID.",
  },
  monitor_refused: {
    status: 403,
    reason: "This monitor isn't allowed to make this change.",
    nextStep: "Ask an Asym operator to make the change.",
  },
  binding_target_conflict: {
    status: 409,
    reason: "This source record is already linked to a different record.",
    nextStep: "Check which record it belongs to.",
  },
  no_real_carrier: {
    status: 409,
    reason: "Links to source records can't be used yet.",
    nextStep: "Ask Asym when this will be available.",
  },
  people_import_not_ready: {
    status: 409,
    reason: "People import can't be used yet.",
    nextStep: "Ask Asym when this will be available.",
  },
  file_too_large: {
    status: 413,
    reason: "This file is larger than we can take.",
    nextStep: "Split the file into smaller files.",
  },
  file_incomplete: {
    status: 422,
    reason: "We didn't receive the whole file.",
    nextStep: "Choose the file again.",
  },
  upload_out_of_date: {
    status: 409,
    reason: "The rules for files changed after you started sending this file.",
    nextStep: "Choose the file again.",
  },
  file_type_not_readable: {
    status: 415,
    reason: "We can't read this type of file yet.",
    nextStep: "Save the file as CSV.",
  },
  excel_file_too_large: {
    status: 413,
    reason: "This Excel file is larger than 50 MB.",
    nextStep: "Split the file into smaller files.",
  },
  excel_file_unpacks_too_large: {
    status: 422,
    reason: "This Excel file unpacks to more than 1 GB.",
    nextStep: "Split the file into smaller files.",
  },
  excel_file_packed_too_tightly: {
    status: 422,
    reason: "This Excel file unpacks to more than 100 times its size.",
    nextStep: "Copy the sheet you need into a new Excel file.",
  },
  excel_file_has_too_many_parts: {
    status: 422,
    reason: "This Excel file holds more than 4,096 parts.",
    nextStep: "Copy the sheet you need into a new Excel file.",
  },
  excel_file_damaged: {
    status: 422,
    reason: "We couldn't read this Excel file.",
    nextStep: "Save it again as .xlsx in Excel.",
  },
  excel_format_not_readable: {
    status: 415,
    reason:
      "We can't read this kind of spreadsheet file, such as an older Excel file or one with a password.",
    nextStep: "Save it as .xlsx without a password.",
  },
  excel_file_named_as_text: {
    status: 415,
    reason: "This is an Excel file, but its name says that it's a text file.",
    nextStep: "Save it as .xlsx.",
  },
  not_an_excel_file: {
    status: 415,
    reason: "This file's name ends in .xlsx, but it isn't an Excel file.",
    nextStep: "Save it as .xlsx in Excel.",
  },
  sheet_needed: {
    status: 409,
    reason: "This file has more than one sheet.",
    nextStep: "Choose the sheet to import.",
  },
  file_being_checked: {
    status: 409,
    reason: "We're still checking this file.",
    nextStep: "Try again in a few minutes.",
  },
  file_not_safe: {
    status: 422,
    reason: "This file didn't pass our safety check.",
    nextStep: "Choose another file.",
  },
  file_infected: {
    status: 422,
    reason: "The File safety check found something harmful in this file.",
    nextStep: "Choose another file.",
  },
  file_not_readable: {
    status: 422,
    reason: "We couldn't read the text in this file.",
    nextStep: "Save the file again as CSV UTF-8.",
  },
  download_over_limit: {
    status: 422,
    reason: "This download has more than 1,000,000 rows.",
    nextStep: "Filter the rows before downloading.",
  },
  rows_exceeded: {
    status: 422,
    reason: "This file has too many rows.",
    nextStep:
      "Split the list into smaller files without splitting up households.",
  },
  file_over_limits: {
    status: 422,
    reason: "This file holds more than we can take at once.",
    nextStep: "Split the file into smaller files.",
  },
  first_rows_too_large: {
    status: 422,
    reason: "The first rows of this file hold too much to read at once.",
    nextStep: "Delete the columns you don't need.",
  },
  separator_needed: {
    status: 409,
    reason: "We couldn't tell what separates the values in this file.",
    nextStep: "Choose what separates the values.",
  },
  letters_not_confirmed: {
    status: 409,
    reason: "We aren't sure we read every letter in this file correctly.",
    nextStep: "Confirm the letters in the File step.",
  },
  header_row_not_usable: {
    status: 422,
    reason: "This row can't be used for the column names.",
    nextStep: "Choose the row that names your columns.",
  },
  header_row_names_one_column: {
    status: 422,
    reason: "This row names only one column.",
    nextStep: "Choose the row that names your columns.",
  },
  files_read_in_another_way: {
    status: 409,
    reason: "Asym reads files in another way now.",
    nextStep: "Choose the row that names your columns again.",
  },
  columns_not_confirmed: {
    status: 409,
    reason: "Some columns aren't confirmed yet.",
    nextStep: "Confirm each column in the Columns step.",
  },
  restriction_repeated: {
    status: 409,
    reason: "Two columns hold the same restriction.",
    nextStep: "Choose the file again with only one of these columns.",
  },
  restriction_required: {
    status: 409,
    reason: "A restriction must stay with its own field.",
    nextStep: "Ask someone who can edit that field to confirm it in Columns.",
  },
  column_always_used: {
    status: 409,
    reason: "A restriction or a required field can't be ignored.",
    nextStep: "Keep this column on Fill empty only.",
  },
  column_cannot_replace: {
    status: 409,
    reason: "Asym can't replace the values of this column.",
    nextStep: "Keep this column on Fill empty only.",
  },
  replace_not_held: {
    status: 403,
    reason: "You don't have permission to replace existing values.",
    nextStep: "Ask a person who may replace values to do this.",
  },
  column_cannot_clear: {
    status: 409,
    reason: "Asym can't clear the values of this column.",
    nextStep: "Keep this column on Fill empty only.",
  },
  clear_not_held: {
    status: 403,
    reason: "You don't have permission to clear stored values.",
    nextStep: "Ask a person who may clear values to do this.",
  },
  clear_not_confirmed: {
    status: 409,
    reason: "A Clear isn't confirmed for this number.",
    nextStep: "Confirm the Clear again.",
  },
  restriction_blank: {
    status: 409,
    reason: "Treating this text as blank could hide a restriction.",
    nextStep: "Remove this text from Treat as blank in Columns.",
  },
  address_source_needed: {
    status: 409,
    reason: "Do these addresses come from a change-of-address service?",
    nextStep: "Answer this question in the Columns step.",
  },
  address_in_too_many_rows: {
    status: 422,
    reason: "More than 500 rows have the same email address.",
    nextStep: "Remove it from those rows in your file.",
  },
  source_not_named: {
    status: 409,
    reason: "Which system do these IDs come from?",
    nextStep: "Name the system in the Columns step.",
  },
  source_name_not_usable: {
    status: 422,
    reason: "We can't use this name for a system.",
    nextStep: "Write the name in letters from A to Z.",
  },
  required_columns_missing: {
    status: 409,
    reason: "A required field has no column.",
    nextStep: "Make sure each required field has its own column.",
  },
  field_not_editable: {
    status: 409,
    reason: "You can't edit a field that a column goes to.",
    nextStep: "Choose a field that you can edit.",
  },
  no_writable_rows: {
    status: 409,
    reason: "There are no rows you can write.",
    nextStep: "Ask someone who can access these records to review the import.",
  },
  nothing_editable: {
    status: 409,
    reason: "You can't edit the fields this import would write.",
    nextStep: "Ask somebody who can edit them to start this import.",
  },
  required_field_not_editable: {
    status: 409,
    reason: "You can't edit a field that every person needs.",
    nextStep: "Ask somebody who can edit it to do this import.",
  },
  column_refused: {
    status: 409,
    reason: "Asym never takes a column like this.",
    nextStep: "Leave this column out.",
  },
  column_doubtful: {
    status: 409,
    reason:
      "A column holds values that look like card or Social Security numbers.",
    nextStep: "Leave this column out unless you know it's something else.",
  },
  date_format_needed: {
    status: 409,
    reason: "The dates in a column have no format yet.",
    nextStep: "Choose how to read the dates.",
  },
  phone_country_needed: {
    status: 409,
    reason: "A phone column has no country yet.",
    nextStep: "Choose the country for these phone numbers.",
  },
  reason_not_usable: {
    status: 409,
    reason: "Your reason holds a number we don't keep.",
    nextStep: "Write the reason without that number.",
  },
  check_out_of_date: {
    status: 409,
    reason: "The check of these rows is out of date.",
    nextStep: "Check the file again.",
  },
  rows_need_fixing: {
    status: 409,
    reason: "Some rows need fixing before this can start.",
    nextStep: "Correct those rows in your file.",
  },
  rows_need_decision: {
    status: 409,
    reason: "Some rows still need your decision.",
    nextStep: "Decide each of those rows.",
  },
  search_hidden: {
    status: 409,
    reason: "You can't search while values are hidden.",
    nextStep: "Switch Hide values off to search.",
  },
  held_row_not_found: {
    status: 404,
    reason: "We couldn't find this row.",
    nextStep: "Reload this page to see the rows you can review.",
  },
  held_row_has_closed_column: {
    status: 403,
    ...HELD_ROW_REFUSALS.held_row_has_closed_column,
  },
  held_row_cannot_be_used: {
    status: 409,
    ...HELD_ROW_REFUSALS.held_row_cannot_be_used,
  },
  held_row_already_reviewed: {
    status: 409,
    reason: "Somebody has already reviewed this row.",
    nextStep: "This page now shows the rows you can still review.",
  },
  not_reviewed_in_time: {
    status: 409,
    reason: "The time to review this row is over.",
    nextStep: "Rows that are still held will be left out.",
  },
  review_hidden: {
    status: 409,
    reason: "You can't review rows while values are hidden.",
    nextStep: "Switch Hide values off to review these rows.",
  },
  nothing_to_add: {
    status: 409,
    reason: "This file has no rows to add.",
    nextStep: "Choose another file.",
  },
  other_import_running: {
    status: 409,
    reason: "Another import is running for your ministry.",
    nextStep: "Try again when it has finished.",
  },
  already_running: {
    status: 409,
    reason: "Someone has already continued this import.",
    nextStep: "Refresh the page to follow its progress.",
  },
  export_limit_reached: {
    status: 403,
    reason:
      "This download goes over your limit for downloads with data from Asym.",
    nextStep: "Choose fewer results.",
  },
  no_results_to_download: {
    status: 409,
    reason: "There are no results to download.",
    nextStep: "Look at the results on this page.",
  },
  rows_no_longer_kept: {
    status: 409,
    reason: "The rows left in this import are no longer available.",
    nextStep: "Start a new import with the rows that are still missing.",
  },
  import_ended: {
    status: 409,
    reason: "This import is already over.",
    nextStep: "Refresh the page to see what happened.",
  },
  import_has_started_saving: {
    status: 409,
    reason: "This import has started saving rows.",
    nextStep: "You can still stop it.",
  },
  cancelled_by_person: {
    status: 409,
    reason: "This import was canceled before it saved anything.",
    nextStep: "Start a new import.",
  },
  stopped_by_person: {
    status: 409,
    reason: "A person stopped this import.",
    nextStep: "See the rows below for what was saved.",
  },
  repeated_failure: {
    status: 500,
    reason: "This import stopped because of a problem on our side.",
    nextStep: "See the rows below for what was saved.",
  },
  write_not_confirmed: {
    status: 500,
    reason: "We couldn't confirm whether some rows were saved.",
    nextStep: "See the rows below for what was saved.",
  },
  unexpected_failure: {
    status: 500,
    reason: "We couldn't finish this because of a problem on our side.",
    nextStep: "Try again in a few minutes.",
  },
  page_load_failed: {
    status: 500,
    reason: "This page couldn't load.",
    nextStep: "Go back to the Imports list.",
  },
  temporarily_unavailable: {
    status: 503,
    reason: "Data Tools isn't available right now.",
    nextStep: "Try again in a few minutes.",
  },
} as const satisfies Readonly<Record<string, Outcome>>;

export type OutcomeCode = keyof typeof OUTCOMES;

export const outcomeCode = z.custom<OutcomeCode>(
  (code) => isText(code) && Object.hasOwn(OUTCOMES, code),
);

export const FRESH_PROOF_REQUIRED =
  "FRESH_PROOF_REQUIRED" satisfies StaffRefusal;

const FRESH_PROOF_HEADERS = { "x-asym-fresh-proof": "required" };

const changedSchema = z.object({ happened: z.string(), nextStep: z.string() });

export function refusal(
  code: OutcomeCode,
  present?: SafeOutcome["present"],
  rowLimit?: number,
): ApiHttpError {
  const { status, ...said } = OUTCOMES[code];

  const changed =
    code === "changed_elsewhere" ||
    code === "check_out_of_date" ||
    code === "access_refused"
      ? changedSchema.safeParse(present).data
      : undefined;

  const reason = changed?.happened ?? said.reason;
  const nextStep = changed?.nextStep ?? said.nextStep;

  return new ApiHttpError(
    status,
    code === "rows_exceeded" && rowLimit !== undefined
      ? rowLimitReason(rowLimit)
      : reason,
    code === "identity_check_needed" ? FRESH_PROOF_HEADERS : undefined,
    undefined,
    { safeOutcome: { code, nextStep, present } },
  );
}

export function returnedRefusal(response: Response): ApiHttpError {
  return new ApiHttpError(
    response.status,
    "The handler returned a refusal.",
    undefined,
    response.headers.has("x-asym-fresh-proof")
      ? FRESH_PROOF_REQUIRED
      : undefined,
  );
}
