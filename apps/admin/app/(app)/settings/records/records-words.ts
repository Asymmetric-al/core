import type {
  FieldRecord,
  HeldFamily,
  HoldBasis,
  HoldReleaseReason,
  PeriodUnit,
  RecordCause,
  RecordChoice,
  RecordEntity,
  RecordFamily,
  RecordHold,
  RecordKind,
  RecordSchedule,
  RecordState,
} from "@asym/api/field-accounts/records/answer";

const numbers = new Intl.NumberFormat("en-US");

const lists = new Intl.ListFormat("en-US", { type: "conjunction" });

const countries = new Intl.DisplayNames("en-US", { type: "region" });

export const inNumbers = (value: number) => numbers.format(value);

export const inOneList = (names: readonly string[]) => lists.format(names);

export const countryName = (code: string) => countries.of(code) ?? code;

export const recordsIn = (count: number) =>
  count === 1 ? "1 record" : `${inNumbers(count)} records`;

export const dayIn = (at: string) => new Date(at).toISOString().slice(0, 10);

const asSentence = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const plain = (code: string) => code.replaceAll("_", " ");

const KINDS = new Map([
  [
    "support_assignment",
    { all: "Support assignments", one: "Support assignment" },
  ],
  [
    "support_participant",
    { all: "People who take part", one: "Person who takes part" },
  ],
  [
    "support_source",
    { all: "Choices of what counts", one: "Choice of what counts" },
  ],
  [
    "support_rule",
    { all: "Currencies and assessments", one: "Currency or assessment" },
  ],
  [
    "opening_correction",
    { all: "Opening corrections", one: "Opening correction" },
  ],
  ["opening_manifest", { all: "Openings", one: "Opening" }],
  [
    "support_cadence",
    {
      all: "Choices of how often a cycle ends",
      one: "Choice of how often a cycle ends",
    },
  ],
  ["support_cycle", { all: "Support cycles", one: "Support cycle" }],
  [
    "integrity_case",
    {
      all: "Problems from account checks",
      one: "Problem from an account check",
    },
  ],
  ["expense_program", { all: "Expense settings", one: "Expense settings" }],
  ["expense_claim", { all: "Expenses", one: "Expense" }],
  [
    "reimbursement_payment",
    { all: "Recorded payments", one: "Recorded payment" },
  ],
  [
    "reimbursement_package",
    { all: "Payment packages", one: "Payment package" },
  ],
  ["support_access", { all: "Access of people", one: "Access of a person" }],
  [
    "support_publication",
    {
      all: "Choices of what missionaries see",
      one: "Choice of what missionaries see",
    },
  ],
  [
    "support_notice_choice",
    { all: "Choices of who gets updates", one: "Choice of who gets updates" },
  ],
  [
    "opening_shadow",
    { all: "Comparisons with Giving", one: "Comparison with Giving" },
  ],
  [
    "field_account_start",
    { all: "Field Account starts", one: "Field Account start" },
  ],
  [
    "readiness_review",
    { all: "First start reviews", one: "First start review" },
  ],
  ["records_decision", { all: "Records decisions", one: "Records decision" }],
  ["records_hold", { all: "Legal holds", one: "Legal hold" }],
  ["gift_retry", { all: "Gifts to try again", one: "Gift to try again" }],
  [
    "opening_shadow_work",
    { all: "Work on comparisons", one: "Work on a comparison" },
  ],
  [
    "integrity_work",
    {
      all: "Notes from account checks",
      one: "Notes from an account check",
    },
  ],
]);

const KNOWN = [...KINDS.keys()];

export const kindName = (purpose: string) =>
  KINDS.get(purpose)?.all ?? asSentence(plain(purpose));

export const FAMILIES: readonly { family: RecordFamily; name: string }[] = [
  { family: "support", name: "Support" },
  { family: "expenses", name: "Expenses" },
  { family: "files", name: "Files" },
  { family: "handoffs", name: "Handoffs" },
  { family: "decisions", name: "Decisions and access" },
  { family: "working", name: "Temporary work" },
];

