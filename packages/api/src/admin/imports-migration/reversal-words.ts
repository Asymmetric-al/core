import { OUTCOMES } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import type { ReversalReason } from "./reversal-families";
import type { RecordFamily, ReversalBucket } from "./reversal-groups";

export const REVERSAL_WORDS = {
  title: "Import reversal",
  prepare: "Prepare reversal",
  preparing: "Preparing the import reversal…",
  prepared: "Reversal prepared",
  about: "First we show what would change. Nothing changes until you decide.",
  canLeave: "You can leave this page.",
  nothing: "There is nothing to reverse.",
  notPrepared: "Nobody has prepared an Import reversal for this import.",
  stillSaving:
    "This import is still saving rows. It can be reversed once they are saved.",
  checksSwitch:
    "We couldn't check whether import reversal is on. We'll check again.",
  items: "Itemised results",
  showItems: "Show each item",
  hideItems: "Hide items",
  showMore: "Show more items",
  itemsNote:
    "You see items for the records that you can open. The counts are for the whole import.",
  itemsMove:
    "While we reverse this import, items can move to another group. When it ends, the list starts again from the top.",
  preparedAgain: "This was prepared again, so its numbers are new.",
  checkAgain: "Check them before you continue.",
  wholeRecord: "The whole record",
  itemFilters: "Choose which items to show",
  itemsHidden: "Values are hidden, so items aren't shown.",
  itemsChanged: "The list has changed. We started it again.",
  noItems: "There is nothing to show here.",
  countedTogether: "Included in this count",
  correctPeople: "To correct these people, import a corrected file.",
  group: "Group",
  family: "Kind of record",
  reason: "Reason",
  record: "Record",
  change: "Change",
  happens: "What happens",
  count: "Items",
  everyGroup: "Every group",
  everyFamily: "Every kind",
  everyReason: "Every reason",
  history: "What happened so far",
  byYou: "You",
  byColleague: "A colleague",
  byFormer: "A former staff member",
  tryAgain: "Try again",
  pressAgain: "Try again.",
  checksAgain: "We'll check each item again.",
  closesImport:
    "Once you confirm, you can't resume this import or review its held rows.",
  starting: "Starting the import reversal…",
  stop: "Stop",
  stopping: "Stopping…",
  staysReversed: "Items already reversed stay reversed.",
  resume: "Resume",
  resuming: "Resuming…",
  paused: "Paused. We'll try again.",
  finished: "Finished",
  finishedLeft: "Finished with items left as they are",
  stillToDo: "Still to do",
  reversedOrToDo: "Reversed or still to do",
  results: "Results",
  progress: "Progress of the import reversal",
} as const;

export const BUCKET_WORDS: Readonly<Record<ReversalBucket, string>> = {
  now: "Can be reversed now",
  owner: "Needs its owner's correction",
  stays: "Stays as it is",
};

export function familyWords(family: RecordFamily): string {
  switch (family) {
    case "people": {
      return "People";
    }

    case "gift_batches": {
      return "Gifts";
    }

    case "website": {
      return "Website content";
    }

    case "giving_history": {
      return "Giving history";
    }

    case "recurring_tail": {
      return "Recurring gifts";
    }

    case "records": {
      return "Notes, files and other records";
    }

    case "created_fields": {
      return "Fields and options";
    }

    case "retired_designations": {
      return "Retired designations";
    }

    case "protections": {
      return "Restrictions and opt-outs";
    }

    default: {
      return family satisfies never;
    }
  }
}

