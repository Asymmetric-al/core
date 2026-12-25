import type { MatchReason, PersonRefusal } from "./import-owners";
import type { ImportKind, ImportStatus, ProblemCode } from "./import-records";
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
  done: "Done",
  needs_attention: "Needs attention",
  stopped: "Stopped",
};

export const IMPORT_WORDS = {
  sameName: "Same name",
  needsFixing: "Needs fixing",
  canLeave: "You can leave this page.",
  added: "Added",
} as const;

export const PROBLEM_WORDS: Readonly<
  Record<ProblemCode, { readonly happened: string; readonly nextStep: string }>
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
  totals_row: {
    happened: "This row looks like a total, not a person.",
    nextStep: "Remove this row from your file.",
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

export const REASON_WORDS: Readonly<
  Record<MatchReason, { readonly happened: string; readonly nextStep: string }>
> = {
  first_name_differs: {
    happened: "A person in Asym has the same details with another first name.",
    nextStep: "Decide if this is the same person.",
  },
  shared_mailbox: {
    happened: "More than one person uses this email address.",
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
};

export const CHOICE_WORDS: Readonly<Record<RowChoice, string>> = {
  add_as_new: "Add as a new person",
  use_match: "Use the person in Asym",
  leave_out: "Leave out",
};

export const KEPT_WORDS = "The value in Asym stays.";

export const CORRECT_FOR_CHOICE =
  "To use this choice, correct the row in your file.";

export const MATCHED_BY_WORDS = {
  source_id: "Same source ID",
  owner_rule: "Same details",
} as const;

export const CHANGE_WORDS = {
  now: "Now",
  inYourFile: "In your file",
  result: "Result",
} as const;

export const CHECK_STOPPED_WORDS = {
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
  "It starts by itself if its check is less than a day old. Otherwise you need to start a new import.";

export const WAITING_WORDS = {
  kindOff: `This kind of import is switched off for your ministry. When it's switched on again, we check this import once more. ${CHECKED_AGAIN}`,
  kindUnreadable: `We can't check right now if this kind of import is switched on. When we can, we check this import once more. ${CHECKED_AGAIN}`,
  switchPause: `Imports are paused while your ministry moves to Asym. When imports go on again, we check this import once more. ${CHECKED_AGAIN}`,
  afterAnother: "Waiting to start, after another import.",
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

export const NEW_IMPORT_WORDS = {
  title: "New import",
  choose: "What do you want to import?",
  peopleImport:
    "Adds new people from a file. It sends no messages and gives nobody access.",
  start: "Start this import",
  chooseFirst: "Choose what you want to import.",
  noKinds: "No kind of import is switched on for you.",
  noKindsNextStep: "Ask Asym about switching one on.",
} as const;

export const STEP_WORDS = {
  steps: "Steps of this import",
  file: "File",
  columns: "Columns",
  review: "Review and import",
  toDo: "To do",
  finished: "Finished",
  needsFixing: "Needs fixing",
  notYet: "Not yet",
  rowFirst: "First confirm the row that names your columns.",
  columnsFirst: "First confirm your columns.",
  confirmed: "This import is confirmed.",
  noPrepare: "You don't have permission to change this.",
} as const;

export const FILE_WORDS = {
  choose: "Choose your file",
  drop: "Drop your file here",
  accepted: "CSV, TSV or text files",
  chooseFile: "Choose a file",
  replace: "Choose another file",
  remove: "Remove",
  chosen: "File chosen",
  removed: "File removed",
  use: "Use this file",
  sending: "Sending your file…",
  tooLarge: "This file is larger than we can take here.",
  notReadable: "We can't read this type of file. Save it as CSV.",
  yourFile: "Your file",
  hiddenName: "File name hidden",
  checking: "We're checking your file. This page will show it soon.",
  nameRow: "Which row names your columns?",
  nameRowNote: "Rows above it are left out.",
  chooseRow: "Choose the row that names your columns.",
  separator: "What separates the values?",
  separatorUnknown: "We couldn't tell what separates the values in this file.",
  comma: "Comma",
  semicolon: "Semicolon",
  tab: "Tab",
  takeRow: "Use this row",
  noRows: "This file has no rows to add.",
  noRowsNextStep: "Choose another file.",
} as const;

export const COLUMN_WORDS = {
  confirm: "Confirm your columns",
  confirmNote:
    "These columns have the same name as a field in Asym. Confirm each one.",
  leaveOut: "Leave out",
  leftOut: "Left out",
  leftOutNote: "No field in Asym has the name of these columns.",
  required: "Your file needs a column for each of these:",
  noMatches: "No column has the name of a field in Asym.",
  confirmEach: "Confirm each column first.",
  next: "Check the rows",
  checking: "Checking the rows…",
  inBackground: "We're checking your rows. You can leave this page.",
  notStarted:
    "This check hasn't started yet. You can leave this page, or ask for the check again.",
  finished: "Your rows are checked.",
} as const;

export const REVIEW_WORDS = {
  counts: "What this import will do",
  rows: "Rows in your file",
  fixInFile: "Fix these rows in your file. Then choose the file again.",
  notYet: "You can't start this import yet.",
  noRun: "You don't have permission to start this import.",
  noRunNextStep: "Ask a person who may start imports.",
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
  changeLater: "You can change each decision until you start the import.",
} as const;

export const RESULT_WORDS = {
  progress: "Progress",
  results: "Results",
  added: "Added",
  notAdded: "Not added",
  waiting: "Still to do",
  others: "Rows this import didn't add",
  showEach: "Show each row",
  hideEach: "Hide the rows",
} as const;

export const PAGE_WORDS = {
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
  beingPrepared: "Someone in your ministry is preparing this import.",
} as const;

const whole = (count: number) => count.toLocaleString("en-US");

export const fieldUse = (field: string): string => `Use as ${field}`;

export const rowName = (row: number): string => `Row ${whole(row)}`;

export const valuesIn = (count: number): string =>
  count === 1 ? "1 value" : `${whole(count)} values`;

export const columnName = (column: number): string => `Column ${whole(column)}`;

export const sizeLimit = (bytes: number): string =>
  `Up to ${whole(bytes / 1_000_000)} MB`;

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

export const rowsShown = (count: number, more: boolean): string => {
  const shown = count === 0 ? "No rows shown." : `${rowsIn(count)} shown.`;

  return more ? `${shown} More rows are below.` : shown;
};

export const rowsToFix = (count: number): string =>
  `${rowsIn(count)} ${count === 1 ? "needs" : "need"} fixing`;

export const rowsToDecide = (count: number): string =>
  `${rowsIn(count)} ${count === 1 ? "needs" : "need"} your decision`;

export const allValues = (count: number): string =>
  `Show all ${whole(count)} values`;

export const decisionMade = (choice: string): string => `Decision: ${choice}`;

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

const inWords = new Intl.ListFormat("en-US");

export const choiceNotPossible = (fields: readonly string[]): string => {
  if (fields.length === 0) {
    return "The values in this row can't be used for this choice.";
  }

  return fields.length === 1
    ? `The value for ${fields[0]} can't be used for this choice.`
    : `The values for ${inWords.format(fields)} can't be used for this choice.`;
};

export const addPeople = (count: number): string =>
  count === 1 ? "Add 1 person" : `Add ${count.toLocaleString("en-US")} people`;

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

function zoneName(moment: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "long",
  }).formatToParts(moment);

  return parts.find(({ type }) => type === "timeZoneName")?.value ?? timeZone;
}

function momentIn(moment: Date, timeZone: string): string {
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

  return `${date}, ${time} ${zoneName(moment, timeZone)}`;
}

export const accessEnds = (moment: Date, timeZone: string): string =>
  `Your access to start imports ends on ${momentIn(moment, zoneNamed(timeZone))}.`;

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
  `Waiting to start, after ${person ?? "another person"}'s ${KIND_WORDS[kind]} (started ${momentIn(startedAt, zoneNamed(timeZone))}).`;