export const familyName = (family: RecordFamily) =>
  FAMILIES.find((one) => one.family === family)?.name ?? asSentence(family);

const placeOf = ({ purpose, family }: RecordEntity["kinds"][number]) => {
  const known = KNOWN.indexOf(purpose);

  return (
    FAMILIES.findIndex((one) => one.family === family) * KNOWN.length +
    (known === -1 ? KNOWN.length - 1 : known)
  );
};

export const inOrder = (kinds: RecordEntity["kinds"]) =>
  [...kinds].sort((one, other) => placeOf(one) - placeOf(other));

export const readableIn = (kinds: RecordEntity["kinds"]) =>
  inOrder(kinds).flatMap((kind) => (kind.readable ? [kind] : []));

const STARTS = new Map([
  [
    "assignment_ended",
    {
      from: "The end of the support assignment",
      notYet: "This support assignment hasn’t ended.",
    },
  ],
  [
    "association_ended",
    {
      from: "The day the person stopped taking part",
      notYet: "This person still takes part.",
    },
  ],
  [
    "replaced",
    {
      from: "The day a newer version replaced it",
      notYet: "No newer version has replaced this one.",
    },
  ],
  [
    "cycle_closed",
    {
      from: "The close of the support cycle",
      notYet: "This support cycle isn’t closed.",
    },
  ],
  [
    "case_cleared",
    {
      from: "The day a check confirmed that the problem was solved",
      notYet: "This problem isn’t solved yet.",
    },
  ],
  [
    "claim_ended",
    {
      from: "The day the expense was approved or put away",
      notYet: "This expense isn’t approved or put away.",
    },
  ],
  [
    "recorded",
    { from: "The day it was recorded", notYet: "This isn’t recorded yet." },
  ],
  [
    "handed_over",
    {
      from: "The day it was handed over",
      notYet: "This package isn’t handed over.",
    },
  ],
  [
    "access_ended",
    { from: "The day the access ended", notYet: "This access hasn’t ended." },
  ],
  [
    "choice_ended",
    {
      from: "The day a newer choice replaced it, or the access ended",
      notYet: "This choice still counts.",
    },
  ],
  [
    "hold_released",
    {
      from: "The day the hold was released",
      notYet: "This hold isn’t released.",
    },
  ],
  [
    "finished",
    {
      from: "The day the work was finished",
      notYet: "This work isn’t finished.",
    },
  ],
]);

export const startName = (startsFrom: string) =>
  STARTS.get(startsFrom)?.from ?? asSentence(plain(startsFrom));

const ELSEWHERE = new Map([
  ["activity_log", "the activity log"],
  ["gifts", "the gifts themselves"],
  ["processor_records", "the records of the payment company"],
]);

const elsewhere = (kinds: readonly RecordKind[]) => {
  const names = new Set(
    kinds.flatMap(({ refersTo }) =>
      refersTo.map((code) => ELSEWHERE.get(code) ?? plain(code)),
    ),
  );

  return names.size === 0 ? null : asSentence(inOneList([...names]));
};