export function reasonWords(reason: ReversalReason): string {
  switch (reason) {
    case "last_write": {
      return "Nobody changed this after the import.";
    }

    case "unused": {
      return "Nobody used this after the import.";
    }

    case "untouched": {
      return "Nothing was added to this record after the import.";
    }

    case "trash": {
      return "Nothing uses this content.";
    }

    case "private_revision": {
      return "The earlier content is still there.";
    }

    case "edited": {
      return "Someone changed this after the import.";
    }

    case "later_import": {
      return "A later import changed this field.";
    }

    case "tags_changed": {
      return "Someone changed these tags after the import.";
    }

    case "detail_changed": {
      return "Someone changed this detail after the import.";
    }

    case "sent": {
      return "A receipt or message went there.";
    }

    case "confirmed": {
      return "The person confirmed this membership.";
    }

    case "household_used": {
      return "This household is in use.";
    }

    case "member_remains": {
      return "Someone still belongs to this household.";
    }

    case "erased": {
      return "Erased since.";
    }

    case "merged": {
      return "This record became part of another record.";
    }

    case "gift": {
      return "This record has a gift.";
    }

    case "draft_gift": {
      return "This record has a gift that isn't posted yet.";
    }

    case "pledge": {
      return "This record has a pledge.";
    }

    case "recurring_gift": {
      return "This record has a recurring gift.";
    }

    case "note": {
      return "This record has a note.";
    }

    case "task": {
      return "This record has a task.";
    }

    case "file": {
      return "This record has a file.";
    }

    case "relationship": {
      return "This record has a relationship.";
    }

    case "consent": {
      return "This record has an opt-in or opt-out.";
    }

    case "restriction_event": {
      return "Someone changed a restriction of this record.";
    }

    case "portal_account": {
      return "This person can sign in to the donor portal.";
    }

    case "staff_assignment": {
      return "A staff member looks after this record.";
    }

    case "decided_duplicate": {
      return "Someone decided on a possible duplicate of this record.";
    }

    case "activity": {
      return "This record has other activity.";
    }

    case "referenced": {
      return "Other content uses this content.";
    }

    case "scheduled_or_candidate": {
      return "This content is scheduled or waits for approval.";
    }

    case "released": {
      return "This content is published.";
    }

    case "owner_correction": {
      return "This content is corrected in Web Studio.";
    }

    case "batch": {
      return "These gifts are corrected in Contributions.";
    }

    case "history": {
      return "Giving history is corrected in Contributions.";
    }

    case "recurring": {
      return "Recurring gifts are corrected where you manage them.";
    }

    case "correction_run": {
      return "This record is corrected where you manage it.";
    }

    case "created_by_switch": {
      return "A Switch made this. Correct it where you manage fields.";
    }

    case "never_removed": {
      return "We never remove restrictions or opt-outs.";
    }

    case "evidence_kept": {
      return "We keep the proof of this opt-in.";
    }

    case "kept_for_history": {
      return "Kept for history.";
    }

    default: {
      return reason satisfies never;
    }
  }
}

export const REVERSAL_ACTIONS = [
  "restore",
  "remove",
  "archive_person",
  "archive_household",
  "trash",
  "private_revision",
] as const;

export type ReversalAction = (typeof REVERSAL_ACTIONS)[number];

const ACTION_WORDS: Readonly<Record<ReversalAction, string>> = {
  restore: "Goes back to what it was before the import",
  remove: "Is taken off this record again",
  archive_person: "This person is archived",
  archive_household: "This household is archived",
  trash: "Goes to Trash",
  private_revision: "Gets its earlier content back as a private draft",
};

export const BECOMES_EMPTY = "Becomes empty again";

export function happensWords(
  bucket: ReversalBucket,
  action: ReversalAction | null,
  empties: boolean,
): string {
  if (action === null) {
    return BUCKET_WORDS[bucket];
  }

  return empties ? BECOMES_EMPTY : ACTION_WORDS[action];
}

export const REVERSAL_TARGETS = [
  "field",
  "tags",
  "contact",
  "address",
  "list",
  "mailbox",
  "link",
  "person",
  "household",
  "kept",
] as const;

export type ReversalTarget = (typeof REVERSAL_TARGETS)[number];

export const TARGET_WORDS: Readonly<Record<ReversalTarget, string>> = {
  field: "A field",
  tags: "Tags",
  contact: "Email or phone",
  address: "Address",
  list: "List",
  mailbox: "Email address",
  link: "Place in a household",
  person: "New person",
  household: "New household",
  kept: "Restriction or opt-in",
};

export const ALIAS_WORDS: Readonly<
  Record<ReversalBucket, { readonly happens: string; readonly reason: string }>
> = {
  now: {
    happens: "Goes back to what it was before the import",
    reason: "Nothing stands in the way.",
  },
  owner: { happens: BUCKET_WORDS.owner, reason: "Its owner corrects this." },
  stays: { happens: BUCKET_WORDS.stays, reason: "This can't be reversed." },
};