export function copyWords(kinds: RecordEntity["kinds"]) {
  const open = readableIn(kinds);

  const count = (records: (kind: RecordKind) => number | undefined) =>
    open.reduce((sum, kind) => sum + (records(kind) ?? 0), 0);

  const protectedOnes = count(({ withheld }) => withheld.protected_person);

  const unreviewed = count(
    ({ withheld }) => withheld.protection_level_not_reviewed,
  );

  const temporary = count(({ coverage }) => coverage.not_applicable);
  const hidden = inOrder(kinds).filter(({ readable }) => !readable);
  const others = elsewhere(open);

  return [
    {
      term: "In the copy",
      words: recordsIn(count(({ coverage }) => coverage.included_exact)),
    },
    protectedOnes > 0 && {
      term: "About a protected person",
      words: `${recordsIn(protectedOnes)}. ${protectedOnes === 1 ? "It needs" : "They need"} a separate package.`,
    },
    unreviewed > 0 && {
      term: "Security level not reviewed",
      words: `${recordsIn(unreviewed)}. ${unreviewed === 1 ? "It stays" : "They stay"} out until an administrator has reviewed the person’s security level.`,
    },
    temporary > 0 && {
      term: "Temporary work",
      words: `${recordsIn(temporary)}. ${temporary === 1 ? "It is" : "They are"} never part of a copy.`,
    },
    hidden.length > 0 && {
      term: "You can’t open",
      words: `${inOneList(hidden.map(({ purpose }) => kindName(purpose)))}. They aren’t counted here.`,
    },
    others !== null && {
      term: "Kept elsewhere",
      words: `${others}. A copy would only point there.`,
    },
  ].filter((one) => one !== false);
}

const UNITS: Record<PeriodUnit, { one: string; many: string }> = {
  day: { one: "day", many: "days" },
  month: { one: "month", many: "months" },
  year: { one: "year", many: "years" },
};

export const lengthIn = (length: number, unit: PeriodUnit) =>
  `${inNumbers(length)} ${length === 1 ? UNITS[unit].one : UNITS[unit].many}`;

export type Rule = {
  relationship: string | null;
  schedule: RecordSchedule | null;
  choice: RecordChoice | null;
};

export function rulesOf({ schedules, choices }: RecordKind): Rule[] {
  const inEffect = schedules.filter((one) => one.inEffect);

  const ruleOf = (schedule: RecordSchedule): Rule => ({
    relationship: schedule.relationship,
    schedule,
    choice: choices.find((one) => one.schedule === schedule.schedule) ?? null,
  });

  const general = inEffect.find(({ relationship }) => relationship === null);

  return [
    ...inEffect
      .filter(({ relationship }) => relationship !== null)
      .map((schedule) => ruleOf(schedule)),
    general
      ? ruleOf(general)
      : { relationship: null, schedule: null, choice: null },
  ];
}

export const ruleName = ({ relationship }: Rule) =>
  relationship === null ? "Everybody else" : asSentence(plain(relationship));

export const recommendedLength = ({ lengths, keepAtLeast }: RecordSchedule) =>
  lengths[0] ?? keepAtLeast;

export const recommended = (schedule: RecordSchedule) =>
  lengthIn(recommendedLength(schedule), schedule.unit);

const isOffered = (
  { unit, lengths }: RecordSchedule,
  { length, unit: chosenUnit }: RecordChoice,
) => chosenUnit === unit && lengths.includes(length);

const isOwn = ({ schedule, choice }: Rule) =>
  schedule !== null &&
  choice !== null &&
  (choice.unit !== schedule.unit ||
    choice.length !== recommendedLength(schedule));

export function keptFor({ schedule, choice }: Rule) {
  if (schedule === null) {
    return "Always, until somebody has reviewed a period";
  }

  const usual = recommended(schedule);

  if (choice === null || !isOwn({ relationship: null, schedule, choice })) {
    return `${usual}, as recommended`;
  }

  const chosen = lengthIn(choice.length, choice.unit);

  return isOffered(schedule, choice)
    ? `${chosen}, chosen by your organization. Recommended: ${usual}.`
    : `Your organization chose ${chosen}. That period isn’t offered any more.`;
}

export type PeriodRule = {
  name: string;
  schedule: RecordSchedule;
  choice: RecordChoice | null;
};

type Period = Pick<PeriodRule, "schedule" | "choice">;

export function periodNow({ schedule, choice }: Period) {
  if (choice === null) {
    return recommendedLength(schedule);
  }

  return isOffered(schedule, choice) ? choice.length : null;
}

export const periodChoices = ({ schedule, choice }: Period) =>
  schedule.lengths.map((length) => {
    const notes = [
      length === recommendedLength(schedule) ? "recommended" : "",
      length === periodNow({ schedule, choice }) ? "counts now" : "",
    ]
      .filter(Boolean)
      .join(", ");

    return {
      value: String(length),
      length,
      title: `${lengthIn(length, schedule.unit)}${notes ? ` (${notes})` : ""}`,
    };
  });

export const isOneOfSeveral = ({ schedule, choice }: Period) =>
  schedule.lengths.length > 1 ||
  (choice !== null && !isOffered(schedule, choice));

export function versionWords(
  schedule: RecordSchedule,
  observedAt: string,
  dayName: (at: string) => string,
) {
  const { relationship, version, effectiveFrom, movesEarlierResults } =
    schedule;

  const isLater = Date.parse(effectiveFrom) > Date.parse(observedAt);

  const name =
    relationship === null
      ? `Version ${version}`
      : `${asSentence(plain(relationship))}, version ${version}`;

  const moves = movesEarlierResults
    ? ` It also ${isLater ? "moves" : "moved"} dates that were recorded before.`
    : "";

  return `${name} ${isLater ? "counts" : "counted"} from ${dayName(effectiveFrom)}: ${recommended(schedule)}.${moves}`;
}

const LONGER =
  "A record stays longer while Asym still needs it or a legal hold covers it. Asym can’t remove records yet.";

export function policyWords(kinds: RecordEntity["kinds"]) {
  const open = readableIn(kinds);

  const waiting = open.filter(({ ruleCauses }) =>
    ruleCauses.includes("no_reviewed_schedule"),
  );

  const what =
    open.length < kinds.length
      ? "kind of record you can open"
      : "kind of record";

  const ready = open.length - waiting.length;

  if (ready === 0) {
    return {
      badge: "Not ready yet",
      summary: `No ${what} has a reviewed period yet, so there is nothing to choose. Until then, Asym keeps every record.`,
      longer: null,
    };
  }

  const own = open.filter((kind) => rulesOf(kind).some((rule) => isOwn(rule)));

  const choice =
    own.length === 0
      ? "Your organization uses the recommended ones."
      : `Your organization chose its own period for ${inOneList(own.map(({ purpose }) => kindName(purpose)))}.`;

  return waiting.length === 0
    ? {
        badge: "In use",
        summary: `Every ${what} has a reviewed period. ${choice}`,
        longer: LONGER,
      }
    : {
        badge: "Partly in use",
        summary: `${ready} of ${open.length} ${what.replace("kind", "kinds")} ${ready === 1 ? "has" : "have"} a reviewed period. Asym keeps every record of the others until they have one. ${choice}`,
        longer: LONGER,
      };
}

const STATES: readonly {
  state: RecordState;
  one: string;
  many: string;
}[] = [
  { state: "not_started", one: "not started", many: "not started" },
  {
    state: "kept",
    one: "in its period or still needed",
    many: "in their period or still needed",
  },
  { state: "period_over", one: "past its period", many: "past their period" },
  { state: "needs_review", one: "needs review", many: "need review" },
];

export function countsOf({ total, states }: RecordKind) {
  if (total === 0) {
    return "None yet";
  }

  const parts = STATES.flatMap(({ state, one, many }) => {
    const count = states[state] ?? 0;

    return count === 0
      ? []
      : [`${inNumbers(count)} ${count === 1 ? one : many}`];
  });

  return parts.length === 0
    ? inNumbers(total)
    : `${inNumbers(total)} (${parts.join(", ")})`;
}

export const canOpen = ({ family, total }: RecordKind) =>
  family !== "working" && total > 0;

export const BASES: readonly { value: HoldBasis; title: string }[] = [
  { value: "litigation", title: "Lawsuit or claim" },
  { value: "regulator", title: "Question from an authority" },
  { value: "audit", title: "Audit" },
];