export function ownerLinkWords(family: RecordFamily): string {
  switch (family) {
    case "gift_batches":
    case "giving_history": {
      return "Open in Contributions";
    }

    case "website": {
      return "Open in Web Studio";
    }

    case "recurring_tail": {
      return "Open the recurring gift";
    }

    case "created_fields": {
      return "Open the field";
    }

    case "people":
    case "records":
    case "retired_designations":
    case "protections": {
      return "Open the record";
    }

    default: {
      return family satisfies never;
    }
  }
}

const inEnglish = (count: number) => count.toLocaleString("en-US");

export const emptiesAgain = (count: number): string =>
  count === 1
    ? "1 value will become empty again."
    : `${inEnglish(count)} values will become empty again.`;

export const itemsIn = (count: number): string =>
  count === 1 ? "1 item" : `${inEnglish(count)} items`;

export const itemsShown = (count: number, more: boolean): string => {
  const shown = count === 0 ? "No items shown." : `${itemsIn(count)} shown.`;

  return more ? `${shown} More items are below.` : shown;
};

export const pageExpires = (moment: string): string =>
  `This page expires on ${moment}.`;

export const windowClosedOn = (moment: string): string =>
  `This import could be reversed until ${moment}.`;

export const CLOSED_CODES = [
  "expired",
  "superseded",
  "still_writing",
  "window_closed",
  "import_reversal_off",
  "authority_lost",
  "evidence_unavailable",
  "repeated_failure",
] as const;

export type ClosedCode = (typeof CLOSED_CODES)[number];

export interface ReversalProblem {
  readonly happened: string;
  readonly nextStep: string;
}

export const outcomeWords = (code: OutcomeCode): ReversalProblem => ({
  happened: OUTCOMES[code].reason,
  nextStep: OUTCOMES[code].nextStep,
});

export type ReversalBarrier = OutcomeCode | "right_missing";

export function nextStepPast(
  barrier: ReversalBarrier | undefined,
  own: string,
  colleague: string,
): string {
  if (barrier === undefined) {
    return own;
  }

  if (barrier === "right_missing") {
    return colleague;
  }

  const { happened, nextStep } = outcomeWords(barrier);

  return `${happened} ${nextStep}`;
}

export const canPrepareAgain = (code: ClosedCode): boolean =>
  code !== "window_closed" && code !== "evidence_unavailable";

export function closedWords(
  code: ClosedCode,
  {
    barrier,
    wasPreparing,
    isWriting,
    deadline,
  }: {
    readonly barrier: ReversalBarrier | undefined;
    readonly wasPreparing: boolean;
    readonly isWriting: boolean;
    readonly deadline: string | null;
  },
): ReversalProblem {
  const prepareAgain = nextStepPast(
    barrier,
    "Prepare again.",
    "Ask a colleague who can prepare it again.",
  );

  switch (code) {
    case "expired": {
      return { happened: "This page expired.", nextStep: prepareAgain };
    }

    case "superseded": {
      return {
        happened: OUTCOMES.reversal_out_of_date.reason,
        nextStep: prepareAgain,
      };
    }

    case "still_writing": {
      if (barrier === "reversal_still_writing") {
        return outcomeWords(barrier);
      }

      return {
        happened: isWriting
          ? OUTCOMES.reversal_still_writing.reason
          : "This import was still saving rows, so we couldn't prepare this.",
        nextStep: prepareAgain,
      };
    }

    case "window_closed": {
      return {
        happened:
          deadline === null
            ? OUTCOMES.reversal_window_closed.reason
            : windowClosedOn(deadline),
        nextStep: REVERSAL_WORDS.correctPeople,
      };
    }

    case "import_reversal_off": {
      return barrier === "import_reversal_off" ||
        barrier === "switch_unreadable"
        ? outcomeWords(barrier)
        : {
            happened: wasPreparing
              ? "Import reversal was switched off while we prepared this."
              : OUTCOMES.import_reversal_off.reason,
            nextStep: prepareAgain,
          };
    }

    case "authority_lost": {
      return {
        happened: "Access was missing while we prepared this.",
        nextStep: prepareAgain,
      };
    }

    case "evidence_unavailable": {
      return outcomeWords("reversal_evidence_missing");
    }

    case "repeated_failure": {
      return {
        happened: "We couldn't prepare this Import reversal.",
        nextStep: prepareAgain,
      };
    }

    default: {
      return code satisfies never;
    }
  }
}