export const HELD_FAMILIES: readonly { value: HeldFamily; title: string }[] = [
  { value: "support", title: familyName("support") },
  { value: "expenses", title: familyName("expenses") },
  { value: "handoffs", title: familyName("handoffs") },
  { value: "decisions", title: familyName("decisions") },
];

export const RELEASES: readonly { value: HoldReleaseReason; title: string }[] =
  [
    { value: "matter_ended", title: "The matter has ended" },
    { value: "placed_by_mistake", title: "It was placed by mistake" },
    { value: "replaced", title: "Another hold replaces it" },
  ];

const basisName = (basis: HoldBasis) =>
  BASES.find(({ value }) => value === basis)?.title ?? asSentence(basis);

export function holdName({
  basis,
  family,
  supportAssignmentId,
  label,
}: RecordHold) {
  const what = family === null ? "all records" : familyName(family);

  const whose =
    supportAssignmentId === null
      ? ""
      : ` of ${label ?? "one support assignment, name withheld"}`;

  return `${basisName(basis)}: ${what}${whose}`;
}

export type ListedCause = RecordCause | "protection_level_not_reviewed";

export type QueueCause =
  | ListedCause
  | "hold_review_due"
  | "schedule_review_due";

export const isListed = (cause: QueueCause): cause is ListedCause =>
  cause !== "hold_review_due" && cause !== "schedule_review_due";

const GOES_ON = "Nothing. Your work goes on as before.";

const LOOK_AGAIN =
  "Somebody checks whether the reason for the hold still stands.";

export const CAUSES: Record<
  QueueCause,
  { title: string; means: string; who: string; needed: string; todo: string }
> = {
  choice_not_supported: {
    title: "Your chosen period isn’t offered any more",
    means:
      "A newer review doesn’t offer the period your organization chose. Asym keeps these records until there is a new choice.",
    who: "Your organization",
    needed: "A new choice.",
    todo: "Under Records policy, choose one of the periods that are offered now.",
  },
  hold_review_due: {
    title: "A legal hold is due for another look",
    means: "The hold goes on. It never ends by itself.",
    who: "Whoever placed the hold",
    needed: LOOK_AGAIN,
    todo: "Under Legal holds, release a hold whose reason has ended. If the reason still stands, place a new hold with a later day first, then release this one.",
  },
  held_past_limit: {
    title: "A legal hold keeps records past the longest period",
    means:
      "The longest period of these records has ended. They stay because of the hold.",
    who: "Whoever placed the hold",
    needed: LOOK_AGAIN,
    todo: "Under Legal holds, release a hold whose reason has ended.",
  },
  protection_level_not_reviewed: {
    title: "Nobody has reviewed a person’s security level",
    means:
      "Until then, Asym withholds the names in these records, and a full copy would leave them out.",
    who: "An administrator",
    needed: "A reviewed security level for each of these people.",
    todo: "See the workers who wait for a review",
  },
  start_changed: {
    title: "The start of a period has changed",
    means:
      "The day these records are kept until was recorded. Later, the day their period started changed. Asym keeps the records until somebody has decided which day counts.",
    who: "Asym",
    needed: "A decision which of the two days counts.",
    todo: "Look at which records these are. If a start day is wrong, contact support.",
  },
  past_limit: {
    title: "Records are past the longest period",
    means:
      "The longest period of these records has ended, and they are still here.",
    who: "Asym",
    needed:
      "Proof that they were removed. Asym can’t remove these records yet.",
    todo: GOES_ON,
  },
  relationship_not_known: {
    title: "The work relationship isn’t known",
    means:
      "How long these records are kept depends on how a person works for your organization, for example as an employee. Asym doesn’t know that here, so it keeps the records.",
    who: "Asym",
    needed: "The work relationship of each person. Asym can’t record it yet.",
    todo: GOES_ON,
  },
  schedule_review_due: {
    title: "The reviewed period is due for another review",
    means: "The period still counts. The day to look at it again has come.",
    who: "Asym",
    needed:
      "A qualified person reviews the period of each of these kinds again.",
    todo: GOES_ON,
  },
  no_reviewed_schedule: {
    title: "No reviewed period yet",
    means:
      "Asym keeps all of these records. Nobody can say yet when their period is over.",
    who: "Asym",
    needed: "A qualified person reviews how long each of these kinds is kept.",
    todo: GOES_ON,
  },
};

const RULES = new Map([
  ["currency", "currency"],
  ["assessment", "assessment"],
  ["fund", "a fund"],
  ["missionary", "a missionary"],
  ["monthly", "every month"],
  ["biweekly", "every two weeks"],
  ["payment", "payment"],
  ["return", "money that came back"],
  ["correction", "corrected record"],
  ["period_chosen", "a period was chosen"],
  ["results_recorded", "dates were recorded"],
  ["litigation", "lawsuit or claim"],
  ["regulator", "question from an authority"],
  ["audit", "audit"],
  ["withdrawn", "discarded"],
  ["matches", "agrees with Giving"],
  ["differs", "differs from Giving"],
  ["gift_not_counted", "gift that wasn’t counted in full"],
  ["occurrence_differs", "difference between an item and its gift"],
  ["close_differs", "difference in a closed support cycle"],
  ["opening_differs", "problem with the starting position"],
  [
    "balance_differs",
    "difference between the support balances and their items",
  ],
  ["occurrence_kind_unknown", "items of an unknown kind"],
  ["policy_missing", "missing policy for the monthly assessment"],
  ["entries_changed", "items changed after a check"],
  ["figures_differ", "difference in Asym’s own notes"],
]);

const NUMBERED = new Map([
  ["reimbursement_package", "package"],
  ["support_cycle", "support cycle"],
  ["opening_shadow", "comparison"],
  ["readiness_review", "review"],
]);

function whoseRecord({ labels, supportAssignments, withheld }: FieldRecord) {
  if (withheld === null && labels.length > 0) {
    return labels;
  }

  if (supportAssignments > 1) {
    return [`${inNumbers(supportAssignments)} support assignments`];
  }

  return withheld === null ? [] : ["Name withheld"];
}

export function recordTitle(purpose: string, record: FieldRecord) {
  const { rule, number, currency } = record;

  const words = [
    rule === null ? "" : (RULES.get(rule) ?? plain(rule)),
    number === null ? "" : `${NUMBERED.get(purpose) ?? "version"} ${number}`,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    [asSentence(words), currency?.toUpperCase() ?? "", ...whoseRecord(record)]
      .filter(Boolean)
      .join(", ") ||
    (KINDS.get(purpose)?.one ?? asSentence(plain(purpose)))
  );
}

export function standingOf(
  { startsFrom }: RecordKind,
  { state, cause, startedAt, keepUntil, fixed, held }: FieldRecord,
  observedAt: string,
  dayName: (at: string) => string,
) {
  const notYet =
    startedAt === null ? (STARTS.get(startsFrom)?.notYet ?? "") : "";

  if (state === "needs_review") {
    return [cause === null ? "" : `${CAUSES[cause].title}.`, notYet]
      .filter(Boolean)
      .join(" ");
  }

  if (keepUntil === null) {
    return `${notYet} Its period hasn’t started.`.trim();
  }

  const recorded = fixed ? " This date is recorded." : "";

  if (state === "kept" && Date.parse(keepUntil) > Date.parse(observedAt)) {
    return `Its period ends on ${dayName(keepUntil)}.${recorded}`;
  }

  const ended = `Its period ended on ${dayName(keepUntil)}.${recorded}`;

  if (state === "kept") {
    return `${ended} Asym still needs it, so it stays.`;
  }

  return held
    ? `${ended} A legal hold keeps it.`
    : `${ended} Asym can’t remove records yet.`;
}
